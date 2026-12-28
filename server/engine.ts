// Owns the graphics card. One tenant at a time: a language model, or ComfyUI for images and video.
import { spawn, execFile, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { DATA, enginesDir, modelsDir, settings } from './config.ts'
import { comfyFolder, enginePath, hardware, heldTo, type Hardware } from './system.ts'

export type LocalModel = { id: string; name: string; sizeGb: number; vision: boolean; moe: boolean }
export type Activity = 'idle' | 'chat' | 'code' | 'agent' | 'image' | 'video'

export function listModels(): LocalModel[] {
  const dir = path.join(modelsDir(), 'chat')
  if (!fs.existsSync(dir)) return []
  const files = (fs.readdirSync(dir, { recursive: true }) as string[]).filter(
    f => f.endsWith('.gguf') && !f.startsWith('.') && !f.includes('/.'),
  )
  const out: LocalModel[] = []
  for (const f of files) {
    const base = path.basename(f)
    if (/^mmproj/i.test(base) || (/-\d{5}-of-\d{5}\.gguf$/.test(base) && !/-00001-of-/.test(base))) continue
    const total = Number(/-of-(\d{5})\.gguf$/.exec(base)?.[1] ?? 1)
    const siblings = files.filter(x => path.dirname(x) === path.dirname(f))
    if (total > 1 && siblings.filter(x => x.includes(base.replace(/-00001-of-.*/, ''))).length < total) continue
    out.push({
      id: f,
      name: base.replace(/(-00001-of-\d{5})?\.gguf$/, ''),
      sizeGb: fs.statSync(path.join(dir, f)).size / 1e9,
      vision: siblings.some(x => /^mmproj/i.test(path.basename(x))),
      moe: /-A\d+(\.\d+)?B/i.test(base),
    })
  }
  return out.sort((a, b) => a.sizeGb - b.sizeGb)
}

/** Whether this computer runs a model at a usable speed. Mixture-of-experts models still do when they are mostly in normal memory. */
export function suits(m: LocalModel, h: Hardware): boolean {
  const vram = (h.gpu?.vramMb ?? 0) / 1024
  if (m.sizeGb <= Math.max(vram * 0.85, h.ramGb * 0.2)) return true
  return m.moe ? m.sizeGb <= vram * 0.8 + h.ramGb * 0.6 : m.sizeGb <= vram * 1.4 && m.sizeGb <= h.ramGb * 0.6
}
export type Auto = { chat: string; see: string; work: string }
/** Chat gets the lightest model, so it answers fast. Code and agents get the strongest one this computer can run. */
export async function autoModels(list = listModels(), h?: Hardware): Promise<Auto> {
  const hw = h ?? (await hardware()),
    good = list.filter(m => suits(m, hw)),
    pool = good.length ? good : list.slice(0, 1)
  return {
    chat: pool[0]?.id ?? '',
    see: pool.find(m => m.vision)?.id ?? pool[0]?.id ?? '',
    work: pool.at(-1)?.id ?? '',
  }
}
/** The user's own choice for this kind of work, or the automatic one. */
export async function modelFor(mode: string, pictures = false): Promise<string> {
  const list = listModels(),
    a = await autoModels(list),
    installed = (id: string) => (list.some(m => m.id === id) ? id : '')
  return mode === 'chat'
    ? installed(settings().chatModel) || (pictures ? a.see : a.chat)
    : installed(settings().codeModel) || a.work
}

class Lock {
  tail: Promise<void> = Promise.resolve()
  waiting = 0
  async run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    let release!: () => void
    const prev = this.tail
    this.tail = new Promise(r => {
      release = r
    })
    this.waiting++
    let stop = () => {}
    try {
      await Promise.race([
        prev,
        new Promise<never>((_ok, no) => {
          stop = () => no(signal!.reason)
          if (signal?.aborted) stop()
          else signal?.addEventListener('abort', stop, { once: true })
        }),
      ])
    } catch (e) {
      this.waiting--
      void prev.then(release)
      throw e
    } finally {
      // give up the place in the queue, but keep the order
      signal?.removeEventListener('abort', stop)
    }
    try {
      signal?.throwIfAborted()
      return await fn()
    } finally {
      this.waiting--
      release()
    }
  }
}

