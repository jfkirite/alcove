// Opens the user's own programs, found by the entries that also fill the app menu and the desktop.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { desktopFolder } from './autostart.ts'
import { closest } from './close.ts'
import { WORKSPACE } from './config.ts'
import { listProjects } from './db.ts'
import { ownScope, userEnv, which } from './system.ts'

/** `words` are its names and kinds in every language, `names` only those this user sees. */
export type App = { name: string; command: string[]; terminal: boolean; words: string[]; names: string[] }

const PLACES = () => {
  const home = os.homedir()
  const share = [
    process.env.XDG_DATA_HOME || path.join(home, '.local/share'),
    path.join(home, '.local/share/flatpak/exports/share'),
    ...(process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':'),
    '/var/lib/flatpak/exports/share',
    '/var/lib/snapd/desktop',
  ]
  return [...new Set(share.filter(d => path.isAbsolute(d)).map(d => path.join(d, 'applications')))]
}
const LANGUAGE = (process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || '').slice(0, 2)
const plain = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

/** Splits the Exec line by the Desktop Entry rules. Places for files and addresses stay empty: only the program starts. */
export function commandOf(exec: string, name: string): string[] {
  const out: string[] = []
  let now = '',
    quoted = false,
    some = false
  for (let i = 0; i < exec.length; i++) {
    const c = exec[i]
    if (c === '\\' && i + 1 < exec.length) now += exec[++i]
    else if (c === '"') {
      quoted = !quoted
      some = true
    } else if (!quoted && /\s/.test(c)) {
      if (some || now) out.push(now)
      now = ''
      some = false
    } else now += c
  }
  if (some || now) out.push(now)
  return out
    .filter(a => !/^%[a-bd-zA-Z]$/.test(a))
    .map(a => a.replace(/%(.)/g, (_, c: string) => (c === '%' ? '%' : c === 'c' ? name : '')))
}

