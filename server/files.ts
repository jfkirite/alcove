// File access for agents. Sandboxed programs may be swapping folders for links at this very moment, so nothing here
// checks a path and then opens it by name: files are opened first, and the open file itself is checked.
// With Full access the folder is "/", and a path is the one real place that locate() found and the user was shown.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { closest } from './close.ts'
import { BASE, DATA, ROOT, settings, WORKSPACE } from './config.ts'
const C = fs.constants
/** Opens a folder only to go on from it, which also works where its list can't be read. Node has no name for O_PATH. */
const STEP = 0o10000000 | C.O_DIRECTORY
const EVERYWHERE = '/'

const within = (p: string, root: string) => root === EVERYWHERE || p === root || p.startsWith(root + path.sep)
function relative(root: string, p: string): string {
  const typed = root === EVERYWHERE || within(p, root) ? p : p.replace(/^\/workspace(\/|$)/, '').replace(/^\/+/, '')
  const full = path.resolve(root, typed)
  if (!within(full, root)) throw new Error(`"${p}" is outside the workspace.`)
  const rel = path.relative(root, full)
  if (/(^|\/)\.git(\/|$)/i.test(rel)) throw new Error('Files inside .git can only be changed with git_commit.')
  return rel
}
/** Where an open file really is, according to the system. `at` is where it has to be when it can be anywhere. */
function inside(fd: number, root: string, p: string, at = p): string {
  const real = fs.readlinkSync(`/proc/self/fd/${fd}`)
  if (!within(real, root)) throw new Error(`"${p}" is outside the workspace.`)
  if (root === EVERYWHERE) {
    if (real !== at) throw new Error(`"${p}" was moved or replaced just now, so it was left alone.`)
    if (at === p) offLimits(real) // and not a folder on the way, which can hold more than one thing
  }
  const rel = path.relative(root, real)
  if (/(^|\/)\.git(\/|$)/i.test(rel)) throw new Error('Files inside .git can only be changed with git_commit.')
  return rel
}
const stamp = (f: string) => {
  const s = fs.statSync(f, { throwIfNoEntry: false })
  return s && `${s.dev}:${s.ino}`
}
/**
 * This app's own folders hold its keys, the chats and the programs it runs, so no file tool gets there. They are
 * recognised by what they are and not by their name, because a folder can be reached under several names.
 */
function offLimits(real: string) {
  if (/^\/(proc|sys|dev)(\/|$)/.test(real)) throw new Error(`"${real}" belongs to the system and is not a normal file.`)
  const own = [DATA, BASE, ROOT, settings().filesDir].filter(Boolean).map(stamp),
    free = stamp(WORKSPACE)
  for (let at = real; ; at = path.dirname(at)) {
    const s = stamp(at)
    if (s && s === free) return // the workspace is in there too, but it is for the agents
    if (s && own.includes(s)) throw new Error(`"${real}" belongs to Alcove itself, so agents can't use it.`)
    if (at === '/') return
  }
}
/** The place itself, with every link on the way followed. The end of it may not be there yet. */
function followed(p: string): string {
  try {
    return fs.realpathSync(p)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    return path.join(followed(path.dirname(p)), path.basename(p))
  }
}
/** With Full access: the one real place a path stands for, and whether that is outside the folder of the chat. */
export function locate(folder: string, p: string): { path: string; away: boolean } {
  const root = fs.realpathSync(folder)
  let typed = p.replace(/^~(?=\/|$)/, () => os.homedir())
  // Steps from before Full access was turned on called the folder this.
  if (/^\/workspace(\/|$)/.test(p) && !fs.existsSync('/workspace')) typed = path.join(root, p.slice(10))
  const real = followed(path.resolve(root, typed))
  offLimits(real)
  return { path: real, away: !within(real, root) }
}
/** Where a write inside a folder lands, with every link on the way followed. */
export function landing(folder: string, p: string): string {
  const root = fs.realpathSync(folder)
  return followed(path.join(root, relative(root, p)))
}
const using = <T>(fd: number, fn: (fd: number) => T): T => {
  try {
    return fn(fd)
  } finally {
    fs.closeSync(fd)
  }
}

