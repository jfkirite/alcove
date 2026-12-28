// Finds and downloads models from Hugging Face. Only weight formats that can't carry code are allowed.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { modelsDir, settings } from './config.ts'

const HF = 'https://huggingface.co'
const REPO = /^[\w.-]+\/[\w.-]+$/
/** Language models, or the folder ComfyUI looks in for each part of an image or video model. */
export const KINDS = ['chat', 'diffusion_models', 'text_encoders', 'vae', 'loras']
export type HubFile = { path: string; size: number; sha256: string }
export type Download = {
  id: string
  repo: string
  file: string
  kind: string
  size: number
  done: number
  state: 'queued' | 'downloading' | 'checking' | 'ready' | 'failed' | 'stopped'
  error?: string
}
const jobs = new Map<string, Download & { ctl: AbortController; sha256: string; commit: string }>()

export const listDownloads = (): Download[] => [...jobs.values()].map(({ ctl: _c, sha256: _s, commit: _r, ...d }) => d)

export async function searchHub(q: string, kind: string) {
  const p = new URLSearchParams({ search: q, sort: 'downloads', limit: '24' })
  if (kind === 'chat') p.set('filter', 'gguf')
  const r = await fetch(`${HF}/api/models?${p}`, { signal: AbortSignal.timeout(15_000) })
  if (!r.ok) throw new Error(`Hugging Face answered ${r.status}.`)
  return ((await r.json()) as { id: string; downloads: number; tags: string[] }[]).map(m => ({
    id: m.id,
    downloads: m.downloads,
    license: m.tags.find(t => t.startsWith('license:'))?.slice(8) ?? 'not stated',
    vision: m.tags.includes('image-text-to-text'),
  }))
}
export async function repoFiles(repo: string): Promise<{ commit: string; gated: boolean; files: HubFile[] }> {
  if (!REPO.test(repo)) throw new Error('That is not a Hugging Face model name.')
  const r = await fetch(`${HF}/api/models/${repo}?blobs=true`, { signal: AbortSignal.timeout(15_000) })
  if (!r.ok)
    throw new Error(
      r.status === 401 || r.status === 404
        ? 'That model does not exist or is private.'
        : `Hugging Face answered ${r.status}.`,
    )
  const j = (await r.json()) as {
    sha: string
    gated: boolean | string
    siblings: { rfilename: string; size?: number; lfs?: { sha256: string } }[]
  }
  return {
    commit: j.sha,
    gated: !!j.gated,
    files: j.siblings
      .filter(s => /\.(gguf|safetensors)$/i.test(s.rfilename) && s.lfs?.sha256 && s.size)
      .map(s => ({ path: s.rfilename, size: s.size!, sha256: s.lfs!.sha256 })),
  }
}

export async function startDownload(repo: string, file: string | RegExp, kind: string): Promise<void> {
  const place = settings().filesDir
  if (place && !fs.existsSync(path.dirname(place)))
    throw new Error(`The drive with your models is not connected: ${place}.`)
  if (!KINDS.includes(kind)) throw new Error('Unknown model type.')
  const info = await repoFiles(repo)
  const f = info.files.find(x => (typeof file === 'string' ? x.path === file : file.test(x.path)))
  if (!f) throw new Error('That file is not a downloadable model file.')
  if (info.gated)
    throw new Error(
      "This model needs you to accept its license on huggingface.co first, so it can't be downloaded here.",
    )
  const id = `${repo}/${f.path}`
  const old = jobs.get(id)
  if (old && ['queued', 'downloading', 'checking'].includes(old.state)) return
  jobs.set(id, {
    id,
    repo,
    file: f.path,
    kind,
    size: f.size,
    done: 0,
    state: 'queued',
    ctl: new AbortController(),
    sha256: f.sha256,
    commit: info.commit,
  })
  void pump()
}
export const stopDownload = (id: string) => {
  const j = jobs.get(id)
  if (j) {
    j.ctl.abort()
    if (j.state !== 'ready') j.state = 'stopped'
  }
}