const gpu = new Lock()
let child: ChildProcess | null = null
let loaded = ''
let loadKey = ''
let idleTimer: NodeJS.Timeout | undefined
let port = 0
let key = ''
let log: string[] = []
let activity: Activity = 'idle'
const keepLog = (b: Buffer) => {
  log.push(...b.toString().split('\n').filter(Boolean))
  if (log.length > 400) log = log.slice(-300)
}

export const engineState = () => ({ loaded: child ? loaded : '', activity, log: log.slice(-80) })

const alive = (c: ChildProcess | null): c is ChildProcess => !!c && c.exitCode === null && c.signalCode === null
/** Ends a program and waits until it is gone. */
async function end(c: ChildProcess | null, how: NodeJS.Signals = 'SIGTERM') {
  if (!alive(c)) return
  const gone = new Promise(r => c.once('exit', r)),
    t = setTimeout(() => c.kill('SIGKILL'), 5000)
  c.kill(how)
  await gone
  clearTimeout(t)
}
function stopModel() {
  const c = child
  child = null
  loaded = ''
  return end(c)
}
/** Last resort when the app is ending without warning. */
export const shutdownEngine = () => {
  child?.kill('SIGKILL')
  comfy?.kill('SIGKILL')
}
/** Starts the wait after which an unused model leaves the graphics card. The next message simply loads it again. */
function rest() {
  clearTimeout(idleTimer)
  const minutes = settings().idleMinutes
  if (!minutes || (!child && !comfy && !comfyUsed)) return
  idleTimer = setTimeout(() => {
    if (!gpu.waiting)
      void gpu.run(async () => {
        await unloadAll()
        log.push(`Unloaded after ${minutes} minutes without use.`)
      })
  }, minutes * 60_000)
  idleTimer.unref()
}
/** Applies changed settings: a new idle time counts from here, and a new memory limit frees what is loaded once the work in hand is done. */
export function gpuSettingsChanged(limit: boolean) {
  if (limit) void gpu.run(unloadAll)
  else rest()
}
/** Ends the model and ComfyUI properly and waits until both are gone, which returns their graphics memory and RAM. */
export async function unloadAll() {
  if (alive(comfy)) comfyUsed = false
  else await freeComfy() // started by someone else, so only ask it to let go
  await Promise.all([stopModel(), end(comfy)])
  gpuCache.at = 0 // show the freed memory at once
}

const freePort = () =>
  new Promise<number>((ok, no) => {
    const s = net.createServer()
    s.once('error', no)
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as net.AddressInfo).port
      s.close(() => ok(p))
    })
  })
const pause = (ms: number) => new Promise(r => setTimeout(r, ms))

/** Megabytes to leave free when sharing the card: half of it, and never less than 2 GB. */
export const roomMb = (h: Hardware) => Math.max(2048, Math.round((h.gpu?.vramMb ?? 0) / 2))
function modelArgs(m: LocalModel, contextSize: number, room = 0): string[] {
  const file = path.join(modelsDir(), 'chat', m.id)
  const args = [
    '-m',
    file,
    '-c',
    String(contextSize),
    '-np',
    '1',
    '--jinja',
    '-fa',
    'on',
    '-ctk',
    'q8_0',
    '-ctv',
    'q8_0',
    '--fit-target',
    String(room || 512),
    '--cache-ram',
    '1024',
  ]
  if (m.vision)
    args.push(
      '--mmproj',
      path.join(
        path.dirname(file),
        fs.readdirSync(path.dirname(file)).find(x => /^mmproj/i.test(x))!,
      ),
      ...(m.sizeGb > 5 || room ? ['--no-mmproj-offload'] : []),
    )
  return args
}