/** Opens a normal file inside the workspace for reading. The caller closes it. */
/** Files whose name comes closest to one that does not exist. */
function nearFiles(folder: string, p: string): string[] {
  const wanted = path.basename(p).toLowerCase()
  const names = (f: Listed) => [path.basename(f.path), path.parse(f.path).name].map(n => n.toLowerCase())
  try {
    return closest(wanted, listInside(folder), names)
      .slice(0, 5)
      .map(f => f.path)
  } catch {
    return []
  }
}
export function openInside(folder: string, p: string): { fd: number; size: number; rel: string } {
  const root = fs.realpathSync(folder)
  let fd: number
  try {
    fd = fs.openSync(path.join(root, relative(root, p)), C.O_RDONLY | C.O_NONBLOCK)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    const near = nearFiles(folder, p)
    const more = near.length ? ` Close to it: ${near.join(', ')}.` : ''
    throw Object.assign(new Error(`There is no file "${p}" here.${more}`), { code: 'ENOENT' })
  }
  try {
    const rel = inside(fd, root, p),
      st = fs.fstatSync(fd)
    if (!st.isFile()) throw new Error(`"${p}" is not a normal file.`)
    return { fd, size: st.size, rel }
  } catch (e) {
    fs.closeSync(fd)
    throw e
  }
}
export function readInside(folder: string, p: string, max = 2_000_000): string {
  const f = openInside(folder, p)
  return using(f.fd, fd => {
    if (f.size > max) throw new Error(`"${p}" is too large to read here.`)
    const b = Buffer.alloc(f.size)
    let n = 0
    while (n < b.length) {
      const k = fs.readSync(fd, b, n, b.length - n, n)
      if (!k) break
      n += k
    }
    return b.toString('utf8', 0, n)
  })
}
/** Opens the folder a file belongs in, creating missing folders one step at a time. */
function openParent(folder: string, p: string, create: boolean): { fd: number; name: string; root: string } {
  const root = fs.realpathSync(folder),
    parts = relative(root, p).split(path.sep),
    name = parts.pop()!
  if (!name) throw new Error('Give a file name.')
  let fd = fs.openSync(root, STEP),
    now = root
  try {
    for (const part of parts) {
      const at = `/proc/self/fd/${fd}/${part}`
      now = path.join(now, part)
      if (create)
        try {
          fs.mkdirSync(at)
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
        }
      const next = fs.openSync(at, STEP)
      fs.closeSync(fd)
      fd = next
      inside(fd, root, p, now)
    }
    if (root === EVERYWHERE) offLimits(p)
    return { fd, name, root }
  } catch (e) {
    fs.closeSync(fd)
    throw e
  }
}
export function writeInside(folder: string, p: string, text: string): void {
  const dir = openParent(folder, p, true)
  using(dir.fd, d =>
    using(
      fs.openSync(`/proc/self/fd/${d}/${dir.name}`, C.O_WRONLY | C.O_CREAT | C.O_NOFOLLOW | C.O_NONBLOCK, 0o644),
      fd => {
        inside(fd, dir.root, p)
        if (!fs.fstatSync(fd).isFile()) throw new Error(`"${p}" is not a normal file.`)
        fs.ftruncateSync(fd)
        const b = Buffer.from(text)
        let n = 0
        while (n < b.length) n += fs.writeSync(fd, b, n, b.length - n, n)
      },
    ),
  )
}
/** The true place a write would land, for showing to the user. */
export function describeWrite(folder: string, p: string): { path: string; exists: boolean } {
  const root = fs.realpathSync(folder),
    rel = relative(root, p)
  try {
    const d = openParent(folder, p, false)
    return using(d.fd, fd => ({
      path: path.join(inside(fd, root, p, path.dirname(p)), d.name),
      exists: !!fs.lstatSync(`/proc/self/fd/${fd}/${d.name}`, { throwIfNoEntry: false }),
    }))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    return { path: rel, exists: false }
  }
}
type Listed = { path: string; size: number; changed: number; folder: boolean; link: boolean }
export function listInside(folder: string, p = '', max = 500, depth = 6): Listed[] {
  const root = fs.realpathSync(folder),
    out: Listed[] = []
  const walk = (fd: number, rel: string, left: number) => {
    for (const e of fs.readdirSync(`/proc/self/fd/${fd}`, { withFileTypes: true })) {
      const usual = e.isFile() || e.isDirectory() || (root === EVERYWHERE && e.isSymbolicLink())
      if (out.length >= max || ['node_modules', '.git'].includes(e.name) || !usual) continue
      const at = `/proc/self/fd/${fd}/${e.name}`,
        st = fs.lstatSync(at, { throwIfNoEntry: false }),
        name = path.join(rel, e.name)
      if (!st) continue
      const [folder, link] = [st.isDirectory(), st.isSymbolicLink()]
      out.push({ path: name, size: st.size, changed: st.mtimeMs, folder, link })
      if (st.isDirectory() && left > 0) {
        let sub: number
        try {
          sub = fs.openSync(at, C.O_RDONLY | C.O_DIRECTORY | C.O_NOFOLLOW)
        } catch {
          continue
        }
        using(sub, s => walk(s, name, left - 1))
      }
    }
  }
  using(fs.openSync(path.join(root, relative(root, p)), C.O_RDONLY | C.O_DIRECTORY), fd =>
    walk(fd, inside(fd, root, p), depth),
  )
  return out
}
