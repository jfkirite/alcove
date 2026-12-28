// What this computer has, and what that means for the app. Nothing here assumes one distro or graphics card.
import { execFile, execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { asAdmin, canAsk, NotGiven } from './admin.ts'
import { panel } from './browser-panel.ts'
import { enginesDir, harnessDir, ROOT, settings } from './config.ts'

const PATHS = [...(process.env.PATH ?? '').split(':'), '/usr/bin', '/usr/local/bin', '/bin']
export const which = (c: string) =>
  PATHS.map(d => path.join(d, c)).find(f => {
    try {
      fs.accessSync(f, fs.constants.X_OK)
      return true
    } catch {
      return false
    }
  }) ?? ''

export type Gpu = { vendor: 'nvidia' | 'amd' | 'intel'; name: string; vramMb: number; driver: number; path?: string }
export type Hardware = { cpu: string; avx2: boolean; ramGb: number; gpu: Gpu | null; vulkan: boolean }
let found: Promise<Hardware> | null = null
export const hardware = () => (found ??= detect())
async function detect(): Promise<Hardware> {
  const read = (f: string) => {
    try {
      return fs.readFileSync(f, 'utf8').trim()
    } catch {
      return ''
    }
  }
  let gpu: Gpu | null = null
  const smi = which('nvidia-smi')
  if (smi)
    gpu = await new Promise(ok =>
      execFile(
        smi,
        ['--query-gpu=name,memory.total,driver_version', '--format=csv,noheader,nounits'],
        { timeout: 8000 },
        (e, out) => {
          const best = e
            ? undefined
            : out
                .trim()
                .split('\n')
                .map(l => l.split(',').map(s => s.trim()))
                .sort((a, b) => Number(b[1]) - Number(a[1]))[0]
          ok(best?.[1] ? { vendor: 'nvidia', name: best[0], vramMb: Number(best[1]), driver: parseInt(best[2]) } : null)
        },
      ),
    )
  if (!gpu) {
    const cards = (fs.existsSync('/sys/class/drm') ? fs.readdirSync('/sys/class/drm') : [])
      .filter(c => /^card\d+$/.test(c))
      .map(c => `/sys/class/drm/${c}/device`)
    const of = (id: string) => cards.filter(c => read(`${c}/vendor`) === id)
    const amd = of('0x1002')
      .map(p => ({
        vendor: 'amd' as const,
        name: read(`${p}/product_name`) || 'AMD graphics',
        vramMb: Number(read(`${p}/mem_info_vram_total`)) / 1048576,
        driver: 0,
        path: p,
      }))
      .sort((a, b) => b.vramMb - a.vramMb)[0]
    gpu = amd ?? (of('0x8086')[0] ? { vendor: 'intel', name: 'Intel graphics', vramMb: 0, driver: 0 } : null)
  }
  return {
    cpu: os.cpus()[0]?.model ?? 'Unknown processor',
    avx2: /\bavx2\b/.test(read('/proc/cpuinfo')),
    ramGb: os.totalmem() / 2 ** 30,
    gpu,
    vulkan: ['/usr/lib/x86_64-linux-gnu', '/usr/lib64', '/usr/lib', '/lib64', '/usr/local/lib'].some(d =>
      fs.existsSync(`${d}/libvulkan.so.1`),
    ),
  }
}

/** The ready-made engine is built for systems from late 2023 on. */
let glibc: string | undefined
export function oldSystem(
  version = (glibc ??= String(
    (process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined)?.header
      ?.glibcVersionRuntime ?? '',
  )),
): string {
  const [major, minor] = version.split('.').map(Number)
  return !version || major > 2 || (major === 2 && minor >= 38)
    ? ''
    : `This system is too old for the ready-made engine: it has glibc ${version} and needs 2.38. Ubuntu 24.04, Debian 13, Fedora 39 and newer work. You can still name your own llama-server in Settings.`
}

export type Variant = 'cuda13' | 'cuda12' | 'vulkan' | 'cpu'
export function bestVariant(h: Hardware): Variant {
  if (h.gpu?.vendor === 'nvidia' && h.gpu.driver >= 580) return 'cuda13'
  if (h.gpu?.vendor === 'nvidia' && h.gpu.driver >= 525) return 'cuda12'
  return h.gpu && h.vulkan ? 'vulkan' : 'cpu'
}
/** The engine to use: the one named in Settings, then the one Setup installed, then one from the system. */
export function enginePath(): string {
  if (settings().llamaServer) return settings().llamaServer
  try {
    const dir = fs.readFileSync(path.join(enginesDir(), 'llama-current'), 'utf8').trim()
    const bin = path.join(enginesDir(), dir, 'llama-server')
    if (/^[\w.-]+$/.test(dir) && fs.existsSync(bin)) return bin
  } catch {
    /* Setup has not installed one */
  }
  return which('llama-server') || 'llama-server'
}
export const hasEngine = () =>
  !!settings().externalUrl || (path.isAbsolute(enginePath()) ? fs.existsSync(enginePath()) : !!which(enginePath()))
export const hermesReady = () => fs.existsSync(path.join(harnessDir(), 'hermes/venv/bin/hermes'))
export const claudePath = () =>
  which('claude') || [path.join(os.homedir(), '.local/bin/claude')].find(f => fs.existsSync(f)) || ''
/** Empty until every part is there: `.installing` marks an install that has not finished. */
export function comfyFolder(): string {
  const d = settings().comfyDir || path.join(enginesDir(), 'ComfyUI')
  return !fs.existsSync(path.join(d, '.installing')) &&
    fs.existsSync(path.join(d, 'main.py')) &&
    fs.existsSync(path.join(d, '.venv/bin/python'))
    ? d
    : ''
}

export function browserPath(): string {
  const own = path.join(enginesDir(), 'browser')
  const mine = fs.existsSync(own)
    ? (fs.readdirSync(own, { recursive: true }) as string[]).find(
        f => /(^|\/)chrome$/.test(f) && fs.existsSync(path.join(own, f.split('/')[0], 'INSTALLATION_COMPLETE')),
      )
    : ''
  const p =
    [
      'google-chrome-stable',
      'google-chrome',
      'chromium',
      'chromium-browser',
      'brave-browser',
      'brave',
      'microsoft-edge-stable',
      'vivaldi-stable',
    ]
      .map(which)
      .find(f => f && !fs.realpathSync(f).startsWith('/snap/') && !/snap/.test(fs.realpathSync(f))) ||
    (mine ? path.join(own, mine) : '')
  if (!p) throw new Error('No suitable browser was found for the agent. Open Setup to add one.')
  return p
}
let browserSeen = { at: 0, ok: false }
export const hasBrowser = () => {
  if (panel.here()) return true
  if (Date.now() - browserSeen.at > 5000) {
    try {
      browserPath()
      browserSeen = { at: Date.now(), ok: true }
    } catch {
      browserSeen = { at: Date.now(), ok: false }
    }
  }
  return browserSeen.ok
}

// Distros ---------------------------------------------------------------
type Family = 'debian' | 'fedora' | 'arch' | 'suse' | 'other'
export function distro(
  text = (() => {
    try {
      return fs.readFileSync('/etc/os-release', 'utf8')
    } catch {
      return ''
    }
  })(),
): { name: string; family: Family } {
  const get = (k: string) => new RegExp(`^${k}="?([^"\\n]*)`, 'm').exec(text)?.[1] ?? '',
    ids = `${get('ID')} ${get('ID_LIKE')}`
  return {
    name: get('PRETTY_NAME') || 'Linux',
    family: /debian|ubuntu/.test(ids)
      ? 'debian'
      : /fedora|rhel|centos/.test(ids)
        ? 'fedora'
        : /arch/.test(ids)
          ? 'arch'
          : /suse/.test(ids)
            ? 'suse'
            : 'other',
  }
}
const INSTALL: Record<Family, string> = {
  debian: 'sudo apt install',
  fedora: 'sudo dnf install',
  arch: 'sudo pacman -S --needed',
  suse: 'sudo zypper install',
  other: '',
}
const SCREEN: Record<Family, string> = {
  debian:
    'python3-gi python3-dbus python3-pil gir1.2-atspi-2.0 libnotify-bin gstreamer1.0-tools gstreamer1.0-pipewire gstreamer1.0-plugins-good',
  fedora:
    'python3-gobject python3-dbus python3-pillow at-spi2-core libnotify gstreamer1 pipewire-gstreamer gstreamer1-plugins-good',
  arch: 'python-gobject python-dbus python-pillow at-spi2-core libnotify gst-plugin-pipewire gst-plugins-good',
  suse: 'python3-gobject python3-dbus-python python3-Pillow typelib-1_0-Atspi-2_0 libnotify-tools gstreamer-plugin-pipewire gstreamer-plugins-good',
  other: '',
}
const hint = (pkgs: string) => {
  const f = distro().family
  return f === 'other' ? '' : `${INSTALL[f]} ${pkgs}`
}

export type Check = { ok: boolean; reason: string; command: string }

/** What the packages bring along for systems without it, put there by packaging/stage.mjs. Run from source, nothing is. */
const NATIVE = process.env.ALCOVE_NATIVE ?? path.join(ROOT, 'native')

/** What the ready-made engine expects from the system, and the package that brings it. Small installs can lack these. */
const LIBRARIES: Record<string, Record<Family, string>> = {
  'libgomp.so.1': { debian: 'libgomp1', fedora: 'libgomp', arch: 'gcc-libs', suse: 'libgomp1', other: '' },
  'libssl.so.3': {
    debian: 'libssl3t64',
    // Newer systems come with version 4. Fedora renamed the package for version 3, so ask for the file instead.
    fedora: "'libssl.so.3()(64bit)'",
    arch: 'openssl-3',
    suse: 'libopenssl3',
    other: '',
  },
  'libstdc++.so.6': { debian: 'libstdc++6', fedora: 'libstdc++', arch: 'gcc-libs', suse: 'libstdc++6', other: '' },
}
function lacking(known: string): string[] {
  const lines = known.split('\n').filter(l => l.includes('x86-64'))
  return Object.keys(LIBRARIES).filter(name => lines.length && !lines.some(l => l.trim().startsWith(`${name} `)))
}
const shipped = (library: string) => fs.existsSync(path.join(NATIVE, library, library))
/** Where the ready-made engine finds its libraries. Each shipped one has its own folder, so that it never takes the
 *  place of one the system has: graphics drivers need those. Only for the engine, never for another program. */
export const engineEnv = (dir: string, known = knownLibraries()) => ({
  LD_LIBRARY_PATH: [
    dir,
    ...lacking(known)
      .filter(shipped)
      .map(l => path.join(NATIVE, l)),
  ].join(':'),
})
export function engineLibraries(known = knownLibraries()): Check {
  const missing = lacking(known).filter(l => !shipped(l))
  if (!missing.length || settings().llamaServer) return { ok: true, reason: '', command: '' }
  const packages = [...new Set(missing.map(l => LIBRARIES[l][distro().family]))].join(' ')
  return { ok: false, reason: `This system does not have ${missing.join(' and ')}.`, command: hint(packages) }
}
/** The list the system itself uses to find libraries. Systems without one are not judged. */
function knownLibraries(): string {
  const tool = ['/sbin/ldconfig', '/usr/sbin/ldconfig', '/usr/bin/ldconfig'].find(f => fs.existsSync(f))
  return tool ? (spawnSync(tool, ['-p'], { encoding: 'utf8', timeout: 5000 }).stdout ?? '') : ''
}
type Box = { v: Check; run: string[] }
let box: (Box & { at: number }) | null = null
/** Tries the sandbox for real. If it can't work here, agents get no command tool at all: there is no unprotected fallback. */
export function sandboxState(): Check {
  if (!box || (!box.v.ok && Date.now() - box.at >= 10_000)) box = { ...trySandbox(), at: Date.now() }
  return box.v
}
/** The system's own Bubblewrap comes first: it gets updates, and Ubuntu can only allow that one. */
export function trySandbox(system = which('bwrap'), apparmor = '/etc/apparmor.d'): Box {
  const no = (reason: string, command = ''): Box => {
    const without =
      "Without the sandbox, agents can write files, but they can't run commands or test what they made. Hermes Agent and some connections need it too."
    return { v: { ok: false, reason: `${reason} ${without}`, command }, run: [] }
  }
  const bwrap = system || [path.join(NATIVE, 'bwrap')].find(f => fs.existsSync(f))
  if (!bwrap) return no('Commands need the sandbox program Bubblewrap, which is not installed.', hint('bubblewrap'))
  const args = [
    '--unshare-all',
    '--die-with-parent',
    '--new-session',
    '--cap-drop',
    'ALL',
    '--ro-bind',
    '/',
    '/',
    '--proc',
    '/proc',
    '--dev',
    '/dev',
    '--clearenv',
    '--',
    '/usr/bin/true',
  ]
  const t = spawnSync(bwrap, args, { timeout: 8000, encoding: 'utf8' })
  if (t.status !== 0) {
    const why = (t.stderr || t.error?.message || '').trim().split('\n').pop()!.replace(/\.$/, '')
    if (/uid map|Permission denied|Operation not permitted/i.test(why) && fs.existsSync(apparmor)) {
      // Newer versions of Ubuntu have the profile already. It only counts for the Bubblewrap of the system.
      const only = !system && fs.existsSync(path.join(apparmor, 'bwrap-userns-restrict'))
      return no(
        'This system blocks the sandbox, the closed area that commands run in, until you allow it once.',
        only
          ? 'sudo apt install bubblewrap'
          : `sudo apt install ${system ? '' : 'bubblewrap '}apparmor-profiles && sudo install -m 644 /usr/share/apparmor/extra-profiles/bwrap-userns-restrict /etc/apparmor.d/ && sudo apparmor_parser -r /etc/apparmor.d/bwrap-userns-restrict`,
      )
    }
    // Some systems only run programs that they installed themselves.
    return system
      ? no(`The sandbox can't start on this system: ${why}.`)
      : no(
          `The sandbox that comes with the app can't start: ${why}. The one from your system may work.`,
          hint('bubblewrap'),
        )
  }
  // Memory and process limits need systemd. Without it the sandbox is as closed, only without those limits.
  const run = which('systemd-run'),
    limits = ['--user', '--scope', '--quiet', '--collect', '-p', 'MemoryMax=4G', '-p', 'TasksMax=400', '--']
  const limited = !!run && spawnSync(run, [...limits, '/usr/bin/true'], { timeout: 8000 }).status === 0
  const reason = limited
    ? ''
    : 'Works, but without memory and process limits, because systemd user services are not available.'
  return { v: { ok: true, reason, command: '' }, run: limited ? [run, ...limits, bwrap] : [bwrap] }
}
let canHold: boolean | undefined
/** Runs a program so that Linux keeps its memory use to about this much. The rest stays free for everything else. */
export function heldTo(gb: number): string[] {
  const run = which('systemd-run')
  const limit = ['--user', '--scope', '--quiet', '--collect', '-p', `MemoryHigh=${gb}G`, '--']
  canHold ??= !!run && spawnSync(run, [...limit, '/usr/bin/true'], { timeout: 8000 }).status === 0
  return canHold ? [run, ...limit] : []
}
let canPart: boolean | undefined
/** Runs a program apart from this app, so it shares none of its limits and does not end with it. */
export function ownScope(name = ''): string[] {
  const run = which('systemd-run')
  const apart = ['--user', '--scope', '--quiet', '--collect']
  canPart ??= !!run && spawnSync(run, [...apart, '--', '/usr/bin/true'], { timeout: 8000 }).status === 0
  return canPart ? [run, ...apart, ...(name ? [`--unit=${name}`] : []), '--'] : []
}
/** What programs of the user should find around them: everything except what belongs to this app. */
export const userEnv = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !/^(ALCOVE_|ELECTRON_|APPDIR$|APPIMAGE$|ARGV0$|OWD$)/.test(k)),
  )