async function loadModel(id: string, say: (s: string) => void, signal?: AbortSignal) {
  const want = JSON.stringify([id, settings().contextSize, settings().llamaServer, settings().gpuUse])
  if (child && loadKey === want) return
  const model = listModels().find(m => m.id === id)
  if (!model)
    throw new Error('No language model is ready. Download one on the Models page, then pick it in the prompt box.')
  await stopModel()
  key = randomBytes(24).toString('hex')
  log = []
  say(
    `Loading ${model.name} (${model.sizeGb.toFixed(1)} GB) with ${settings().contextSize.toLocaleString('en')} tokens of context`,
  )
  try {
    await launch(model, want, [], say, signal)
  } catch (e) {
    if (signal?.aborted || !SHORT.test(log.join('\n'))) throw e
    // Another program, such as a game, holds the graphics memory. Run what does not fit in normal memory instead.
    say(
      'Graphics memory is short because other programs are using it, so part of the model will run in normal memory. That is slower',
    )
    log = []
    const less = settings().gpuUse === 'share' ? ['--device', 'none'] : ['--no-mmproj-offload', '--fit-target', '256'] // sharing means never taking more of the card
    try {
      await launch(model, want, less, say, signal)
    } catch (again) {
      if (signal?.aborted || !SHORT.test(log.join('\n'))) throw again
      throw new Error(
        'There is not enough free memory for this model. Close other programs that use the graphics card, or pick a smaller model.',
      )
    }
  }
}
const SHORT = /out of memory|failed to allocate|GGML_ASSERT\(buffer\) failed|unable to allocate/i
/** The end of the engine log without its internal stack trace. */
const lastWords = () =>
  log
    .filter(l => !/^#\d+|backtrace|^\[|ptrace|GDB|warning: /i.test(l.trim()))
    .slice(-4)
    .map(l => l.slice(0, 300))
    .join('\n')

async function launch(
  model: LocalModel,
  want: string,
  extra: string[],
  say: (s: string) => void,
  signal?: AbortSignal,
) {
  port = await freePort()
  const room = settings().gpuUse === 'share' ? roomMb(await hardware()) : 0
  const id = model.id,
    args = [...modelArgs(model, settings().contextSize, room), ...extra, '--host', '127.0.0.1', '--port', String(port)]
  const t0 = Date.now()
  const c = spawn(enginePath(), args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      LLAMA_API_KEY: key,
      ...(path.isAbsolute(enginePath()) && enginePath().startsWith(enginesDir())
        ? { LD_LIBRARY_PATH: path.dirname(enginePath()) }
        : {}),
    },
  })
  let failed = ''
  c.stdout.on('data', keepLog)
  c.stderr.on('data', keepLog)
  c.on('error', e => {
    failed =
      (e as NodeJS.ErrnoException).code === 'ENOENT'
        ? 'The model engine is not installed yet. Open Setup to add it.'
        : e.message
  })
  c.on('exit', code => {
    failed ||= `The model engine stopped${code === null ? '' : ` (exit code ${code})`}.\n${lastWords()}`
    if (child === c) {
      child = null
      loaded = ''
    }
  })
  child = c
  loaded = id
  loadKey = want
  while (Date.now() - t0 < 300_000) {
    if (failed) {
      child = null
      loaded = ''
      throw new Error(failed)
    }
    if (signal?.aborted) {
      await stopModel()
      signal.throwIfAborted()
    }
    try {
      if ((await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) })).ok) {
        say(`Model ready in ${((Date.now() - t0) / 1000).toFixed(1)} s`)
        return
      }
    } catch {
      /* still starting */
    }
    await pause(300)
  }
  await stopModel()
  throw new Error('The model took more than 5 minutes to load.')
}

export type ChatMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: unknown
  tool_calls?: unknown[]
  tool_call_id?: string
  synthetic?: boolean
}
export type Reply = {
  text: string
  thinking: string
  calls: { id: string; name: string; args: string }[]
  promptTokens: number
  tokens: number
  perSecond: number
  finish: string
}

export function complete(o: {
  model: string
  activity: Activity
  messages: ChatMessage[]
  tools?: unknown[]
  thinking?: 'off' | 'short' | 'full'
  signal: AbortSignal
  say: (s: string) => void
  onText: (t: string) => void
  onThinking: (t: string) => void
}): Promise<Reply> {
  if (warming && warming.model !== o.model) warming.ctl.abort()
  if (gpu.waiting && !warming) o.say('Waiting for the graphics card to finish another job')
  return gpu.run(async () => {
    clearTimeout(idleTimer)
    activity = o.activity
    try {
      const ext = settings().externalUrl
      if (!ext) {
        await freeComfy()
        await loadModel(o.model, o.say, o.signal)
      }
      const res = await fetch(`${ext || `http://127.0.0.1:${port}/v1`}/chat/completions`, {
        method: 'POST',
        signal: o.signal,
        headers: { 'content-type': 'application/json', ...(ext ? {} : { authorization: `Bearer ${key}` }) },
        body: JSON.stringify({
          model: o.model,
          messages: o.messages,
          stream: true,
          stream_options: { include_usage: true },
          ...(o.tools?.length ? { tools: o.tools } : {}),
          ...(ext ? {} : THINK[o.thinking ?? 'full']),
        }),
      })
      if (!res.ok || !res.body)
        throw new Error(`The model engine answered with an error (${res.status}): ${(await res.text()).slice(0, 600)}`)
      return await readStream(res.body, o)
    } finally {
      activity = 'idle'
      rest()
    }
  }, o.signal)
}

