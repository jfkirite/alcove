// Installs the parts that are too large or too machine-specific to ship: the model engine, image tools, Hermes and a browser.
// Everything goes in the app's own folder and needs no administrator rights. The engine and the Python installer are checked against
// fixed checksums before they are unpacked. ComfyUI, the Python packages, Hermes and the browser come from their publishers over HTTPS.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { ENGINES, HARNESS, ROOT, modelsDir } from './config.ts'
import { startDownload } from './hub.ts'
import {
  bestVariant,
  claudePath,
  comfyFolder,
  distro,
  oldSystem,
  hardware,
  hasBrowser,
  hasEngine,
  hermesReady,
  sandboxState,
  screenState,
  type Check,
  type Hardware,
  type Variant,
} from './system.ts'

const BUILD = 'b13738',
  LLAMA = `https://github.com/ggml-org/llama.cpp/releases/download/${BUILD}`
const ENGINE: Record<Variant, { about: string; mb: number; files: [string, string][] }> = {
  cuda13: {
    about: 'for NVIDIA graphics cards',
    mb: 642,
    files: [
      [
        `llama-${BUILD}-bin-ubuntu-cuda-13.5-x64.tar.gz`,
        'b81b62e6d4abd8d629d03f08295fdd655511e9dc8fe1e8d0829391b4a6a1f91c',
      ],
      [
        `cudart-llama-${BUILD}-bin-ubuntu-cuda-13.5-x64.tar.gz`,
        'fd2f8892c9552c733951e0a79d3f2ae0f19b38da01e028738de86269bdac6677',
      ],
    ],
  },
  cuda12: {
    about: 'for NVIDIA cards with an older driver',
    mb: 801,
    files: [
      [
        `llama-${BUILD}-bin-ubuntu-cuda-12.8-x64.tar.gz`,
        '687c918e14e1c82f8d1115e5f70fe85dd126c3cf8c6943e894cf8e3d243e9d6b',
      ],
      [
        `cudart-llama-${BUILD}-bin-ubuntu-cuda-12.8-x64.tar.gz`,
        'c02e6350409f7eea4699f0ea9746326485396cae7ffa18f723d48e0b5f1b8bd7',
      ],
    ],
  },
  vulkan: {
    about: 'for AMD, Intel and other graphics cards',
    mb: 28,
    files: [
      [
        `llama-${BUILD}-bin-ubuntu-vulkan-x64.tar.gz`,
        '815cb9eba4a34de47c66ad6bcd350bb428fbf9035c705a8acfe33b1fcd98fe23',
      ],
    ],
  },
  cpu: {
    about: 'using the processor only, which is slow',
    mb: 24,
    files: [
      [`llama-${BUILD}-bin-ubuntu-x64.tar.gz`, 'f7314b66fe1cdc0493b0fdd0eaac72dabca5226d16e442d544f969579c786de4'],
    ],
  },
}
const UV: [string, string] = [
  'https://github.com/astral-sh/uv/releases/download/0.14.0/uv-x86_64-unknown-linux-musl.tar.gz',
  'faea6f7a44be208b108a0356a889cad02491e558920276c8622cf8c9d2caca08',
]
const COMFY = 'v0.50.0',
  HERMES = '0.19.0'

export type PartId = 'engine' | 'media' | 'browser' | 'hermes'
type Job = {
  state: 'working' | 'failed' | 'stopped'
  step: string
  done: number
  size: number
  log: string[]
  error?: string
  ctl: AbortController
}
const jobs = new Map<PartId, Job>()