/** Where a download goes, seen from the models folder. */
const folderOf = (j: Download) =>
  j.kind === 'chat' ? path.join('chat', j.repo.replace('/', '__').replace(/^\.+/, '_')) : path.join('comfy', j.kind)
/** The files that are being downloaded or wait for it. */
export const arriving = () =>
  [...jobs.values()]
    .filter(j => ['queued', 'downloading', 'checking'].includes(j.state))
    .map(j => path.join(folderOf(j), path.basename(j.file)))
/** Takes downloads off the list when their file was deleted. The name of an unfinished one is longer. */
export function dropDownloads(gone: string[]) {
  for (const j of jobs.values())
    if (gone.some(f => path.dirname(f) === folderOf(j) && path.basename(f).includes(path.basename(j.file))))
      jobs.delete(j.id)
}

let busy = false
async function pump() {
  if (busy) return
  busy = true
  try {
    for (let j; (j = [...jobs.values()].find(x => x.state === 'queued'));) {
      try {
        await fetchOne(j)
      } catch (e) {
        if (!j.ctl.signal.aborted) {
          j.state = 'failed'
          j.error = (e as Error).message
        }
      }
    }
  } finally {
    busy = false
  }
}
async function fetchOne(j: Download & { ctl: AbortController; sha256: string; commit: string }) {
  const dir = path.join(modelsDir(), folderOf(j))
  fs.mkdirSync(dir, { recursive: true })
  let target = path.join(dir, path.basename(j.file))
  j.state = 'downloading'
  j.done = 0
  j.error = undefined
  if (fs.existsSync(target)) {
    // same name: keep it if it is the same file, otherwise save beside it
    const h = createHash('sha256')
    for await (const c of fs.createReadStream(target, { signal: j.ctl.signal })) h.update(c as Buffer)
    if (h.digest('hex') === j.sha256) {
      j.done = j.size
      j.state = 'ready'
      return
    }
    target = path.join(dir, `${j.sha256.slice(0, 8)}-${path.basename(j.file)}`)
  }
  const part = `${target}.${j.sha256.slice(0, 12)}.part`
  const hash = createHash('sha256')
  const have = fs.existsSync(target) ? target : fs.existsSync(part) ? part : ''
  if (have)
    for await (const c of fs.createReadStream(have, { signal: j.ctl.signal })) {
      hash.update(c as Buffer)
      j.done += (c as Buffer).length
    }
  if (have !== target && j.done < j.size) {
    const free = fs.statfsSync(dir)
    if (free.bavail * free.bsize < j.size - j.done + 10e9)
      throw new Error('Not enough disk space. At least 10 GB must stay free.')
    const res = await fetch(
      `${HF}/${j.repo}/resolve/${j.commit}/${j.file.split('/').map(encodeURIComponent).join('/')}`,
      { signal: j.ctl.signal, headers: j.done ? { range: `bytes=${j.done}-` } : {} },
    )
    if (!res.ok || !res.body) throw new Error(`Hugging Face answered ${res.status}.`)
    if (j.done && res.status !== 206) {
      fs.rmSync(part)
      j.done = 0
      throw new Error('The download could not resume. Try again.')
    }
    const body = res.body as unknown as AsyncIterable<Uint8Array>
    await pipeline(
      async function* () {
        for await (const c of body) {
          hash.update(c)
          j.done += c.length
          yield c
        }
      },
      fs.createWriteStream(part, { flags: 'a' }),
      { signal: j.ctl.signal },
    )
  }
  j.state = 'checking'
  if (hash.digest('hex') !== j.sha256) {
    if (have !== target) fs.rmSync(part, { force: true })
    throw new Error('The file arrived damaged and was discarded. Try again.')
  }
  if (have !== target) fs.renameSync(part, target)
  j.state = 'ready'
}