let warming: { model: string; ctl: AbortController } | null = null
/** Loads a model ahead of a message. Real work always goes first, and an unused model leaves again like any other. */
export function warmUp(model: string): boolean {
  if (gpu.waiting || !model || settings().externalUrl || (child && loaded === model)) return false
  const mine = (warming = { model, ctl: new AbortController() })
  const load = async () => {
    clearTimeout(idleTimer)
    await freeComfy()
    await loadModel(model, () => {}, mine.ctl.signal)
  }
  void gpu
    .run(load, mine.ctl.signal)
    .catch(() => {}) // the message itself will say what is wrong
    .finally(() => {
      if (warming === mine) warming = null
      rest()
    })
  return true
}

/** How long the model may reason before it answers. */
const THINK = {
  full: {},
  short: { thinking_budget_tokens: 220, reasoning_budget_message: '\n\nThat is enough. Now the answer.\n' },
  off: { chat_template_kwargs: { enable_thinking: false } },
}

async function readStream(
  body: ReadableStream<Uint8Array>,
  o: { onText: (t: string) => void; onThinking: (t: string) => void },
): Promise<Reply> {
  const r: Reply = { text: '', thinking: '', calls: [], promptTokens: 0, tokens: 0, perSecond: 0, finish: '' }
  const dec = new TextDecoder()
  let buf = ''
  let first = 0,
    last = 0,
    pieces = 0
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    buf += dec.decode(chunk, { stream: true })
    let nl: number
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (!line.startsWith('data:')) continue
      const data = line.slice(5).trim()
      if (data === '[DONE]') continue
      const j = JSON.parse(data)
      if (j.error) throw new Error(`The model engine reported: ${j.error.message ?? JSON.stringify(j.error)}`)
      if (j.usage) {
        r.promptTokens = j.usage.prompt_tokens ?? 0
        r.tokens = j.usage.completion_tokens ?? 0
      }
      if (j.timings?.predicted_per_second) r.perSecond = j.timings.predicted_per_second
      const c = j.choices?.[0]
      if (!c) continue
      if (c.finish_reason) r.finish = c.finish_reason
      const d = c.delta ?? {}
      if (d.content || d.reasoning_content || d.tool_calls) {
        pieces++
        last = Date.now()
        first ||= last
      }
      if (d.reasoning_content) {
        r.thinking += d.reasoning_content
        o.onThinking(d.reasoning_content)
      }
      if (d.content) {
        r.text += d.content
        o.onText(d.content)
      }
      for (const t of d.tool_calls ?? []) {
        const slot = (r.calls[t.index ?? 0] ??= { id: '', name: '', args: '' })
        if (t.id) slot.id = t.id
        if (t.function?.name) slot.name += t.function.name
        if (t.function?.arguments) slot.args += t.function.arguments
      }
    }
  }
  r.calls = r.calls.filter(Boolean)
  r.tokens ||= pieces
  if (!r.perSecond && last > first) r.perSecond = r.tokens / ((last - first) / 1000)
  return r
}

// ComfyUI ---------------------------------------------------------------
let comfy: ChildProcess | null = null
let comfyUsed = false
const comfyUp = async () => {
  try {
    return (await fetch(settings().comfyUrl + '/api/system_stats', { signal: AbortSignal.timeout(1500) })).ok
  } catch {
    return false
  }
}

