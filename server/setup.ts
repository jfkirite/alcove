// Installs the parts that are too large or too machine-specific to ship: the model engine, image tools, Hermes and a browser.
// Everything goes in the app's own folder and needs no administrator rights. The engine and the Python installer are checked against
// fixed checksums before they are unpacked. ComfyUI, the Python packages, Hermes and the browser come from their publishers over HTTPS.
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { BASE, enginesDir, harnessDir, modelsDir, ROOT, saveSettings, settings } from './config.ts'
import { canAsk } from './admin.ts'
import { shortcuts } from './autostart.ts'
import { panel } from './browser-panel.ts'
import { listProjects } from './db.ts'
import { complete, modelFor, suits } from './engine.ts'
import { listDownloads, startDownload, stopDownload } from './hub.ts'
import { generate } from './media.ts'
import { checkFolder, under } from './projects.ts'
import {
  bestVariant,
  claudePath,
  comfyFolder,
  distro,
  engineEnv,
  engineLibraries,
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
const tmp = () => fs.mkdtempSync(path.join(enginesDir(), '.new-'))
async function uv(job: Job): Promise<string> {
  const bin = path.join(enginesDir(), 'uv')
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
      await exec(job, path.join(flat, 'llama-server'), ['--version'], { env: engineEnv(flat) })
      fs.rmSync(path.join(enginesDir(), dir), { recursive: true, force: true })
      fs.renameSync(flat, path.join(enginesDir(), dir))
      fs.writeFileSync(path.join(enginesDir(), 'llama-current'), dir)
    } finally {
      fs.rmSync(d, { recursive: true, force: true })
    }
  },
  async media(job) {
    const u = await uv(job),
      dir = path.join(enginesDir(), 'ComfyUI'),
      env = { UV_PYTHON_INSTALL_DIR: path.join(enginesDir(), 'python'), UV_CACHE_DIR: path.join(enginesDir(), 'cache') }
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
    // On AMD the automatic choice needs ROCm on the system, and quietly leaves the card out without it.
    const brand = (await hardware()).gpu?.vendor
    job.step = 'Downloading the image and video libraries (several GB)'
    await exec(
      job,
      u,
      [
        'pip',
        'install',
        '--python',
        py,
        'torch',
        'torchvision',
        'torchaudio',
        `--torch-backend=${brand === 'amd' ? 'rocm7.2' : 'auto'}`,
      ],
      { env },
    )
    await exec(job, u, ['pip', 'install', '--python', py, '-r', path.join(dir, 'requirements.txt')], { env })
    job.step = 'Checking that it runs'
    await exec(job, py, ['-c', 'import torch, aiohttp, safetensors; print(torch.__version__)'])
    if (brand === 'nvidia' || brand === 'amd')
      try {
        await exec(job, py, ['-c', 'import torch, sys; sys.exit(0 if torch.cuda.is_available() else 1)'])
      } catch {
        job.ctl.signal.throwIfAborted()
        throw new Error(
          brand === 'amd'
            ? 'The image tools can not use this graphics card. AMD supports the Radeon RX 6000 series and newer, and your user must be in the groups "render" and "video". Chat and coding work without this.'
            : 'The image tools can not use this graphics card. Update the NVIDIA driver, restart, and try again. Chat and coding work without this.',
        )
      }
    fs.rmSync(marker)
    fs.rmSync(env.UV_CACHE_DIR, { recursive: true, force: true })
  },
  async hermes(job) {
    const u = await uv(job),
      dir = path.join(harnessDir(), 'hermes'),
      env = {
        UV_PYTHON_INSTALL_DIR: path.join(dir, 'python'),
        UV_CACHE_DIR: path.join(enginesDir(), 'cache-hermes'),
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
      { env: { PLAYWRIGHT_BROWSERS_PATH: path.join(enginesDir(), 'browser') } },
    )
  },
}
export function install(id: PartId) {
  if (!(id in WORK)) throw new Error('Unknown part.')
  if (jobs.get(id)?.state === 'working') return
  needPlace()
  if (id === 'engine' && oldSystem()) throw new Error(oldSystem())
  if (id === 'engine' && !engineLibraries().ok)
    throw new Error(`${engineLibraries().reason} Install it first, in Setup.`)
  if (process.arch !== 'x64') throw new Error('Automatic setup supports 64-bit Intel and AMD computers only.')
  fs.mkdirSync(enginesDir(), { recursive: true })
  const need = { engine: 3, media: 20, hermes: 3, browser: 2 }[id],
    disk = fs.statfsSync(enginesDir())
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
export function cancelInstall(id: string) {
  jobs.get(id as PartId)?.ctl.abort()
  const p = PICKS.find(x => x.id === id)
  if (!p) return
  const others = PICKS.filter(x => x !== p && modelJob(x)?.state === 'working') // a file that another one needs goes on
  for (const j of listDownloads()) if (isFile(p, j) && !others.some(o => isFile(o, j))) stopDownload(j.id)
}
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
/** The app itself decides later which model it uses, so ask the same question here. */
const runs = (sizeGb: number, h: Hardware) => suits({ id: '', name: '', vision: true, moe: true, sizeGb }, h)
export const PICKS: Pick[] = [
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
    ok: h => h.ramGb >= 22 && runs(15.6, h),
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
    id: 'enlarge',
    name: 'SeedVR2 3B',
    about: 'Enlarges Best quality videos to 1920 x 1080 and keeps their frames consistent.',
    gb: 4,
    kind: 'video',
    files: [
      ['Comfy-Org/SeedVR2', /seedvr2_3b_int8_convrot\.safetensors$/, 'diffusion_models'],
      ['Comfy-Org/SeedVR2', /seedvr2_ema_vae_fp16\.safetensors$/, 'vae'],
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
const isFile = (p: Pick, j: { repo: string; file: string }) =>
  p.files.some(([repo, re]) => j.repo === repo && re.test(j.file))
/** Some models share a file, so a download alone does not say which model was asked for. */
const asked = new Set<string>()
/** How far the files of a suggested model are, as one job. */
function modelJob(p: Pick) {
  if (!asked.has(p.id)) return null
  const mine = listDownloads().filter(j => isFile(p, j))
  const all = (state: string) => mine.every(j => j.state === state)
  if (all('ready')) return null
  const bad = mine.find(j => j.state === 'failed')
  const stopped = mine.some(j => j.state === 'stopped')
  return {
    state: bad ? ('failed' as const) : stopped ? ('stopped' as const) : ('working' as const),
    step: all('queued') ? 'Waiting' : mine.some(j => j.state === 'checking') ? 'Checking' : 'Downloading',
    done: mine.reduce((n, j) => n + j.done, 0),
    size: p.gb * 1e9,
    error: bad?.error,
  }
}
/** What is still to fetch, in GB. Half-finished files count, because their room is taken already. */
function leftGb(p: Pick): number {
  if (present(p)) return 0
  const top = p.kind === 'chat' ? 'chat' : 'comfy'
  let have = 0
  for (const f of allFiles(path.join(modelsDir(), top))) {
    const name = f.path.replace(/\.[0-9a-f]{12}\.part$/, '')
    if (p.files.some(([, re, kind]) => re.test(kind === 'vae' ? `vae/${path.basename(name)}` : path.basename(name))))
      have += f.size
  }
  return Math.max(0, p.gb - have / 1e9)
}
function allFiles(dir: string): { path: string; size: number }[] {
  try {
    return (fs.readdirSync(dir, { recursive: true }) as string[]).map(f => ({
      path: f,
      size: fs.statSync(path.join(dir, f)).size,
    }))
  } catch {
    return []
  }
}
export async function getModel(id: string) {
  const p = PICKS.find(x => x.id === id)
  if (!p) throw new Error('Unknown model.')
  needPlace()
  asked.add(id)
  for (const [repo, re, kind] of p.files) await startDownload(repo, re, kind)
}

// First steps ------------------------------------------------------------
export type Feature = 'chat' | 'code' | 'image' | 'video'
const lightest = (h: Hardware) => (PICKS.find(p => p.id === 'light')!.ok(h) ? 'light' : 'tiny')
const fits = (id: string, h: Hardware) => PICKS.find(p => p.id === id)!.ok(h)
/** What each kind of work needs. The chat model is part of all of them: it also describes pictures and videos. */
function needs(f: Feature, h: Hardware): { parts: PartId[]; models: string[] } {
  const chat = { parts: ['engine'] as PartId[], models: [lightest(h)] }
  if (f === 'chat') return chat
  if (f === 'code')
    return {
      parts: hasBrowser() ? chat.parts : [...chat.parts, 'browser'],
      models: fits('main', h) ? [...chat.models, 'main'] : chat.models,
    }
  return { parts: [...chat.parts, 'media'], models: [...chat.models, 'image', ...(f === 'video' ? ['video'] : [])] }
}
const FEATURES: [Feature, name: string, about: string][] = [
  ['chat', 'Chat', 'Quick answers, writing, and questions about pictures.'],
  ['code', 'Coding and agents', 'Builds and fixes things in your folders, and does tasks with several steps.'],
  ['image', 'Images', 'Makes pictures from a description, up to 1920 x 1080.'],
  ['video', 'Video', 'Makes short silent videos from a description or a picture.'],
]
function featureList(h: Hardware) {
  return FEATURES.map(([id, name, about]) => {
    const missing = needs(id, h).models.find(m => !fits(m, h) && m !== 'tiny')
    const why = missing
      ? `Needs ${id === 'video' ? 'an NVIDIA or AMD card with 6 GB and 24 GB of memory' : 'an NVIDIA or AMD card with 4 GB and 16 GB of memory'}.`
      : ''
    return { id, name, about, why, ...needs(id, h) }
  })
}
/** Download sizes in GB. */
const PART_GB: Record<PartId, number> = { engine: 0.7, media: 5, browser: 0.2, hermes: 0.3 }

/** The nearest folder that exists already. */
const existing = (p: string): string => (fs.existsSync(p) ? p : existing(path.dirname(p)))
const freeGb = (p: string) => {
  const d = fs.statfsSync(existing(p))
  return (d.bavail * d.bsize) / 1e9
}
/** Whether parts or models are being downloaded. */
export const loading = () =>
  [...jobs.values()].some(j => j.state === 'working') ||
  listDownloads().some(j => ['queued', 'downloading', 'checking'].includes(j.state))
/** The chosen drive may not be connected. Nothing may be written to where it would be. */
function away(): string {
  const dir = settings().filesDir
  if (!dir) return ''
  try {
    checkFolder(path.dirname(dir)) // the folder that was picked, which existed then
    return ''
  } catch {
    return `The drive with your models is not connected: ${dir}. Connect it, or choose another place below.`
  }
}
function needPlace() {
  const why = away()
  if (why) throw new Error(why)
}
function place() {
  const folder = settings().filesDir || BASE
  // Installed programs hold their own location, and running downloads are writing there.
  const installed =
    (fs.existsSync(enginesDir()) && fs.readdirSync(enginesDir()).some(f => !f.startsWith('.'))) ||
    allFiles(path.join(folder, 'models')).some(f => /\.(gguf|safetensors|part)$/.test(f.path))
  return {
    folder,
    usual: BASE,
    freeGb: freeGb(folder),
    usualFreeGb: freeGb(BASE),
    fixed: installed || loading(),
    away: !!away(),
  }
}
/** Keeps models and engines in a folder of their own inside the picked one. Empty goes back to the usual place. */
export function setPlace(picked: string) {
  if (place().fixed)
    throw new Error("Something is installed already or being installed, so the place can't be changed now.")
  if (!picked) return void saveSettings({ filesDir: '' })
  const dir = path.join(checkFolder(picked), 'Alcove')
  if (listProjects().some(p => under(dir, p.folder) || under(p.folder, dir)))
    throw new Error("Agents can change files in that project, so the engines can't go there. Pick another place.")
  const probe = path.join(dir, '.probe')
  try {
    fs.mkdirSync(probe, { recursive: true })
    fs.writeFileSync(path.join(probe, 'run'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    fs.symlinkSync('run', path.join(probe, 'link'))
    execFileSync(path.join(probe, 'link'), { timeout: 5000 })
  } catch {
    throw new Error(
      "Programs can't run from that drive. This is common on drives made for Windows. Pick another place.",
    )
  } finally {
    fs.rmSync(probe, { recursive: true, force: true })
    if (fs.existsSync(dir) && !fs.readdirSync(dir).length) fs.rmdirSync(dir)
  }
  saveSettings({ filesDir: dir })
}
/** Starts everything the picked features need. What is here already is left alone. */
export async function getFeatures(picked: string[]) {
  const h = await hardware()
  const list = featureList(h).filter(f => picked.includes(f.id) && !f.why)
  if (!list.length) throw new Error('Pick at least one thing to do with the app.')
  const state = await setupState()
  if (state.system.problem && !hasEngine()) throw new Error(state.system.problem)
  needPlace()
  const wanted = (ids: 'parts' | 'models', id: string) => list.some(f => (f[ids] as string[]).includes(id))
  const parts = state.parts.filter(p => !p.ready && wanted('parts', p.id))
  const models = state.models.filter(m => !m.ready && wanted('models', m.id))
  const gb = [...parts, ...models].reduce((n, x) => n + x.left, 0)
  if (gb && place().freeGb < roomFor(gb))
    throw new Error(`This needs about ${Math.ceil(roomFor(gb))} GB of free space there.`)
  // The whole choice is kept, also what can't run right now, such as after a driver update.
  saveSettings({
    features: FEATURES.map(f => f[0])
      .filter(id => picked.includes(id))
      .join(','),
  })
  // Something that was picked before and is not any more stops here.
  for (const p of state.parts) if (p.job?.state === 'working' && !wanted('parts', p.id)) cancelInstall(p.id)
  for (const m of state.models) if (m.job?.state === 'working' && !wanted('models', m.id)) cancelInstall(m.id)
  for (const p of parts) install(p.id as PartId)
  for (const m of models) await getModel(m.id)
}
/** Installed programs take more room than their download, and 10 GB always stays free. */
const roomFor = (gb: number) => gb * 1.1 + 10
/** Removes what an install left behind when the app was closed in the middle of it. */
export function tidyInstalls() {
  if (!fs.existsSync(enginesDir())) return
  for (const f of fs.readdirSync(enginesDir()))
    if (f.startsWith('.new-')) fs.rmSync(path.join(enginesDir(), f), { recursive: true, force: true })
}
/** A real try of what was installed: a sentence from the chat model, or a small picture. */
export async function tryOut(what: string, signal: AbortSignal): Promise<{ text?: string; file?: string; ms: number }> {
  const t0 = Date.now()
  const quiet = { say() {}, onText() {}, onThinking() {} }
  if (what === 'image') {
    const prompt = 'A small stone alcove with a lit candle and a clay jug, evening light'
    const { files } = await generate('image', { prompt, width: 768, height: 512 }, quiet.say, signal)
    return { file: files[0], ms: Date.now() - t0 }
  }
  const messages = [{ role: 'user' as const, content: 'Welcome me to my new app in one short, friendly sentence.' }]
  const r = await complete({
    model: await modelFor('chat'),
    activity: 'chat',
    thinking: 'off',
    messages,
    signal,
    ...quiet,
  })
  return { text: r.text.trim(), ms: Date.now() - t0 }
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
            : oldSystem() || away(),
    },
    parts: [
      {
        id: 'engine',
        name: 'Model engine',
        about: `llama.cpp ${ENGINE[v].about}`,
        size: `${ENGINE[v].mb} MB`,
        gb: PART_GB.engine,
        left: PART_GB.engine,
        ready: hasEngine(),
        job: job('engine'),
        needed: true,
      },
      {
        id: 'media',
        name: 'Image and video tools',
        about: 'ComfyUI with its libraries',
        size: 'several GB',
        gb: PART_GB.media,
        left: PART_GB.media,
        ready: !!comfyFolder() && !jobs.has('media'),
        job: job('media'),
        needed: false,
      },
      {
        id: 'browser',
        name: 'Browser for agents',
        about: 'Only needed when no Chrome or Chromium is installed',
        size: '180 MB',
        gb: PART_GB.browser,
        left: PART_GB.browser,
        ready: hasBrowser() && !jobs.has('browser'),
        job: job('browser'),
        needed: false,
      },
      {
        id: 'hermes',
        name: 'Hermes Agent',
        about: 'A second agent with its own memory and skills',
        size: '250 MB',
        gb: PART_GB.hermes,
        left: PART_GB.hermes,
        ready: hermesReady() && !jobs.has('hermes'),
        job: job('hermes'),
        needed: false,
      },
    ].filter(p => p.id !== 'browser' || !panel.here()), // the app window has a browser of its own
    checks: [
      { id: 'engine', name: 'Libraries for the engine', ...engineLibraries(), ask: canAsk() },
      { id: 'sandbox', name: 'Sandbox for commands', ...sandboxState(), ask: canAsk() },
      { id: 'screen', name: 'PC navigation', ...screen, ask: canAsk() },
      {
        id: 'claude',
        name: 'Claude Code',
        ok: claude,
        reason: claude ? '' : 'Optional. Install the claude command yourself to use it in this app.',
        command: '',
        ask: false,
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
      left: leftGb(p),
      job: modelJob(p),
    })),
    suggested: lightest(h),
    features: featureList(h),
    place: place(),
    shortcuts: shortcuts(),
  }
}