async function fetchTo(job: Job, url: string, sha: string | null, to: string) {
  const res = await fetch(url, { signal: job.ctl.signal })
  if (!res.ok || !res.body) throw new Error(`The download failed (${res.status}): ${url}`)
  job.done = 0
  job.size = Number(res.headers.get('content-length') ?? 0)
  const h = createHash('sha256'),
    body = res.body as unknown as AsyncIterable<Uint8Array>
  await pipeline(
    async function* () {
      for await (const c of body) {
        h.update(c)
        job.done += c.length
        yield c
      }
    },
    fs.createWriteStream(to, { mode: 0o600 }),
    { signal: job.ctl.signal },
  )
  if (sha && h.digest('hex') !== sha) {
    fs.rmSync(to)
    throw new Error('A downloaded file did not match its published checksum, so it was thrown away.')
  }
}
function exec(
  job: Job,
  cmd: string,
  args: string[],
  o: { cwd?: string; env?: Record<string, string> } = {},
): Promise<void> {
  return new Promise((ok, no) => {
    const p = spawn(cmd, args, {
      cwd: o.cwd,
      env: { ...process.env, ...o.env },
      stdio: ['ignore', 'pipe', 'pipe'],
      signal: job.ctl.signal,
    })
    const keep = (b: Buffer) => {
      job.log.push(
        ...b
          .toString()
          .split(/[\r\n]+/)
          .filter(Boolean),
      )
      if (job.log.length > 200) job.log = job.log.slice(-120)
    }
    p.stdout.on('data', keep)
    p.stderr.on('data', keep)
    p.on('error', no)
    p.on('close', c =>
      c === 0 ? ok() : no(new Error(`${path.basename(cmd)} stopped with code ${c}.\n${job.log.slice(-6).join('\n')}`)),
    )
  })
}
const tmp = () => fs.mkdtempSync(path.join(ENGINES, '.new-'))
async function uv(job: Job): Promise<string> {
  const bin = path.join(ENGINES, 'uv')
  if (fs.existsSync(bin)) return bin
  job.step = 'Getting the Python installer'
  const d = tmp()
  try {
    await fetchTo(job, UV[0], UV[1], path.join(d, 'uv.tgz'))
    await exec(job, 'tar', ['-xzf', path.join(d, 'uv.tgz'), '-C', d, '--strip-components=1'])
    fs.renameSync(path.join(d, 'uv'), bin)
  } finally {
    fs.rmSync(d, { recursive: true, force: true })
  }
  return bin
}
const WORK: Record<PartId, (job: Job) => Promise<void>> = {
  async engine(job) {
    const v = bestVariant(await hardware()),
      dir = `llama-${BUILD}-${v}`,
      d = tmp()
    try {
      const out = path.join(d, 'out')
      fs.mkdirSync(out)
      for (const [i, [f, sha]] of ENGINE[v].files.entries()) {
        job.step = `Downloading the engine ${ENGINE[v].about} (${i + 1} of ${ENGINE[v].files.length})`
        await fetchTo(job, `${LLAMA}/${f}`, sha, path.join(d, 'a.tgz'))
        job.step = 'Unpacking'
        await exec(job, 'tar', ['-xzf', path.join(d, 'a.tgz'), '-C', out, '--no-same-owner'])
      }
      // The archives may hold one folder each. Bring the program and its libraries together.
      const all = fs.readdirSync(out, { recursive: true, withFileTypes: true }).filter(e => !e.isDirectory())
      const flat = path.join(d, 'flat')
      fs.mkdirSync(flat)
      for (const e of all) fs.renameSync(path.join(e.parentPath, e.name), path.join(flat, e.name))
      if (!fs.existsSync(path.join(flat, 'llama-server')))
        throw new Error('The engine download did not contain the expected program.')
      job.step = 'Checking that it runs'
      await exec(job, path.join(flat, 'llama-server'), ['--version'], { env: { LD_LIBRARY_PATH: flat } })
      fs.rmSync(path.join(ENGINES, dir), { recursive: true, force: true })
      fs.renameSync(flat, path.join(ENGINES, dir))
      fs.writeFileSync(path.join(ENGINES, 'llama-current'), dir)
    } finally {
      fs.rmSync(d, { recursive: true, force: true })
    }
  },
  async media(job) {
    const u = await uv(job),
      dir = path.join(ENGINES, 'ComfyUI'),
      env = { UV_PYTHON_INSTALL_DIR: path.join(ENGINES, 'python'), UV_CACHE_DIR: path.join(ENGINES, 'cache') }
    if (!fs.existsSync(path.join(dir, 'main.py'))) {
      job.step = 'Downloading ComfyUI'
      const d = tmp()
      try {
        await fetchTo(
          job,
          `https://github.com/Comfy-Org/ComfyUI/archive/refs/tags/${COMFY}.tar.gz`,
          null,
          path.join(d, 'c.tgz'),
        )
        fs.mkdirSync(path.join(d, 'c'))
        await exec(job, 'tar', [
          '-xzf',
          path.join(d, 'c.tgz'),
          '-C',
          path.join(d, 'c'),
          '--strip-components=1',
          '--no-same-owner',
        ])
        fs.renameSync(path.join(d, 'c'), dir)
      } finally {
        fs.rmSync(d, { recursive: true, force: true })
      }
    }
    // Built under another name, so a half-finished install never looks ready.
    const venv = path.join(dir, '.venv'),
      py = path.join(venv, 'bin/python'),
      marker = path.join(dir, '.installing')
    job.size = 0
    fs.writeFileSync(marker, '')
    job.step = 'Setting up Python'
    await exec(job, u, ['venv', '--clear', '--python', '3.13', '--managed-python', venv], { env })
    job.step = 'Downloading the image and video libraries (several GB)'
    await exec(
      job,
      u,
      ['pip', 'install', '--python', py, 'torch', 'torchvision', 'torchaudio', '--torch-backend=auto'],
      { env },
    )
    await exec(job, u, ['pip', 'install', '--python', py, '-r', path.join(dir, 'requirements.txt')], { env })
    job.step = 'Checking that it runs'
    await exec(job, py, [
      '-c',
      'import torch, aiohttp, safetensors; print(torch.__version__, torch.cuda.is_available())',
    ])
    fs.rmSync(marker)
    fs.rmSync(env.UV_CACHE_DIR, { recursive: true, force: true })
  },
  async hermes(job) {
    const u = await uv(job),
      dir = path.join(HARNESS, 'hermes'),
      env = {
        UV_PYTHON_INSTALL_DIR: path.join(dir, 'python'),
        UV_CACHE_DIR: path.join(ENGINES, 'cache-hermes'),
        UV_LINK_MODE: 'copy',
      }
    fs.mkdirSync(dir, { recursive: true })
    job.size = 0
    job.step = 'Setting up Python'
    await exec(job, u, ['venv', '--clear', '--python', '3.13', '--managed-python', path.join(dir, 'venv')], { env })
    job.step = 'Downloading Hermes Agent'
    await exec(
      job,
      u,
      ['pip', 'install', '--python', path.join(dir, 'venv/bin/python'), `hermes-agent[acp]==${HERMES}`],
      { env },
    )
    fs.rmSync(env.UV_CACHE_DIR, { recursive: true, force: true })
  },
  async browser(job) {
    job.step = 'Downloading Chromium'
    await exec(
      job,
      process.execPath,
      [path.join(ROOT, 'node_modules/playwright-core/cli.js'), 'install', 'chromium', '--no-shell'],
      { env: { PLAYWRIGHT_BROWSERS_PATH: path.join(ENGINES, 'browser') } },
    )
  },
}
export function install(id: PartId) {
  if (!(id in WORK)) throw new Error('Unknown part.')
  if (jobs.get(id)?.state === 'working') return
  if (id === 'engine' && oldSystem()) throw new Error(oldSystem())
  if (process.arch !== 'x64') throw new Error('Automatic setup supports 64-bit Intel and AMD computers only.')
  fs.mkdirSync(ENGINES, { recursive: true })
  const need = { engine: 3, media: 20, hermes: 3, browser: 2 }[id],
    disk = fs.statfsSync(ENGINES)
  if (disk.bavail * disk.bsize < need * 1e9) throw new Error(`This needs about ${need} GB of free disk space.`)
  const job: Job = { state: 'working', step: 'Starting', done: 0, size: 0, log: [], ctl: new AbortController() }
  jobs.set(id, job)
  WORK[id](job).then(
    () => jobs.delete(id),
    e => {
      job.state = job.ctl.signal.aborted ? 'stopped' : 'failed'
      job.error = job.ctl.signal.aborted ? '' : (e as Error).message
    },
  )
}
export const cancelInstall = (id: PartId) => jobs.get(id)?.ctl.abort()
export const cancelAll = () => {
  for (const j of jobs.values()) j.ctl.abort()
}