function read(file: string): (App & { hidden: boolean }) | null {
  const entry: Record<string, string> = {}
  let inside = false
  for (const line of fs.readFileSync(file, 'utf8').slice(0, 200_000).split('\n')) {
    if (line.startsWith('[')) inside = line.trim() === '[Desktop Entry]'
    const m = inside && /^([\w-]+(?:\[[\w@.-]+\])?)\s*=\s*(.*)$/.exec(line.trim())
    if (m) entry[m[1]] ??= m[2].replace(/\\([sntr\\])/g, (_, c: string) => (c === '\\' ? '\\' : ' '))
  }
  if (entry.Type !== 'Application' || !entry.Name) return null
  const command = commandOf(entry.Exec ?? '', entry.Name)
  const gone = (p?: string) => !p || !(path.isAbsolute(p) ? fs.existsSync(p) : which(p))
  return {
    name: entry.Name,
    command,
    terminal: entry.Terminal === 'true',
    hidden:
      [entry.Hidden, entry.NoDisplay].includes('true') || gone(command[0]) || (!!entry.TryExec && gone(entry.TryExec)),
    names: [entry.Name, entry[`Name[${LANGUAGE}]`] ?? '', entry.GenericName ?? ''].map(plain).filter(Boolean),
    words: Object.keys(entry)
      .filter(k => /^(Name|GenericName)(\[|$)/.test(k))
      .map(k => plain(entry[k])),
  }
}

/** Every program the user could start by hand. The first entry of a name counts, as in the app menu. */
export function listApps(): App[] {
  // Agents write in these folders, so an entry in one of them could start anything under a trusted name.
  const real = (f: string) => {
    try {
      return fs.realpathSync(f)
    } catch {
      return ''
    }
  }
  const agents = [WORKSPACE, ...listProjects().map(p => p.folder)].map(real).filter(Boolean)
  const seen = new Set<string>(),
    apps = new Map<string, App>()
  const add = (dir: string, id: string, menu: boolean) => {
    const file = real(path.join(dir, id))
    if (!file || (menu && seen.has(id)) || agents.some(a => file.startsWith(a + path.sep))) return
    if (menu) seen.add(id)
    try {
      // On the desktop only files that are marked as programs count, which is also what the desktop asks for.
      if (!menu && !(fs.statSync(file).mode & 0o100)) return
      const app = read(file)
      if (app && !app.hidden && !apps.has(plain(app.name))) apps.set(plain(app.name), app)
    } catch {
      /* unreadable */
    }
  }
  const entries = (dir: string, recursive: boolean) => {
    try {
      return (fs.readdirSync(dir, { recursive }) as string[]).filter(f => f.endsWith('.desktop'))
    } catch {
      return []
    }
  }
  for (const dir of PLACES()) for (const id of entries(dir, true)) add(dir, id, true)
  const desk = desktopFolder()
  for (const id of entries(desk, false)) add(desk, id, false)
  return [...apps.values()]
}

/** Words around a name that are not part of it. */
const AROUND =
  /^(?:(?:the|my|a|an|up)\s)+|\s(?:app|game|program|application|please|now|for me|on my (?:pc|computer|laptop))$/g
const joined = (s: string) => s.replaceAll(' ', '')
/** "aoe2" for Age of Empires II, "vsc" for Visual Studio Code. */
const initials = (s: string) =>
  s
    .split(' ')
    .map(x => ({ ii: '2', iii: '3', iv: '4' })[x] ?? (/^\d+$/.test(x) ? x : x[0]))
    .join('')
/** All runs of words in a name as long as the wanted one, so that "crome" finds Google Chrome. */
const runs = (name: string, words: number) => {
  const all = name.split(' ')
  return [
    joined(name),
    ...all.map((_, i) => all.slice(i, i + words).join('')).filter((_, i) => i + words <= all.length),
  ]
}

/** The one program that fits a name, also a misspelled one, or an error that helps to find it. */
export function findApp(wanted: string, apps = listApps()): App {
  let w = plain(wanted)
  while (AROUND.test(w) && w.replace(AROUND, '').trim()) w = w.replace(AROUND, '').trim()
  const all = w.split(' ')
  const has = (text: string, words: string[]) => words.every(x => ` ${text} `.includes(` ${x} `))
  const ways: ((a: App) => boolean)[] = [
    a => a.words.includes(w),
    a => a.words.some(n => joined(n) === joined(w)),
    a => a.words.some(n => n.startsWith(`${w} `)),
    a => a.words.some(n => has(n, all)),
    a => has(w, plain(a.name).split(' ')),
    a => joined(w).length > 2 && a.words.some(n => initials(n).startsWith(joined(w))),
  ]
  const near = () => closest(joined(w), apps, a => a.names.flatMap(n => runs(n, all.length)))
  const fits = (w && [...ways.map(way => () => apps.filter(way)), near].map(f => f()).find(l => l.length)) || []
  const names = (l: App[]) =>
    l
      .slice(0, 8)
      .map(a => a.name)
      .join(', ')
  if (fits.length > 1) throw new Error(`Several apps fit "${wanted}": ${names(fits)}. Ask the user which one.`)
  if (!fits.length) {
    const some = apps.filter(a => a.words.some(n => n.split(' ').some(x => x.length > 2 && all.includes(x))))
    throw new Error(`There is no app called "${wanted}" here.${some.length ? ` Close to it: ${names(some)}.` : ''}`)
  }
  if (fits[0].terminal) throw new Error(`${fits[0].name} runs in a terminal, so the user has to open it.`)
  return fits[0]
}

/** Words that ask to open something, with the usual slips. */
const OPEN =
  /^(?:(?:hey|hi|ok|please|pls|can you|could you|would you|i want to|i wanna|let's|alcove),?\s+)*(?:open|opne|oepn|opem|start|strat|sart|launch|lauch|play|paly)\s+(.{2,60}?)\s*[.!?]*$/i
/** The installed app that a message asks for, so that the model looks here first and not on the internet. */
export function appIn(message: string): string {
  const m = OPEN.exec(message.trim())
  try {
    return m ? findApp(m[1]).name : ''
  } catch {
    return ''
  }
}

/** Starts it the way the app menu would, on its own, so it stays open when this app quits. */
export async function openApp(app: App): Promise<string> {
  const [program, ...args] = [...ownScope(), ...app.command]
  const child = spawn(program, args, { cwd: os.homedir(), env: userEnv(), detached: true, stdio: 'ignore' })
  const ended = await new Promise<number | null>((ok, no) => {
    child.once('error', no)
    child.once('exit', code => ok(code))
    setTimeout(() => ok(null), 1500)
  })
  child.unref()
  if (ended) throw new Error(`${app.name} closed again at once (exit code ${ended}).`)
  return `${app.name} was started. You can't see it from here.`
}