/** Why nothing can run in the sandbox now, for everywhere outside of Setup. */
export const noSandbox = () => `${sandboxState().reason} Open Setup to see what to do.`
export function launcher(): string[] {
  if (!sandboxState().ok) throw new Error(noSandbox())
  return box!.run
}

export function screenState(): Check {
  const py = which('python3'),
    t = py
      ? spawnSync(
          py,
          ['-c', 'import dbus, gi, PIL\ngi.require_version("Atspi", "2.0")\nfrom gi.repository import Atspi'],
          { timeout: 10_000 },
        )
      : null
  if (t?.status !== 0)
    return { ok: false, reason: 'PC navigation needs a few system packages.', command: hint(SCREEN[distro().family]) }
  if (!which('spectacle') && !which('gst-launch-1.0'))
    return {
      ok: false,
      reason: 'PC navigation needs a way to take screenshots.',
      command: hint(SCREEN[distro().family]),
    }
  let portal = ''
  try {
    portal = execFileSync(
      'gdbus',
      [
        'introspect',
        '--session',
        '--dest',
        'org.freedesktop.portal.Desktop',
        '--object-path',
        '/org/freedesktop/portal/desktop',
      ],
      { timeout: 5000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    )
  } catch {
    /* no portal */
  }
  if (!/portal\.RemoteDesktop\b/.test(portal))
    return {
      ok: false,
      reason: 'This desktop does not offer remote control to apps. KDE Plasma and GNOME on Wayland do.',
      command: '',
    }
  return { ok: true, reason: '', command: '' }
}

/** The same command without questions, for running it with the rights the user gives in the system's own password window. */
export const asRoot = (command: string) =>
  command
    .replace(/\bsudo /g, '')
    .replace(/\bapt install/g, 'apt-get install -y')
    .replace(/\bdnf install/g, 'dnf install -y')
    .replace(/\bpacman -S/g, 'pacman -S --noconfirm')
    .replace(/\bzypper install/g, 'zypper --non-interactive install')
/** Installs what a check found missing. Only commands from this file are ever run this way. */
export async function installSystem(id: string): Promise<void> {
  const checks: Record<string, () => Check> = { sandbox: sandboxState, screen: screenState, engine: engineLibraries }
  const check = Object.hasOwn(checks, id) ? checks[id]() : null
  if (!check) throw new Error('Unknown program.')
  if (check.ok) return
  if (!check.command || !canAsk()) throw new Error('Your system has to install this. Run the command in a terminal.')
  try {
    const r = await asAdmin(asRoot(check.command))
    if (r.code !== 0) throw new Error(`It could not be installed.\n${r.output.trim().split('\n').slice(-4).join('\n')}`)
  } catch (e) {
    throw e instanceof NotGiven ? new Error('The password was not given, so nothing was installed.') : e
  } finally {
    box = null
  }
}