// Models ----------------------------------------------------------------
type Pick = {
  id: string
  name: string
  about: string
  gb: number
  kind: 'chat' | 'image' | 'video'
  files: [repo: string, file: RegExp, kind: string][]
  ok: (h: Hardware) => boolean
}
const vram = (h: Hardware) => h.gpu?.vramMb ?? 0
const SWIFT = 'OS-Software/Swift-Qwen4-35B-A3B-Uncensored-Heretic-GGUF',
  QWEN = 'HauhauCS/Qwen3.5-4B-Uncensored-HauhauCS-Aggressive',
  LFM = 'AtomicChat/LFM3-1.7B-Uncensored-GGUF',
  ZI = 'Comfy-Org/Z-Image-Turbo',
  WAN = 'Comfy-Org/Wan-2.2'
const PICKS: Pick[] = [
  {
    id: 'tiny',
    name: 'LFM3 1.7B Uncensored',
    about: 'Smallest. Runs on almost any computer. Text only.',
    gb: 1.1,
    kind: 'chat',
    files: [[LFM, /AD-Q4_K_M\.gguf$/, 'chat']],
    ok: () => true,
  },
  {
    id: 'light',
    name: 'Qwen3.5 4B Uncensored',
    about: 'Fast everyday model that also sees pictures.',
    gb: 3.4,
    kind: 'chat',
    files: [
      [QWEN, /Qwen3\.5-4B.*Q4_K_M\.gguf$/, 'chat'],
      [QWEN, /^mmproj.*\.gguf$/, 'chat'],
    ],
    ok: h => vram(h) >= 3900 || h.ramGb >= 11,
  },
  {
    id: 'main',
    name: 'Swift Qwen4 35B Uncensored',
    about: 'Much stronger at code and agent work, and sees pictures. Slower.',
    gb: 28,
    kind: 'chat',
    files: [
      [SWIFT, /GSQ-RCO-IQ3_XXS-00001-of-00002\.gguf$/, 'chat'],
      [SWIFT, /GSQ-RCO-IQ3_XXS-00002-of-00002\.gguf$/, 'chat'],
      [SWIFT, /^mmproj.*\.gguf$/, 'chat'],
    ],
    ok: h => h.ramGb >= 22,
  },
  {
    id: 'main-large',
    name: 'Swift Qwen4 35B Uncensored, higher precision',
    about: 'The same model with less compression, for computers with a lot of memory.',
    gb: 37.1,
    kind: 'chat',
    files: [
      [SWIFT, /UD-Q4_K_XL-00001-of-00002\.gguf$/, 'chat'],
      [SWIFT, /UD-Q4_K_XL-00002-of-00002\.gguf$/, 'chat'],
      [SWIFT, /^mmproj.*\.gguf$/, 'chat'],
    ],
    ok: h => h.ramGb >= 45 || vram(h) >= 31000,
  },
  {
    id: 'image',
    name: 'Z-Image Turbo',
    about: 'Pictures from a description.',
    gb: 10,
    kind: 'image',
    files: [
      [ZI, /z_image_turbo_int8_convrot\.safetensors$/, 'diffusion_models'],
      [ZI, /qwen_3_4b_fp4_mixed\.safetensors$/, 'text_encoders'],
      [ZI, /vae\/ae\.safetensors$/, 'vae'],
    ],
    ok: h => vram(h) >= 3900 && h.gpu?.vendor !== 'intel' && h.ramGb >= 15,
  },
  {
    id: 'image-full',
    name: 'Z-Image Turbo, full quality',
    about: 'The uncompressed version, for cards with 16 GB or more.',
    gb: 20.7,
    kind: 'image',
    files: [
      [ZI, /z_image_turbo_bf16\.safetensors$/, 'diffusion_models'],
      [ZI, /qwen_3_4b\.safetensors$/, 'text_encoders'],
      [ZI, /vae\/ae\.safetensors$/, 'vae'],
    ],
    ok: h => vram(h) >= 15000 && h.gpu?.vendor !== 'intel' && h.ramGb >= 30,
  },
  {
    id: 'video',
    name: 'Wan 2.2 5B Turbo',
    about: 'Short silent clips. Best together with Z-Image Turbo, which makes the picture it animates.',
    gb: 17.4,
    kind: 'video',
    files: [
      [WAN, /wan2\.2_ti2v_5B_fp16\.safetensors$/, 'diffusion_models'],
      [WAN, /umt5_xxl_int8_convrot\.safetensors$/, 'text_encoders'],
      [WAN, /wan2\.2_vae\.safetensors$/, 'vae'],
      ['hum-ma/Wan2.2-TI2V-5B-Turbo-GGUF', /Turbo_lora_rank_64_fp16\.safetensors$/, 'loras'],
    ],
    ok: h => vram(h) >= 5900 && h.gpu?.vendor !== 'intel' && h.ramGb >= 22,
  },
  {
    id: 'video-14b',
    name: 'Wan 2.2 14B',
    about:
      'Better movement and detail, for cards with 16 GB or more. Animates a picture from Z-Image Turbo or your own.',
    gb: 37,
    kind: 'video',
    files: [
      [WAN, /i2v_high_noise_14B_fp8_scaled\.safetensors$/, 'diffusion_models'],
      [WAN, /i2v_low_noise_14B_fp8_scaled\.safetensors$/, 'diffusion_models'],
      [WAN, /i2v_lightx2v_4steps_lora_v1_high_noise\.safetensors$/, 'loras'],
      [WAN, /i2v_lightx2v_4steps_lora_v1_low_noise\.safetensors$/, 'loras'],
      [WAN, /umt5_xxl_int8_convrot\.safetensors$/, 'text_encoders'],
      [WAN, /wan_2\.1_vae\.safetensors$/, 'vae'],
    ],
    ok: h => vram(h) >= 15000 && h.gpu?.vendor !== 'intel' && h.ramGb >= 30,
  },
]
/** Whether every file of a suggested model is here. A language model may be in any folder, as long as its files are together. */
function present(p: Pick): boolean {
  const names = (...dir: string[]) => {
    try {
      return fs.readdirSync(path.join(modelsDir(), ...dir))
    } catch {
      return []
    }
  }
  if (p.kind !== 'chat') return p.files.every(([, re, kind]) => names('comfy', kind).some(f => re.test(`${kind}/${f}`)))
  return ['', ...names('chat')].some(d => {
    const here = names('chat', d)
    return p.files.every(([, re]) => here.some(f => re.test(f)))
  })
}
export async function getModel(id: string) {
  const p = PICKS.find(x => x.id === id)
  if (!p) throw new Error('Unknown model.')
  for (const [repo, re, kind] of p.files) await startDownload(repo, re, kind)
}

