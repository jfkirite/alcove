// Images and video through ComfyUI workflow files. A workflow is ComfyUI's API-format JSON with {{placeholders}}.
import { randomInt, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { MEDIA, WORKFLOWS, modelsDir, settings } from './config.ts'
import { killComfy, withComfy } from './engine.ts'
import { comfyFolder, hardware, type Hardware } from './system.ts'

type Values = Record<string, string | number>
export function fill(node: unknown, v: Values): unknown {
  if (typeof node === 'string') {
    const whole = /^\{\{(\w+)\}\}$/.exec(node)
    if (whole) {
      if (!(whole[1] in v)) throw new Error(`The workflow needs "${whole[1]}".`)
      return v[whole[1]]
    }
    return node.replace(/\{\{(\w+)\}\}/g, (_, k: string) => String(v[k] ?? ''))
  }
  if (Array.isArray(node)) return node.map(n => fill(n, v))
  if (node && typeof node === 'object') return Object.fromEntries(Object.entries(node).map(([k, x]) => [k, fill(x, v)]))
  return node
}
const places = () => WORKFLOWS.filter(d => fs.existsSync(d))
export const listWorkflows = (kind: string) =>
  [...new Set(places().flatMap(d => fs.readdirSync(d)))]
    .filter(
      f => f.startsWith(kind + '-') && f.endsWith('.json') && (kind !== 'video' || !f.startsWith('video-from-image-')),
    )
    .sort()
/** What a workflow needs. Stronger ones have a higher rank and are used when the computer can run them. */
type Meta = { rank?: number; vramGb?: number; ramGb?: number; fps?: number }
type Graph = Record<string, { class_type: string; inputs: Record<string, unknown> }>
export function readWorkflow(file: string): { graph: Graph; meta: Meta } {
  const { _alcove, ...graph } = JSON.parse(
    fs.readFileSync(
      path.join(
        places().findLast(d => fs.existsSync(path.join(d, file)))!,
        file,
      ),
      'utf8',
    ),
  )
  return { graph, meta: _alcove ?? {} }
}
const KEEP: Record<string, string> = {
  unet_name: 'diffusion_models',
  clip_name: 'text_encoders',
  vae_name: 'vae',
  lora_name: 'loras',
}
export const filesIn = (g: Graph) =>
  Object.values(g).flatMap(n =>
    Object.entries(n.inputs)
      .filter(([k]) => k in KEEP)
      .map(([k, v]) => `${KEEP[k]}/${v}`),
  )
const have = (g: Graph) =>
  !!settings().comfyDir ||
  filesIn(g).every(f =>
    [path.join(modelsDir(), 'comfy', f), path.join(comfyFolder(), 'models', f)].some(p => fs.existsSync(p)),
  )
/** The strongest workflow that is installed and that this computer can run. */
export async function bestWorkflow(kind: string, h?: Hardware, ready: (g: Graph) => boolean = have): Promise<string> {
  const hw = h ?? (await hardware()),
    vram = (hw.gpu?.vramMb ?? 0) / 1024
  const all = listWorkflows(kind)
    .map(f => ({ f, ...readWorkflow(f) }))
    .filter(w => ready(w.graph))
    .sort((a, b) => (b.meta.rank ?? 1) - (a.meta.rank ?? 1))
  return (all.find(w => vram >= (w.meta.vramGb ?? 0) && hw.ramGb >= (w.meta.ramGb ?? 0)) ?? all.at(-1))?.f ?? ''
}

const snap = (n: unknown, d: number, max: number, step = 16) =>
  Math.min(max, Math.max(256, Math.round((Number(n) || d) / step) * step))

export async function generate(
  kind: 'image' | 'video',
  a: Record<string, unknown>,
  say: (s: string) => void,
  signal: AbortSignal,
): Promise<{ files: string[]; summary: string }> {
  const prompt = String(a.prompt ?? '').trim()
  if (!prompt) throw new Error('Describe what to make first.')
  let from = a.image ? mediaFile(String(a.image)) : '',
    still = ''
  // Small video models follow a picture far better than words, so make the picture first and then animate it.
  if (
    kind === 'video' &&
    !from &&
    !settings().videoWorkflow &&
    (await bestWorkflow('image')) &&
    (await bestWorkflow('video-from-image'))
  ) {
    say('Making the first picture')
    try {
      still = (
        await generate(
          'image',
          { prompt, width: a.width, height: a.height, seed: a.seed },
          s => say(`First picture: ${s}`),
          signal,
        )
      ).files[0]
      from = mediaFile(still)
    } catch (e) {
      signal.throwIfAborted()
      say(`Going straight to video, because the first picture failed: ${(e as Error).message.slice(0, 160)}`)
    }
  }
  const base = kind === 'video' && from ? 'video-from-image' : kind
  const chosen = kind === 'image' ? settings().imageWorkflow : from ? '' : settings().videoWorkflow
  const file = listWorkflows(base).includes(chosen) ? chosen : await bestWorkflow(base)
  if (!file) throw new Error(`The ${kind} model is not installed yet. Open Setup to add it.`)
  const work = readWorkflow(file)
  const seed = Number.isInteger(a.seed) ? Number(a.seed) : randomInt(2 ** 31)
  const video = kind === 'video'
  const values: Values = {
    prompt,
    seed,
    width: snap(a.width, video ? 832 : 1024, video ? 1280 : 1536, video ? 32 : 16),
    height: snap(a.height, video ? 480 : 1024, video ? 1280 : 1536, video ? 32 : 16),
    frames: Math.round((Math.min(5, Math.max(1, Number(a.seconds) || 3)) * (work.meta.fps ?? 24)) / 4) * 4 + 1,
  }
  return withComfy(kind, say, signal, async () => {
    const url = settings().comfyUrl
    if (from) {
      const form = new FormData()
      form.set('image', new Blob([fs.readFileSync(from)]), path.basename(from))
      form.set('overwrite', 'true')
      const up = await fetch(url + '/api/upload/image', { method: 'POST', body: form, signal })
      if (!up.ok) throw new Error('ComfyUI refused the starting image.')
      values.image = ((await up.json()) as { name: string }).name
    }
    const client = randomUUID()
    const graph = fill(work.graph, values) as Graph
    const ws = new WebSocket(`${url.replace(/^http/, 'ws')}/ws?clientId=${client}`)
    ws.addEventListener('message', e => {
      if (typeof e.data !== 'string') return
      try {
        const m = JSON.parse(e.data)
        if (m.type === 'progress') say(`Step ${m.data.value} of ${m.data.max}`)
        else if (m.type === 'executing' && m.data.node) say(`Running ${graph[m.data.node]?.class_type ?? m.data.node}`)
      } catch {
        /* not a status message */
      }
    })
    ws.addEventListener('error', () => {})
    try {
      const res = await fetch(url + '/api/prompt', {
        method: 'POST',
        signal: AbortSignal.timeout(60_000),
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: graph, client_id: client }),
      })
      const j = (await res.json()) as { prompt_id?: string; error?: { message: string }; node_errors?: unknown }
      if (!j.prompt_id)
        throw new Error(
          `ComfyUI rejected the workflow: ${j.error?.message ?? ''} ${JSON.stringify(j.node_errors ?? {}).slice(0, 700)}`,
        )
      const t0 = Date.now()
      for (;;) {
        if (signal.aborted) {
          await cancel(url, j.prompt_id)
          signal.throwIfAborted()
        }
        await new Promise(r => setTimeout(r, 700))
        const h = (
          (await (await fetch(`${url}/api/history/${j.prompt_id}`)).json()) as Record<
            string,
            {
              status?: { status_str: string; messages: [string, Record<string, string>][] }
              outputs: Record<string, Record<string, { filename: string; subfolder: string; type: string }[]>>
            }
          >
        )[j.prompt_id]
        if (!h) continue
        if (h.status?.status_str === 'error')
          throw new Error(
            `ComfyUI failed: ${h.status.messages.find(m => m[0] === 'execution_error')?.[1]?.exception_message ?? 'unknown error'}`,
          )
        const files: string[] = []
        for (const out of Object.values(h.outputs))
          for (const list of Object.values(out))
            for (const f of Array.isArray(list) ? list : []) {
              const ext = path.extname(f?.filename ?? '').toLowerCase()
              if (f?.type !== 'output' || !['.png', '.jpg', '.jpeg', '.webp', '.mp4', '.webm'].includes(ext)) continue
              const bin = await fetch(
                `${url}/api/view?${new URLSearchParams({ filename: f.filename, subfolder: f.subfolder ?? '', type: f.type })}`,
              )
              const name = randomUUID() + ext
              fs.writeFileSync(path.join(MEDIA, name), Buffer.from(await bin.arrayBuffer()))
              files.push(name)
            }
        if (!files.length) throw new Error('ComfyUI finished but saved no file.')
        return {
          files,
          summary: `${still ? `Made the picture ${still} first, then animated it. ` : ''}Made ${files.length} ${kind} file(s): ${files.join(', ')}. ${values.width}x${values.height}, seed ${seed}, ${((Date.now() - t0) / 1000).toFixed(0)} s, workflow ${file}. The user can already see the result.`,
        }
      }
    } finally {
      ws.close()
    }
  })
}

