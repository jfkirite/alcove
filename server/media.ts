// Images and video through ComfyUI workflow files. A workflow is ComfyUI's API-format JSON with {{placeholders}}.
import { execFile } from 'node:child_process'
import { randomInt, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { MEDIA, WORKFLOWS, modelsDir, settings } from './config.ts'
import { complete, killComfy, modelFor, withComfy } from './engine.ts'
import { estimate, Meter, type Stage, type Tell } from './progress.ts'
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
/** Workflows for one step of the work, which are not offered as a choice of their own. */
const SPECIAL = ['image-large-', 'video-from-image-', 'video-continue-', 'video-best-', 'video-enlarge-']
export const listWorkflows = (kind: string) =>
  [...new Set(places().flatMap(d => fs.readdirSync(d)))]
    .filter(
      f => f.startsWith(kind + '-') && f.endsWith('.json') && !SPECIAL.some(x => x !== kind + '-' && f.startsWith(x)),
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

type Say = (s: string) => void
/** Tells the user what is going on, and keeps count of how far the whole job is. */
type Work = { say: Say; meter: Meter }
const under = (w: Work, name: string): Work => ({ say: s => w.say(`${name}: ${s}`), meter: w.meter })
type Made = { files: string[]; summary: string }
const between = (n: unknown, d: number, min: number, max: number) => Math.min(max, Math.max(min, Number(n) || d))
const snap = (n: number, step: number) => Math.max(step, Math.round(n / step) * step)

/** Above this many pixels one pass turns small things to mush, so a smaller picture is made first and its detail painted again. */
const LARGE = 1.6e6
/** The longest clip made in one go, in seconds. Longer videos are joined from several. */
const CLIP = 5
export const LONGEST = 30
/** Frames a clip takes over from the one before it, so that the movement carries on. */
const OVERLAP = 5

const OTHER_STYLE =
  /\b(draw(n|ings?)?|paint(ed|ings?)?|sketch\w*|illustrat\w*|cartoons?|anime|manga|comics?|watercolou?rs?|logos?|icons?|diagrams?|posters?|vector|isometric|engraving|pixel art|3d|render(ed|ing)?|clay|lego)\b/i
const DESCRIBE = `Turn the request into one detailed description of a real photograph, 80 to 130 words, in English.
Keep everything that was asked for: the same subjects, number of people, action, place, time and mood. Do not add people or events.
Describe what can be seen: materials and their wear, the texture of skin, cloth, wood, stone and plants, where the light comes from, and what is in the background. Prefer plain, concrete words over praise such as "stunning".
Never mention a camera, lens, photographer or equipment, because they would appear in the picture.
Answer with the description only.`
/** Pictures look real when real things are described: rust, rope, creases. The light chat model writes that from a few words. */
const needsWords = (prompt: string) => !OTHER_STYLE.test(prompt) && prompt.split(/\s+/).length <= 60
async function asPhoto(prompt: string, { say, meter }: Work, signal: AbortSignal): Promise<string> {
  if (!needsWords(prompt)) return prompt
  try {
    const model = await modelFor('chat')
    if (!model && !settings().externalUrl) throw new Error('no language model')
    meter.begin(DESCRIBING)
    meter.enter('words')
    say('Describing it as a photo')
    const messages = [
      { role: 'system' as const, content: DESCRIBE },
      { role: 'user' as const, content: prompt },
    ]
    // A model that never stops talking must not hold up the picture.
    const enough = new AbortController()
    let length = 0
    const count = (t: string) => {
      if ((length += t.length) > 8000) enough.abort()
    }
    const stop = AbortSignal.any([signal, enough.signal])
    const heard = { onText: count, onThinking: count }
    const r = await complete({ model, activity: 'image', thinking: 'off', messages, signal: stop, say, ...heard })
    meter.end()
    const text = r.text.trim()
    // The request itself comes first, because a small model can leave part of it out.
    if (text.length > prompt.length && text.length < 2500) return `${prompt.replace(/[.\s]+$/, '')}. ${text}`
  } catch {
    signal.throwIfAborted()
  }
  return plainPhoto(prompt)
}
/** The same idea without a language model. */
export const plainPhoto = (prompt: string) =>
  `Candid documentary photograph in natural light. ${prompt.replace(/[.\s]+$/, '')}. Real materials with fine natural texture, wear and small imperfections, natural colours, crisp detail near and far.`

/** Splits a number of frames into parts of at most about `most`. Every number suits the models, which work in steps of 4. */
export function split(total: number, most: number): number[] {
  const out = [Math.min(total, most + 1)]
  for (let left = total - out[0]; left > 0; left -= most) out.push(Math.min(left, most))
  return out
}
/** Frames that are enlarged together. More of them would fill the computer's memory at 1920 x 1080. */
const ENLARGE = 48

/** How many pictures and videos are being made, or wait for their turn. */
export let making = 0
export async function generate(...work: Parameters<typeof make>): Promise<Made> {
  making++
  try {
    return await make(...work)
  } finally {
    making--
  }
}
async function make(
  kind: 'image' | 'video',
  a: Record<string, unknown>,
  tell: Tell,
  signal: AbortSignal,
): Promise<Made> {
  const prompt = String(a.prompt ?? '').trim()
  if (!prompt) throw new Error('Describe what to make first.')
  const seed = Number.isInteger(a.seed) ? Number(a.seed) : randomInt(2 ** 31)
  const t0 = Date.now()
  const meter = new Meter(tell)
  meter.plan(await stages(kind, { ...a, prompt, seed }))
  const work = { say: (s: string) => meter.say(s), meter }
  const { file, files, size, note } = await (kind === 'image' ? picture : video)(
    { ...a, prompt, seed },
    work,
    signal,
  ).finally(() => meter.stop())
  return {
    files,
    summary: `${note}Made ${files.length} ${kind} file(s): ${files.join(', ')}. ${size}, seed ${seed}, ${((Date.now() - t0) / 1000).toFixed(0)} s, workflow ${file}. The user can already see the result.`,
  }
}

type Asked = Record<string, unknown> & { prompt: string; seed: number }
type Result = { file: string; files: string[]; size: string; note: string }

const DESCRIBING = 'describe'
const stage = (kind: Stage['kind'], file: string, pixels: number, frames = 1): Stage => ({
  ...{ file, kind, pixels, frames },
  graph: readWorkflow(file).graph,
})
/** Everything a job goes through, in order, so that its time can be judged before and while it runs. */
async function stages(kind: 'image' | 'video', a: Asked): Promise<Stage[]> {
  if (kind === 'image') {
    const p = await pictureSetup(a)
    const own = p.file ? [stage('image', p.file, p.width * p.height)] : []
    if (a.photo !== true || !needsWords(a.prompt)) return own
    const graph = { words: { class_type: 'Describe', inputs: {} } }
    return [{ file: DESCRIBING, kind, graph, pixels: 0, frames: 1 }, ...own]
  }
  if (a.best === true) {
    const v = await bestSetup(a)
    const first = a.image ? [] : await stages('image', { ...a, width: v.cropWidth, height: v.cropHeight })
    const last = (v.enlarge ? split(v.frames, ENLARGE) : []).map((n, k) =>
      stage('video', v.enlarge, v.cropWidth * v.cropHeight, n + (k ? OVERLAP : 0)),
    )
    return [...first, stage('video', v.file, v.width * v.height, v.frames), ...last]
  }
  const v = await videoSetup(a)
  const first = v.wantsPicture ? await stages('image', { ...a, width: v.width, height: v.height }) : []
  const file = await v.fileFor(!!a.image || v.wantsPicture)
  if (!file) return first
  const clips = v
    .partsOf(file)
    .parts.map((n, k) => stage('video', k ? v.next : file, v.width * v.height, n + (k ? OVERLAP : 0)))
  return [...first, ...clips]
}
/** About how many seconds this would take here, or null before anything like it was made. */
export async function howLong(
  kind: 'image' | 'video',
  a: Record<string, unknown>,
): Promise<ReturnType<typeof estimate>> {
  try {
    return estimate(await stages(kind, { ...a, prompt: String(a.prompt ?? ''), seed: 0 }))
  } catch {
    return null
  }
}

async function pictureSetup(a: Asked) {
  const cropWidth = Math.round(between(a.width, 1024, 256, 2048))
  const cropHeight = Math.round(between(a.height, 1024, 256, 2048))
  const [width, height] = [cropWidth, cropHeight].map(n => Math.ceil(n / 16) * 16)
  const chosen = settings().imageWorkflow
  const large = width * height > LARGE ? await bestWorkflow('image-large') : ''
  const file = listWorkflows('image').includes(chosen) ? chosen : large || (await bestWorkflow('image'))
  return { file, large, width, height, cropWidth, cropHeight }
}
async function picture(a: Asked, work: Work, signal: AbortSignal): Promise<Result> {
  const { file, large, width, height, cropWidth, cropHeight } = await pictureSetup(a)
  if (!file) throw new Error('The image model is not installed yet. Open Setup to add it.')
  const prompt = a.photo === true ? await asPhoto(a.prompt, work, signal) : a.prompt
  const values = {
    prompt,
    seed: a.seed,
    ...{ width, height, cropWidth, cropHeight },
    firstWidth: snap(width / 1.5, 16),
    firstHeight: snap(height / 1.5, 16),
  }
  const files = await runWorkflow('image', file, values, {}, work, signal)
  return {
    file,
    files,
    size: file === large ? `${cropWidth}x${cropHeight}` : `${width}x${height}`,
    note: prompt === a.prompt ? '' : `Described as: ${prompt}\n\n`,
  }
}

async function bestSetup(a: Asked) {
  const file = await bestWorkflow('video-best')
  if (!file) throw new Error('Best quality needs Wan 2.2 5B. Open Setup to add it, or switch Best quality off.')
  const seconds = between(a.seconds, 3, 1, CLIP)
  const [cropWidth, cropHeight] = [between(a.width, 1920, 256, 1920), between(a.height, 1080, 256, 1920)].map(
    Math.round,
  )
  // The model was made for about this many pixels, whatever the shape.
  const scale = Math.min(1, Math.sqrt((1280 * 704) / (cropWidth * cropHeight)))
  const [width, height] = [cropWidth, cropHeight].map(n => snap(n * scale, 32))
  const frames = Math.round((seconds * (readWorkflow(file).meta.fps ?? 24)) / 4) * 4 + 1
  const enlarge = width < cropWidth ? await bestWorkflow('video-enlarge') : ''
  return { file, enlarge, seconds, frames, width, height, cropWidth, cropHeight }
}
/** The slow way: the model's own size and all of its steps, then every frame enlarged and sharpened. */
async function bestVideo(a: Asked, work: Work, signal: AbortSignal): Promise<Result> {
  const { file, enlarge, seconds, frames, width, height, cropWidth, cropHeight } = await bestSetup(a)
  let image = a.image ? mediaFile(String(a.image)) : ''
  let note = ''
  if (!image) {
    const first = await picture({ ...a, width: cropWidth, height: cropHeight }, under(work, 'First picture'), signal)
    image = mediaFile(first.files[0])
    note = `${first.note}Made the picture ${first.files[0]} first, then animated it. `
  }
  const values = { prompt: a.prompt, seed: a.seed, width, height, frames }
  const made = await runWorkflow('video', file, values, { image }, under(work, 'Video'), signal)
  const small = `${width}x${height}, ${seconds} seconds`
  if (!enlarge)
    return { file, files: made, size: small, note: `${note}Add SeedVR2 in Setup to get ${cropWidth}x${cropHeight}. ` }
  const pieces: string[] = []
  try {
    const video = mediaFile(made[0])
    const parts = split(frames, ENLARGE)
    let from = 0
    for (const [i, n] of parts.entries()) {
      // Each piece sees a few frames of the one before it, so that the two look alike where they meet.
      const overlap = i ? OVERLAP : 0
      const piece = { takeFrom: from - overlap, frames: n + overlap, overlap }
      const values = { seed: a.seed, width: cropWidth, height: cropHeight, ...piece }
      const name = parts.length > 1 ? `Enlarging, part ${i + 1} of ${parts.length}` : 'Enlarging'
      pieces.push((await runWorkflow('video', enlarge, values, { video }, under(work, name), signal))[0])
      from += n
    }
    const files = pieces.length > 1 ? [await join(pieces)] : pieces
    fs.rmSync(video, { force: true })
    return {
      file,
      files,
      size: `${cropWidth}x${cropHeight}, ${seconds} seconds`,
      note: `${note}Enlarged from ${width}x${height}. `,
    }
  } catch (e) {
    // The video itself is finished, so it is kept, also when the user stops here.
    for (const p of pieces) fs.rmSync(path.join(MEDIA, p), { force: true })
    return {
      file,
      files: made,
      size: small,
      note: `${note}It could not be enlarged: ${(e as Error).message.slice(0, 200)} `,
    }
  }
}

async function videoSetup(a: Asked) {
  const seconds = between(a.seconds, 3, 1, LONGEST)
  const long = seconds > CLIP
  const chosen = long ? '' : settings().videoWorkflow
  // Clips can only be joined when the same model makes them all.
  const next = long ? await bestWorkflow('video-continue') : ''
  if (long && !next)
    throw new Error(
      `Videos longer than ${CLIP} seconds need Wan 2.2 5B Turbo. Open Setup to add it, or pick a shorter length.`,
    )
  const width = snap(between(a.width, 832, 256, 1280), 32)
  const height = snap(between(a.height, 480, 256, 1280), 32)
  // Small video models follow a picture far better than words, so make the picture first and then animate it.
  const wantsPicture =
    !a.image && !chosen && !!(await bestWorkflow('image')) && !!(await bestWorkflow('video-from-image'))
  const fileFor = async (fromPicture: boolean) => {
    const base = fromPicture ? 'video-from-image' : 'video'
    if (next) return next.replace('video-continue', base)
    return !fromPicture && listWorkflows(base).includes(chosen) ? chosen : bestWorkflow(base)
  }
  const partsOf = (file: string) => {
    const fps = readWorkflow(file).meta.fps ?? 24
    const total = Math.round((seconds * fps) / 4) * 4 + 1
    return { fps, parts: long ? split(total, CLIP * fps) : [total] }
  }
  return { seconds, long, next, width, height, wantsPicture, fileFor, partsOf }
}
async function video(a: Asked, work: Work, signal: AbortSignal): Promise<Result> {
  if (a.best === true) return bestVideo(a, work, signal)
  const { seconds, long, next, width, height, wantsPicture, fileFor, partsOf } = await videoSetup(a)
  let from = a.image ? mediaFile(String(a.image)) : ''
  let note = ''
  if (wantsPicture)
    try {
      const first = await picture({ ...a, width, height }, under(work, 'First picture'), signal)
      from = mediaFile(first.files[0])
      note = `${first.note}Made the picture ${first.files[0]} first, then animated it. `
    } catch (e) {
      signal.throwIfAborted()
      work.say(`Going straight to video, because the first picture failed: ${(e as Error).message.slice(0, 160)}`)
    }
  const file = await fileFor(!!from)
  if (!file) throw new Error('The video model is not installed yet. Open Setup to add it.')
  const { fps, parts } = partsOf(file)
  const values = { prompt: a.prompt, seed: a.seed, width, height }
  const clips: string[] = []
  try {
    for (const [i, frames] of parts.entries()) {
      const part = long ? under(work, `Clip ${i + 1} of ${parts.length}`) : work
      const more = { frames: frames + OVERLAP, overlap: OVERLAP, takeFrom: parts[i - 1] - OVERLAP }
      const made = i
        ? runWorkflow(
            'video',
            next,
            { ...values, seed: a.seed + i, ...more },
            { video: mediaFile(clips[i - 1]) },
            part,
            signal,
          )
        : runWorkflow('video', file, { ...values, frames }, from ? { image: from } : {}, part, signal)
      clips.push((await made)[0])
    }
  } catch (e) {
    // What is finished is worth keeping, unless the user pressed Stop.
    if (signal.aborted || !clips.length) {
      for (const c of clips) fs.rmSync(path.join(MEDIA, c), { force: true })
      throw e
    }
    note += `Only ${clips.length} of ${parts.length} clips could be made: ${(e as Error).message.slice(0, 200)} `
  }
  let files = clips
  if (clips.length > 1)
    try {
      files = [await join(clips)]
      note += `Joined ${clips.length} clips. `
    } catch (e) {
      note += `The clips could not be joined, so they are shown one by one: ${(e as Error).message.slice(0, 200)} `
    }
  const frames = parts.slice(0, clips.length).reduce((x, y) => x + y)
  const made = clips.length < parts.length ? Math.round(frames / fps) : seconds
  return { file, files, size: `${width}x${height}, ${made} seconds`, note }
}

/** Joins clips into one file with the video library that comes with ComfyUI, and removes the clips. */
async function join(clips: string[]): Promise<string> {
  const comfy = comfyFolder()
  if (!comfy) throw new Error('ComfyUI has no .venv folder here.')
  const name = `${randomUUID()}.mp4`
  const paths = [name, ...clips].map(c => path.join(MEDIA, c))
  try {
    const script = path.join(import.meta.dirname, 'join-clips.py')
    await promisify(execFile)(path.join(comfy, '.venv/bin/python'), [script, ...paths], { timeout: 120_000 })
  } catch (e) {
    fs.rmSync(paths[0], { force: true })
    throw e
  }
  for (const p of paths.slice(1)) fs.rmSync(p, { force: true })
  return name
}

/** What a step of a workflow does, in plain words. */
const plainName = (type: string) =>
  ({
    KSampler: 'Drawing',
    VAEDecodeTiled: 'Finishing the picture',
    VAEDecode: 'Finishing the picture',
    VAEEncodeTiled: 'Reading the frames',
    CLIPTextEncode: 'Reading the description',
    SeedVR2PostProcessing: 'Matching the colours',
    SaveImage: 'Saving',
    SaveVideo: 'Saving',
    CreateVideo: 'Putting the frames together',
  })[type] ?? (/Loader/.test(type) ? 'Loading the model' : 'Preparing')
const COPIES = 'alcove-copies/alcove'
/** Runs one workflow in ComfyUI and brings back the files it made. `give` holds files the workflow reads. */
function runWorkflow(
  kind: 'image' | 'video',
  file: string,
  values: Values,
  give: Record<string, string>,
  { say, meter }: Work,
  signal: AbortSignal,
): Promise<string[]> {
  return withComfy(kind, say, signal, async () => {
    meter.begin(file)
    const url = settings().comfyUrl
    const sent: Values = {}
    for (const [key, from] of Object.entries(give)) {
      const form = new FormData()
      form.set('image', new Blob([fs.readFileSync(from)]), `alcove-${key}${path.extname(from)}`)
      form.set('overwrite', 'true')
      const up = await fetch(url + '/api/upload/image', { method: 'POST', body: form, signal })
      if (!up.ok) throw new Error(`ComfyUI refused the starting ${key}.`)
      sent[key] = ((await up.json()) as { name: string }).name
    }
    const client = randomUUID()
    const graph = fill(readWorkflow(file).graph, { ...values, ...sent }) as Graph
    // ComfyUI keeps its own copy of everything. In a folder of their own, those copies can be cleared (see startComfy).
    if (!settings().comfyDir)
      for (const n of Object.values(graph)) if (n.inputs.filename_prefix === 'alcove') n.inputs.filename_prefix = COPIES
    const ws = new WebSocket(`${url.replace(/^http/, 'ws')}/ws?clientId=${client}`)
    ws.addEventListener('message', e => {
      if (typeof e.data !== 'string') return
      try {
        const m = JSON.parse(e.data)
        if (m.type === 'execution_cached') meter.cached(m.data.nodes ?? [])
        else if (m.type === 'progress') {
          meter.count(m.data.value, m.data.max)
          say(`Step ${m.data.value} of ${m.data.max}`)
        } else if (m.type === 'executing' && m.data.node) {
          meter.enter(m.data.node)
          say(plainName(graph[m.data.node]?.class_type ?? m.data.node))
        }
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
        meter.end()
        return files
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
  if (!/^[\w-]+\.(png|jpe?g|webp|gif|mp4|webm|mp3|wav|ogg|flac|m4a|aac|weba|glb)$/i.test(name))
    throw new Error('Unknown media file.')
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
/** The files a model can look at. */
export const isPicture = (name: string) => /\.(png|jpe?g|webp|gif)$/i.test(name)

/** The largest file taken from a connected service, in bytes. */
export const LARGEST_FILE = 200e6
/** Stores a finished file from a connected service and returns its new name. What the service calls it is not trusted: the bytes decide. */
export function saveFile(data: Buffer, type: string): string {
  if (data.length > LARGEST_FILE) throw new Error('This file is larger than 200 MB, so it was not kept.')
  const ending = endingOf(data)
  if (!ending) {
    const said = /^[\w.+-]+\/[\w.+-]{1,60}/.exec(type)?.[0]
    throw new Error(
      `This file was not kept${said ? `. It came as ${said}` : ''}, but only pictures (PNG, JPEG, WebP, GIF), sound (MP3, WAV, OGG, FLAC, M4A, AAC, WebM), video (MP4, WebM) and 3D models (GLB) can be shown.`,
    )
  }
  const name = randomUUID() + ending
  fs.writeFileSync(path.join(MEDIA, name), data)
  return name
}
/** The ending that fits what is inside a file, or nothing when it is of no known kind. */
function endingOf(d: Buffer): string {
  const text = (from: number, to: number) => d.toString('latin1', from, to)
  if (text(0, 8) === '\x89PNG\r\n\x1a\n') return '.png'
  if (text(0, 3) === '\xff\xd8\xff') return '.jpg'
  if (/^GIF8[79]a/.test(text(0, 6))) return '.gif'
  if (text(0, 4) === 'RIFF') return { WEBP: '.webp', WAVE: '.wav' }[text(8, 12)] ?? ''
  if (text(0, 4) === 'fLaC') return '.flac'
  if (text(0, 4) === 'OggS') {
    const first = 27 + d[26]
    return /^(\x01vorbis|OpusHead|\x7fFLAC)/.test(text(first, first + 8)) ? '.ogg' : ''
  }
  if (text(0, 4) === 'glTF')
    return d.length >= 20 && d.readUInt32LE(4) === 2 && d.readUInt32LE(8) <= d.length ? '.glb' : ''
  if (text(0, 4) === '\x1aE\xdf\xa3' && text(0, 64).includes('webm')) {
    // The list of tracks comes before the first piece of sound or film.
    const film = d.indexOf(Buffer.from([0x1f, 0x43, 0xb6, 0x75]))
    const tracks = film < 0 ? d : d.subarray(0, film)
    if (['V_VP8', 'V_VP9', 'V_AV1'].some(c => tracks.includes(c))) return '.webm'
    return ['A_OPUS', 'A_VORBIS'].some(c => tracks.includes(c)) ? '.weba' : ''
  }
  if (text(4, 8) === 'ftyp' && text(8, 12) !== 'qt  ') {
    const tracks = inside(d, ['moov', 'trak', 'mdia', 'hdlr']).map(at => text(at + 8, at + 12))
    return tracks.includes('vide') ? '.mp4' : tracks.includes('soun') ? '.m4a' : ''
  }
  if (text(0, 3) === 'ID3') return '.mp3'
  // Bare sound frames have no name in them, only a pattern and a few numbers that must make sense.
  if (d.length > 4 && d[0] === 0xff) {
    const rate = (d[2] >> 2) & 3
    if ((d[1] & 0xe6) === 0xe2 && ((d[1] >> 3) & 3) !== 1 && d[2] >> 4 > 0 && d[2] >> 4 < 15 && rate < 3) return '.mp3'
    if ((d[1] & 0xf6) === 0xf0 && ((d[2] >> 2) & 15) < 13) return '.aac'
  }
  return ''
}
/** Where the boxes at this path start in an MP4 file, which is made of boxes within boxes. */
function inside(d: Buffer, [name, ...rest]: string[], from = 0, to = d.length): number[] {
  const out: number[] = []
  for (let n = 0; n < 10_000 && from + 8 <= to; n++) {
    let size = d.readUInt32BE(from),
      head = 8
    if (size === 1 && from + 16 <= to) {
      size = Number(d.readBigUInt64BE(from + 8))
      head = 16
    } else if (size === 0) size = to - from
    if (size < head || from + size > to) break
    if (d.toString('latin1', from + 4, from + 8) === name)
      out.push(...(rest.length ? inside(d, rest, from + head, from + size) : [from + head]))
    from += size
  }
  return out
}