let screen: Check | null = null // slow to find out, so only again when asked
export async function setupState(fresh = false) {
  if (fresh || !screen) screen = screenState()
  const h = await hardware(),
    v = bestVariant(h),
    job = (id: PartId) => {
      const j = jobs.get(id)
      return j ? { state: j.state, step: j.step, done: j.done, size: j.size, error: j.error } : null
    }
  const claude = !!claudePath()
  return {
    system: {
      distro: distro().name,
      cpu: h.cpu,
      ramGb: Math.round(h.ramGb),
      gpu: h.gpu ? `${h.gpu.name}${h.gpu.vramMb ? `, ${(h.gpu.vramMb / 1024).toFixed(0)} GB` : ''}` : '',
      problem:
        process.arch !== 'x64' || !h.avx2
          ? 'This processor is not supported by the ready-made engine. It needs a 64-bit Intel or AMD processor with AVX2.'
          : hasEngine()
            ? ''
            : oldSystem(),
    },
    parts: [
      {
        id: 'engine',
        name: 'Model engine',
        about: `llama.cpp ${ENGINE[v].about}`,
        size: `${ENGINE[v].mb} MB`,
        ready: hasEngine(),
        job: job('engine'),
        needed: true,
      },
      {
        id: 'media',
        name: 'Image and video tools',
        about: 'ComfyUI with its libraries',
        size: 'several GB',
        ready: !!comfyFolder() && !jobs.has('media'),
        job: job('media'),
        needed: false,
      },
      {
        id: 'browser',
        name: 'Browser for agents',
        about: 'Only needed when no Chrome or Chromium is installed',
        size: '180 MB',
        ready: hasBrowser(),
        job: job('browser'),
        needed: false,
      },
      {
        id: 'hermes',
        name: 'Hermes Agent',
        about: 'A second agent with its own memory and skills',
        size: '250 MB',
        ready: hermesReady() && !jobs.has('hermes'),
        job: job('hermes'),
        needed: false,
      },
    ],
    checks: [
      { id: 'sandbox', name: 'Sandbox for commands', ...sandboxState() },
      { id: 'screen', name: 'PC navigation', ...screen },
      {
        id: 'claude',
        name: 'Claude Code',
        ok: claude,
        reason: claude ? '' : 'Optional. Install the claude command yourself to use it in this app.',
        command: '',
      },
    ],
    models: PICKS.map(p => ({
      id: p.id,
      name: p.name,
      about: p.about,
      gb: p.gb,
      kind: p.kind,
      fits: p.ok(h),
      ready: present(p),
    })),
    suggested: PICKS.find(p => p.id === 'light')!.ok(h) ? 'light' : 'tiny',
  }
}