/** Waits until ComfyUI has really let go of the job, so the graphics card is free for the next one. */
async function cancel(url: string, id: string) {
  const post = (p: string, body: object) =>
    fetch(url + p, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    }).catch(() => {})
  await post('/api/queue', { delete: [id] })
  await post('/api/interrupt', { prompt_id: id })
  for (let i = 0; i < 90; i++) {
    try {
      const q = await (await fetch(url + '/api/queue', { signal: AbortSignal.timeout(5000) })).json()
      if (!JSON.stringify(q).includes(id)) return
    } catch {
      return
    }
    await new Promise(r => setTimeout(r, 500))
  }
  await killComfy()
}

export function mediaFile(name: string): string {
  if (!/^[\w-]+\.(png|jpe?g|webp|mp4|webm)$/i.test(name)) throw new Error('Unknown media file.')
  const f = path.join(MEDIA, name)
  if (!fs.existsSync(f)) throw new Error('That media file no longer exists.')
  return f
}
export function saveImage(dataUrl: string): string {
  const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl)
  if (!m) throw new Error('Only PNG, JPEG and WebP images can be attached.')
  const name = `${randomUUID()}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`
  fs.writeFileSync(path.join(MEDIA, name), Buffer.from(m[2], 'base64'))
  return name
}
export const imageDataUrl = (name: string) =>
  `data:image/${/\.jpe?g$/i.test(name) ? 'jpeg' : path.extname(name).slice(1)};base64,${fs.readFileSync(mediaFile(name)).toString('base64')}`
