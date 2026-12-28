// Entries for the desktop: starting at login, the app menu and the shortcut. Every Linux desktop reads the same kind of file.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BASE, ROOT, settings, VERSION } from './config.ts'

const SHARE = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local/share')
const FILE = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'autostart', 'alcove.desktop')
/** The one-file version is copied here during setup, so the downloaded file can be deleted. */
const INSTALLED = path.join(BASE, 'Alcove.AppImage')
const started = (): string[] => {
  try {
    const c = JSON.parse(process.env.ALCOVE_LAUNCH ?? '[]')
    return Array.isArray(c) ? c.map(String) : []
  } catch {
    return []
  }
}
const oneFile = () => started().find(f => /\.AppImage$/i.test(f)) ?? ''
const command = () => (oneFile() && fs.existsSync(INSTALLED) ? [INSTALLED] : started())
/** Quotes one argument by the Desktop Entry rules. */
const quote = (s: string) =>
  `"${s
    .replace(/%/g, '%%')
    .replace(/["`$\\]/g, c => '\\' + c)
    .replace(/\\/g, '\\\\')}"`
const entry = (args: string[], comment: string, more = '') =>
  `[Desktop Entry]\nType=Application\nName=${settings().appName.replace(/[\r\n\\]/g, ' ')}\nComment=${comment}\nExec=${args.map(quote).join(' ')}\nIcon=alcove\nTerminal=false\n${more}`
export const autostart = () => ({ can: command().length > 0, on: fs.existsSync(FILE) })
export function setAutostart(on: boolean) {
  if (!on) {
    fs.rmSync(FILE, { force: true })
    return autostart()
  }
  const c = command()
  if (!c.length) throw new Error('Open the app from its own window to turn this on.')
  fs.mkdirSync(path.dirname(FILE), { recursive: true })
  const login = entry(
    [...c, '--hidden'],
    'Starts in the background when you log in',
    'X-GNOME-Autostart-enabled=true\n',
  )
  fs.writeFileSync(FILE, login)
  return autostart()
}
/** The program may have been moved or updated since, so keep the entry and the installed copy up to date. */
export function refreshAutostart() {
  try {
    if (oneFile() && fs.existsSync(INSTALLED) && newer(VERSION, installedVersion())) keepCopy()
    if (inMenu()) useSystemEntry()
  } catch {
    /* not important enough to stop for */
  }
  if (autostart().on && command().length)
    try {
      setAutostart(true)
    } catch {
      /* not important enough to stop for */
    }
}

const NOTE = INSTALLED + '.version'
const installedVersion = () => (fs.existsSync(NOTE) ? fs.readFileSync(NOTE, 'utf8') : '0')
export function newer(a: string, b: string): boolean {
  const [x, y] = [a, b].map(v => v.split('.').map(Number))
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0)
  return false
}
function keepCopy() {
  if (path.resolve(oneFile()) === INSTALLED) return
  // Put in place in one move, because the old copy may be running.
  fs.copyFileSync(oneFile(), INSTALLED + '.new')
  fs.chmodSync(INSTALLED + '.new', 0o755)
  fs.renameSync(INSTALLED + '.new', INSTALLED)
  fs.writeFileSync(NOTE, VERSION)
}

/** Packages from a distro's own installer bring their menu entry with them. */
const inMenu = () => fs.existsSync('/usr/share/applications/alcove.desktop')
export const shortcuts = () => ({ can: started().length > 0, menu: !inMenu(), oneFile: !!oneFile() })
export function setShortcuts(o: { menu: boolean; desktop: boolean }) {
  if (!started().length) throw new Error('Open the app from its own window to add shortcuts.')
  if (oneFile()) keepCopy()
  const icon = [path.join(ROOT, 'assets/icon.png'), path.join(ROOT, '../icon.png')].find(f => fs.existsSync(f))
  if (icon && !inMenu()) {
    const to = path.join(SHARE, 'icons/hicolor/512x512/apps')
    fs.mkdirSync(to, { recursive: true })
    fs.copyFileSync(icon, path.join(to, 'alcove.png'))
  }
  const text = entry(command(), 'Private AI on your own computer', 'Categories=Utility;\nStartupWMClass=alcove\n')
  if (o.menu && !inMenu()) {
    fs.mkdirSync(path.join(SHARE, 'applications'), { recursive: true })
    fs.writeFileSync(path.join(SHARE, 'applications/alcove.desktop'), text)
  }
  if (o.desktop) {
    const file = path.join(desktopFolder(), 'alcove.desktop')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text, { mode: 0o755 })
    try {
      execFileSync('gio', ['set', file, 'metadata::trusted', 'true'], { timeout: 4000, stdio: 'ignore' })
    } catch {
      /* only GNOME asks for this */
    }
  }
}
export function desktopFolder(): string {
  try {
    const d = execFileSync('xdg-user-dir', ['DESKTOP'], { timeout: 3000, encoding: 'utf8' }).trim()
    if (path.isAbsolute(d) && d !== os.homedir()) return d
  } catch {
    /* not installed */
  }
  return path.join(os.homedir(), 'Desktop')
}
/** A menu entry left by the one-file version would hide the one from a package installed since. */
function useSystemEntry() {
  const mine = (f: string) => fs.existsSync(f) && fs.readFileSync(f, 'utf8').includes(INSTALLED)
  const menu = path.join(SHARE, 'applications/alcove.desktop')
  const desk = path.join(desktopFolder(), 'alcove.desktop')
  if (mine(menu)) fs.rmSync(menu)
  if (mine(desk)) fs.writeFileSync(desk, fs.readFileSync('/usr/share/applications/alcove.desktop'), { mode: 0o755 })
}
