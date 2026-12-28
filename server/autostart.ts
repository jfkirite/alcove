// "Start when I log in", through the standard autostart folder that every Linux desktop reads.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { settings } from './config.ts'

const FILE = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'autostart', 'alcove.desktop')
const command = (): string[] => {
  try {
    const c = JSON.parse(process.env.ALCOVE_LAUNCH ?? '[]')
    return Array.isArray(c) ? c.map(String) : []
  } catch {
    return []
  }
}
/** Quotes one argument by the Desktop Entry rules. */
const quote = (s: string) =>
  `"${s
    .replace(/%/g, '%%')
    .replace(/["`$\\]/g, c => '\\' + c)
    .replace(/\\/g, '\\\\')}"`
const entry = (c: string[]) =>
  `[Desktop Entry]\nType=Application\nName=${settings().appName.replace(/[\r\n\\]/g, ' ')}\nComment=Starts in the background when you log in\nExec=${[...c, '--hidden'].map(quote).join(' ')}\nIcon=alcove\nTerminal=false\nX-GNOME-Autostart-enabled=true\n`
export const autostart = () => ({ can: command().length > 0, on: fs.existsSync(FILE) })
export function setAutostart(on: boolean) {
  if (!on) {
    fs.rmSync(FILE, { force: true })
    return autostart()
  }
  const c = command()
  if (!c.length) throw new Error('Open the app from its own window to turn this on.')
  fs.mkdirSync(path.dirname(FILE), { recursive: true })
  fs.writeFileSync(FILE, entry(c))
  return autostart()
}
/** The program may have been moved or updated since, so keep the entry pointing at it. */
export function refreshAutostart() {
  if (autostart().on && command().length)
    try {
      setAutostart(true)
    } catch {
      /* not important enough to stop for */
    }
}
