// Where everything is kept, and the settings with their defaults and checks.
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DEFAULT_LOOK, isLook, type LookId } from './looks.ts'

export const ROOT = path.resolve(import.meta.dirname, '..')
/** Where everything the app makes or downloads is kept. The packaged app sets this to a folder in the user's home. */
export const BASE = process.env.ALCOVE_HOME ?? ROOT
export const DATA = process.env.ALCOVE_DATA ?? path.join(BASE, 'data')
export const WORKSPACE = process.env.ALCOVE_WORKSPACE ?? path.join(BASE, 'workspace')
export const MEDIA = path.join(DATA, 'media')
export const WORKFLOWS = [path.join(ROOT, 'workflows'), path.join(BASE, 'workflows')]
for (const d of [DATA, WORKSPACE, MEDIA]) fs.mkdirSync(d, { recursive: true })
fs.chmodSync(DATA, 0o700)
export const VERSION: string = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version
/** One of this app's own secret keys, made on first use. */
export function secretFile(name: string): string {
  const f = path.join(DATA, name)
  try {
    return fs.readFileSync(f, 'utf8')
  } catch {
    const k = randomBytes(32).toString('hex')
    fs.writeFileSync(f, k, { mode: 0o600 })
    return k
  }
}

/** Writes a file only this user can read, whole or not at all. */
export function writePrivate(f: string, text: string) {
  fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 })
  fs.writeFileSync(f + '.tmp', text, { mode: 0o600 })
  fs.renameSync(f + '.tmp', f)
}

/** ask: every risky step waits. untilWeb: waits only once the run has read outside content. never: no waiting. */
export type Approval = 'ask' | 'untilWeb' | 'never'

export type Settings = {
  appName: string
  userName: string
  look: LookId
  theme: 'system' | 'light' | 'dark'
  /** How much moves on screen. auto: full, unless the computer asks for less motion. */
  effects: 'auto' | 'full' | 'calm' | 'off'
  instructions: string
  approval: Approval
  /** ask: the system asks for the password before every change to it. once: only before the first, for a while. */
  systemAccess: 'ask' | 'once'
  /** Lets the built-in agent use everything the user can, outside the sandbox and the open folder. */
  fullAccess: boolean
  /** Where models and engines go, which take the most space. Empty keeps them beside the chats. Only setup changes it. */
  filesDir: string
  modelsDir: string
  setupDone: boolean
  /** What was picked during setup, separated by commas. */
  features: string
  chatModel: string
  codeModel: string
  chatThinking: 'off' | 'short' | 'full'
  contextSize: number
  /** Minutes without use before the model leaves the graphics card. 0 keeps it loaded. */
  idleMinutes: number
  /** Loads the model as soon as the user starts to type, so the answer comes sooner. */
  warmUp: boolean
  /** full: as much of the card as helps. share: leaves about half of it for games and other programs. */
  gpuUse: 'full' | 'share'
  llamaServer: string
  externalUrl: string
  searxngUrl: string
  comfyUrl: string
  comfyDir: string
  imageWorkflow: string
  videoWorkflow: string
  verbose: boolean
  desktopControl: boolean
  mcpServe: boolean
  closeToTray: boolean
}

const DEFAULTS: Settings = {
  appName: 'Alcove',
  userName: '',
  look: DEFAULT_LOOK,
  theme: 'system',
  effects: 'auto',
  instructions: '',
  approval: 'ask',
  systemAccess: 'ask',
  fullAccess: false,
  filesDir: '',
  modelsDir: '',
  setupDone: false,
  features: '',
  chatModel: '',
  codeModel: '',
  chatThinking: 'short',
  contextSize: 32768,
  idleMinutes: 5,
  warmUp: true,
  gpuUse: 'full',
  llamaServer: '',
  externalUrl: '',
  searxngUrl: '',
  comfyUrl: 'http://127.0.0.1:8188',
  comfyDir: '',
  imageWorkflow: '',
  videoWorkflow: '',
  verbose: true,
  desktopControl: false,
  mcpServe: false,
  closeToTray: true,
}

const EFFECTS = ['auto', 'full', 'calm', 'off']
const ADDRESSES = ['comfyUrl', 'externalUrl', 'searxngUrl'] as const
function tidy(s: Settings): Settings {
  for (const k of ADDRESSES) s[k] = s[k].replace(/\/+$/, '')
  s.comfyUrl ||= DEFAULTS.comfyUrl
  s.appName ||= DEFAULTS.appName
  return s
}
const FILE = path.join(DATA, 'settings.json')
let current: Settings = { ...DEFAULTS }
try {
  current = tidy({ ...DEFAULTS, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) })
  // Whatever a damaged file says, these are only on when it says exactly so.
  current.fullAccess = current.fullAccess === true
  if (current.systemAccess !== 'once') current.systemAccess = 'ask'
  if (!isLook(current.look)) current.look = DEFAULT_LOOK // such as one that only a newer version has
  if (!EFFECTS.includes(current.effects)) current.effects = 'auto'
} catch {
  /* first start */
}

export const settings = () => current
const files = () => current.filesDir || BASE
export const modelsDir = () => current.modelsDir || process.env.ALCOVE_MODELS || path.join(files(), 'models')
export const enginesDir = () => path.join(files(), 'engines')
export const harnessDir = () => path.join(files(), 'harness')

const isLoopback = (u: string) => {
  try {
    return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(u).hostname)
  } catch {
    return false
  }
}

export function saveSettings(patch: Record<string, unknown>): Settings {
  const next: Record<string, unknown> = { ...current }
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in DEFAULTS)) continue
    if (typeof v !== typeof DEFAULTS[k as keyof Settings]) throw new Error(`Setting "${k}" has the wrong type.`)
    next[k] = typeof v === 'string' ? v.trim() : v
  }
  const s = tidy(next as Settings)
  if (!['ask', 'untilWeb', 'never'].includes(s.approval)) throw new Error('Unknown approval setting.')
  if (!['ask', 'once'].includes(s.systemAccess)) throw new Error('Unknown password setting.')
  if (!isLook(s.look)) throw new Error('Unknown look.')
  if (!['system', 'light', 'dark'].includes(s.theme)) throw new Error('Unknown theme.')
  if (!EFFECTS.includes(s.effects)) throw new Error('Unknown effects setting.')
  if (!['off', 'short', 'full'].includes(s.chatThinking)) throw new Error('Unknown thinking setting.')
  if (!['full', 'share'].includes(s.gpuUse)) throw new Error('Unknown graphics memory setting.')
  if (!Number.isFinite(s.idleMinutes) || s.idleMinutes < 0 || s.idleMinutes > 1440)
    throw new Error('The idle time must be between 0 and 1440 minutes.')
  if (!Number.isInteger(s.contextSize) || s.contextSize < 2048 || s.contextSize > 262144)
    throw new Error('Context size must be between 2048 and 262144.')
  if (
    s.modelsDir &&
    !(path.isAbsolute(s.modelsDir) && fs.statSync(s.modelsDir, { throwIfNoEntry: false })?.isDirectory())
  )
    throw new Error('The models folder must be the full path of a folder that exists.')
  for (const k of ADDRESSES)
    if (s[k] && !isLoopback(s[k]))
      throw new Error('Service addresses must be on this computer (127.0.0.1 or localhost).')
  fs.writeFileSync(FILE + '.tmp', JSON.stringify(s, null, 2), { mode: 0o600 })
  fs.renameSync(FILE + '.tmp', FILE)
  current = s // only once it is safely stored, so an error means nothing changed
  return s
}
