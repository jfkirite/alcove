// Opens the user's own programs, found by the entries that also fill the app menu and the desktop.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { desktopFolder } from './autostart.ts'
import { WORKSPACE } from './config.ts'
import { listProjects } from './db.ts'
import { ownScope, which } from './system.ts'

export type App = { name: string; command: string[]; terminal: boolean; words: string[] }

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

/** The one program that fits a name, or an error that helps to find it. */
export function findApp(wanted: string, apps = listApps()): App {
  const w = plain(wanted),
    all = w.split(' ')
  const has = (text: string, words: string[]) => words.every(x => ` ${text} `.includes(` ${x} `))
  const ways: ((a: App) => boolean)[] = [
    a => a.words.includes(w),
    a => a.words.some(n => n.startsWith(`${w} `)),
    a => a.words.some(n => has(n, all)),
    a => has(w, plain(a.name).split(' ')),
  ]
  const fits = (w && ways.map(way => apps.filter(way)).find(l => l.length)) || []
  const names = (l: App[]) =>
    l
      .slice(0, 8)
      .map(a => a.name)
      .join(', ')
  if (fits.length > 1) throw new Error(`Several apps fit "${wanted}": ${names(fits)}. Ask the user which one.`)
  if (!fits.length) {
    const near = apps.filter(a => a.words.some(n => n.split(' ').some(x => x.length > 2 && all.includes(x))))
    throw new Error(`There is no app called "${wanted}" here.${near.length ? ` Close to it: ${names(near)}.` : ''}`)
  }
  if (fits[0].terminal) throw new Error(`${fits[0].name} runs in a terminal, so the user has to open it.`)
  return fits[0]
}

/** Starts it the way the app menu would, on its own, so it stays open when this app quits. */
export async function openApp(app: App): Promise<string> {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !/^(ALCOVE_|ELECTRON_|APPDIR$|APPIMAGE$|ARGV0$|OWD$)/.test(k)),
  )
  const [program, ...args] = [...ownScope(), ...app.command]
  const child = spawn(program, args, { cwd: os.homedir(), env, detached: true, stdio: 'ignore' })
  const ended = await new Promise<number | null>((ok, no) => {
    child.once('error', no)
    child.once('exit', code => ok(code))
    setTimeout(() => ok(null), 1500)
  })
  child.unref()
  if (ended) throw new Error(`${app.name} closed again at once (exit code ${ended}).`)
  return `${app.name} was started. You can't see it from here.`
}
