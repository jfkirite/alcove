// File access for agents. Sandboxed programs may be swapping folders for links at this very moment, so nothing here
// checks a path and then opens it by name: files are opened first, and the open file itself is checked.
import fs from 'node:fs'
import path from 'node:path'
const C = fs.constants

function relative(root: string, p: string): string {
  const full = path.resolve(root, p.replace(/^\/workspace(\/|$)/, '').replace(/^\/+/, ''))
  if (full !== root && !full.startsWith(root + path.sep)) throw new Error(`"${p}" is outside the workspace.`)
  const rel = path.relative(root, full)
  if (/(^|\/)\.git(\/|$)/i.test(rel)) throw new Error('Files inside .git can only be changed with git_commit.')
  return rel
}
/** Where an open file really is, according to the system. */
function inside(fd: number, root: string, p: string): string {
  const real = fs.readlinkSync(`/proc/self/fd/${fd}`)
  if (real !== root && !real.startsWith(root + path.sep)) throw new Error(`"${p}" is outside the workspace.`)
  const rel = path.relative(root, real)
  if (/(^|\/)\.git(\/|$)/i.test(rel)) throw new Error('Files inside .git can only be changed with git_commit.')
  return rel
}
const using = <T>(fd: number, fn: (fd: number) => T): T => {
  try {
    return fn(fd)
  } finally {
    fs.closeSync(fd)
  }
}

/** Opens a normal file inside the workspace for reading. The caller closes it. */
export function openInside(folder: string, p: string): { fd: number; size: number; rel: string } {
  const root = fs.realpathSync(folder),
    fd = fs.openSync(path.join(root, relative(root, p)), C.O_RDONLY | C.O_NONBLOCK)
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
  let fd = fs.openSync(root, C.O_RDONLY | C.O_DIRECTORY)
  try {
    for (const part of parts) {
      const at = `/proc/self/fd/${fd}/${part}`
      if (create)
        try {
          fs.mkdirSync(at)
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
        }
      const next = fs.openSync(at, C.O_RDONLY | C.O_DIRECTORY)
      fs.closeSync(fd)
      fd = next
      inside(fd, root, p)
    }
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
      path: path.join(inside(fd, root, p), d.name),
      exists: !!fs.lstatSync(`/proc/self/fd/${fd}/${d.name}`, { throwIfNoEntry: false }),
    }))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    return { path: rel, exists: false }
  }
}
type Listed = { path: string; size: number; changed: number; folder: boolean }
export function listInside(folder: string, p = '', max = 500, depth = 6): Listed[] {
  const root = fs.realpathSync(folder),
    out: Listed[] = []
  const walk = (fd: number, rel: string, left: number) => {
    for (const e of fs.readdirSync(`/proc/self/fd/${fd}`, { withFileTypes: true })) {
      if (out.length >= max || ['node_modules', '.git'].includes(e.name) || !(e.isFile() || e.isDirectory())) continue
      const at = `/proc/self/fd/${fd}/${e.name}`,
        st = fs.lstatSync(at, { throwIfNoEntry: false }),
        name = path.join(rel, e.name)
      if (!st) continue
      out.push({ path: name, size: st.size, changed: st.mtimeMs, folder: st.isDirectory() })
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