export function withComfy<T>(
  kind: 'image' | 'video',
  say: (s: string) => void,
  signal: AbortSignal,
  job: () => Promise<T>,
): Promise<T> {
  warming?.ctl.abort()
  if (gpu.waiting && !warming) say('Waiting for the graphics card to finish another job')
  return gpu.run(async () => {
    clearTimeout(idleTimer)
    activity = kind
    try {
      if (child) {
        say('Unloading the language model to free the graphics card')
        await stopModel()
      }
      if (!(await comfyUp())) await startComfy(say, signal)
      comfyUsed = true
      return await job()
    } finally {
      activity = 'idle'
      rest()
    }
  }, signal)
}
async function startComfy(say: (s: string) => void, signal: AbortSignal) {
  const dir = comfyFolder()
  if (!dir) throw new Error('Image and video generation is not set up yet. Open Setup to add it.')
  const paths = path.join(DATA, 'run', 'comfy-paths.yaml'),
    folders = ['diffusion_models', 'text_encoders', 'vae', 'loras']
  fs.writeFileSync(
    paths,
    JSON.stringify({
      alcove: { base_path: path.join(modelsDir(), 'comfy'), ...Object.fromEntries(folders.map(f => [f, f])) },
    }),
  )
  for (const f of folders) fs.mkdirSync(path.join(modelsDir(), 'comfy', f), { recursive: true })
  say('Starting ComfyUI')
  const u = new URL(settings().comfyUrl)
  // A copy that is still starting after a cancelled request is used again, not started twice.
  let mine = comfy
  if (!alive(mine)) {
    const room = settings().gpuUse === 'share' ? roomMb(await hardware()) : 0
    // The app has its own copy of every result by now.
    if (!settings().comfyDir) fs.rmSync(path.join(dir, 'output/alcove-copies'), { recursive: true, force: true })
    // Half of the memory stays free, so the computer can be used while a video is made. This costs no time.
    // Smaller computers get less than half, because the models need about 10 GB to work with.
    const half = Math.floor((await hardware()).ramGb / 2)
    const [program, ...before] = [...heldTo(Math.max(10, half)), path.join(dir, '.venv/bin/python')]
    mine = comfy = spawn(
      program,
      [
        ...before,
        'main.py',
        '--listen',
        '127.0.0.1',
        '--port',
        u.port || '8188',
        '--disable-auto-launch',
        '--disable-partner-nodes',
        '--extra-model-paths-config',
        paths,
        ...(settings().comfyDir ? [] : ['--cache-ram', String(half)]),
        ...(room ? ['--vram-headroom', (room / 1024).toFixed(1)] : []),
      ],
      { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] },
    )
    mine.stdout!.on('data', keepLog)
    mine.stderr!.on('data', keepLog)
  }
  let failed = ''
  mine.on('error', e => {
    failed = e.message
  })
  mine.on('exit', c => {
    failed ||= `ComfyUI stopped (exit code ${c}).\n${log.slice(-6).join('\n')}`
    if (comfy === mine) comfy = null
  })
  for (let i = 0; i < 360; i++) {
    signal.throwIfAborted()
    if (failed) throw new Error(failed)
    if (await comfyUp()) return
    await pause(500)
  }
  throw new Error('ComfyUI took more than 3 minutes to start.')
}
export const killComfy = () => end(comfy, 'SIGKILL')
async function freeComfy() {
  if (!comfyUsed) return
  comfyUsed = false
  try {
    await fetch(settings().comfyUrl + '/api/free', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"unload_models":true,"free_memory":true}',
      signal: AbortSignal.timeout(10_000),
    })
    await pause(800)
  } catch {
    /* it is not running */
  }
}

type Gpu = { name: string; usedMb: number; totalMb: number; temp: number } | null
let gpuCache = { at: 0, value: null as Gpu }
export async function gpuInfo(): Promise<Gpu> {
  if (Date.now() - gpuCache.at < (activity === 'idle' ? 10_000 : 1500)) return gpuCache.value // each look starts a program
  const hw = await hardware()
  let value: Gpu = null
  if (hw.gpu?.vendor === 'nvidia')
    value = await new Promise(ok =>
      execFile(
        'nvidia-smi',
        ['--query-gpu=name,memory.used,memory.total,temperature.gpu', '--format=csv,noheader,nounits'],
        { timeout: 4000 },
        (e, out) => {
          const f = out
            ?.trim()
            .split('\n')[0]
            ?.split(',')
            .map(s => s.trim())
          ok(
            e || !f || f.length < 4
              ? null
              : { name: f[0].replace('NVIDIA GeForce ', ''), usedMb: +f[1], totalMb: +f[2], temp: +f[3] || 0 },
          )
        },
      ),
    )
  else if (hw.gpu?.vendor === 'amd' && hw.gpu.path) {
    const n = (f: string) => {
      try {
        return Number(fs.readFileSync(path.join(hw.gpu!.path!, f), 'utf8')) || 0
      } catch {
        return 0
      }
    }
    value = { name: hw.gpu.name, usedMb: n('mem_info_vram_used') / 1048576, totalMb: hw.gpu.vramMb, temp: 0 }
  }
  gpuCache = { at: Date.now(), value }
  return value
}
