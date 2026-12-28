// The copies behind Undo: what is in the folders where agents work, and what was in their files before. It needs no git
// and never touches a repository of the user. Like the file tools it opens things first and then looks at what is open,
// because programs may be swapping folders for links at this very moment.
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { DATA } from './config.ts'

const C = fs.constants
/** Opens a folder only to go on from it. Node has no name for O_PATH. */
export const STEP = 0o10000000 | C.O_DIRECTORY
const STORE = path.join(DATA, 'undo'),
  COPIES = path.join(STORE, 'copies')
export const LIMITS = {
  days: 30,
  /** Files and folders in the folder of a chat. */
  entries: 30_000,
  /** Bytes in one file, when it has to be copied, and when the drive can share it between both. */
  copied: 100e6,
  shared: 2e9,
  /** Bytes in all copies, and never more than a tenth of what is free. */
  room: 4e9,
  /** What was done in the last day may take this many times as much, where the drive shares data. */
  recent: 5,
  /** Changes that are remembered, so millions of tiny files can't fill the drive with their names. */
  changes: 1_000_000,
  /** Milliseconds a step may wait for new copies. */
  patience: 10_000,
}
/** Large, and made again by the program they belong to. */
const MADE = new Set(
  '.cache .gradle .mypy_cache .next .nuxt .parcel-cache .pnpm-store .pytest_cache .ruff_cache .tox .turbo .venv __pycache__ bower_components node_modules'.split(
    ' ',
  ),
)
/** Programs put such a file in a folder that can be made again. https://bford.info/cachedir */
const CACHE_MARK = 'Signature: 8a477f597d28d172789f06886806bc55'

export type Why = 'size' | 'room' | 'made' | 'git' | 'drive' | 'closed' | 'name' | 'many' | 'moved'
/** What is at a place. `large` and `left` are known to be there, but no copy is kept of them. */
type There = {
  kind: 'file' | 'link' | 'folder' | 'large' | 'left'
  mode: number
  time: number
  size: number
  /** Changes with every change to it, which nobody can prevent. */
  stamp: string
  /** When it was made, which no program can set. Missing where the drive does not say. */
  born?: number
  copy?: string
  to?: string
  why?: Why
  /** A folder whose list can't be read. */
  closed?: boolean
  /** It took the place of something, and came from where the last look could not see it. */
  alien?: boolean
}
export type State = There | null
export type Row = { path: string; before: State; after: State }

function openStore(): DatabaseSync {
  const open = () => {
    fs.mkdirSync(COPIES, { recursive: true, mode: 0o700 })
    const d = new DatabaseSync(path.join(STORE, 'undo.db'), { timeout: 5000 })
    d.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;
CREATE TABLE IF NOT EXISTS copies(id TEXT PRIMARY KEY, size INTEGER, shared INTEGER);
CREATE TABLE IF NOT EXISTS folders(folder TEXT PRIMARY KEY, at INTEGER, looked INTEGER, cut TEXT);
CREATE TABLE IF NOT EXISTS seen(folder TEXT, path TEXT, state TEXT, at INTEGER, PRIMARY KEY(folder, path)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS steps(seq INTEGER PRIMARY KEY, id TEXT UNIQUE, kind TEXT, chat TEXT, message TEXT, base TEXT, folder TEXT, at INTEGER, ended INTEGER, open INTEGER, notes TEXT, undone TEXT DEFAULT '', covers TEXT DEFAULT '[]', scope TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS files(step TEXT, path TEXT, before TEXT, after TEXT, PRIMARY KEY(step, path)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS s_chat ON steps(chat);
CREATE INDEX IF NOT EXISTS s_path ON seen(path);`)
    for (const t of ['copies', 'folders', 'seen', 'steps', 'files']) d.prepare(`SELECT * FROM ${t} LIMIT 1`).all()
    d.prepare('SELECT f.cut, s.ended FROM folders f, steps s LIMIT 1').all() // a test version had none of these
    return d
  }
  try {
    return open()
  } catch (e) {
    // Locked, or no room on the drive. The copies are fine, so they stay.
    const code = (e as { errcode?: number }).errcode
    if (code && ![1, 11, 26].includes(code & 255)) throw e
    // Damaged. Older steps can't be undone any more, but the app and everything from now on works.
    fs.rmSync(STORE, { recursive: true, force: true })
    return open()
  }
}
export const db = openStore()
export const sql = {
  seen: db.prepare('SELECT path, state, at FROM seen WHERE folder=?'),
  see: db.prepare('INSERT OR REPLACE INTO seen VALUES(?,?,?,?)'),
  unsee: db.prepare('DELETE FROM seen WHERE folder=? AND path=?'),
  sameFile: db.prepare('SELECT state, at FROM seen WHERE path=?'),
  open: db.prepare("SELECT id, folder FROM steps WHERE open=1 AND folder!=''"),
  note: db.prepare('SELECT notes FROM steps WHERE id=?'),
  merge: db.prepare('INSERT INTO files VALUES(?,?,?,?) ON CONFLICT(step, path) DO UPDATE SET after=excluded.after'),
  rows: db.prepare('SELECT path, before, after FROM files WHERE step=? ORDER BY path'),
}
export const json = (s: State) => JSON.stringify(s)
export const rowsOf = (step: string): Row[] =>
  (sql.rows.all(step) as { path: string; before: string; after: string }[]).map(r => ({
    path: r.path,
    before: JSON.parse(r.before),
    after: JSON.parse(r.after),
  }))
export function together(work: () => void) {
  db.exec('BEGIN')
  try {
    work()
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}

// Looking ------------------------------------------------------------------
let since = 0
/** Lets the rest of the app go on in between. */
export async function breathe(signal?: AbortSignal) {
  signal?.throwIfAborted()
  if (performance.now() - since < 12) return
  await nextTurn()
  since = performance.now()
}
/** Opens exactly this place. A link is never followed, neither at the end nor on the way. */
export function openAt(p: string, flags: number): number {
  const fd = fs.openSync(p, flags | C.O_NOFOLLOW | C.O_NONBLOCK)
  if (fs.readlinkSync(`/proc/self/fd/${fd}`) === p) return fd
  fs.closeSync(fd)
  throw Object.assign(new Error(`"${p}" was moved or replaced by a link.`), { code: 'EMOVED' })
}
export const codeOf = (e: unknown) => (e as NodeJS.ErrnoException).code ?? ''
export const nothing = (e: unknown) => ['ENOENT', 'ENOTDIR', 'ELOOP', 'EMOVED'].includes(codeOf(e))
type Stats = fs.BigIntStats
export const stampOf = (s: Stats) => `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`
export function lstat(p: string): Stats | undefined {
  try {
    return fs.lstatSync(p, { bigint: true, throwIfNoEntry: false })
  } catch (e) {
    if (codeOf(e) !== 'ENOTDIR') throw e // a file is where a folder was
  }
}
const basics = (s: Stats, kind: There['kind']): There => ({
  kind,
  mode: Number(s.mode) & 0o7777,
  time: Number(s.mtimeNs / 1000n) / 1000,
  size: kind === 'folder' ? 0 : Number(s.size),
  stamp: stampOf(s),
  ...(s.birthtimeNs && { born: Number(s.birthtimeNs / 1000n) / 1000 }),
})
/** Which one it is, wherever it was moved. Numbers of files are used again, so when it was made counts too. */
export const idOf = (s: There) => [s.stamp.split(':')[1], s.born ?? `${s.size}:${s.time}`].join()
/** When it last changed in any way, also by a new name or new rights. */
const changedAt = (s: There) => Number(BigInt(s.stamp.split(':')[4] || 0) / 1_000_000n)
/** Something that is left out. When its mark changes, something in it did, and that can't be undone. */
function leftOut(at: string, s: Stats, why: Why): There {
  // Looking at a repository writes into it. Only what its history consists of counts.
  const inside = why === 'git' ? ['HEAD', 'logs/HEAD', 'packed-refs', 'refs/heads'] : []
  const marks = inside.map(f => {
    try {
      return lstat(`${at}/${f}`)?.mtimeNs ?? ''
    } catch {
      return ''
    }
  })
  // Without the drive, whose number can be another one after a restart.
  const stamp = ['', s.ino, ...(why === 'git' ? marks : [s.mtimeNs])].join(':')
  return { ...basics(s, 'left'), size: 0, stamp, why }
}
/** What is here, without its content. Undefined for sockets and the like, which hold nothing to bring back. */
function stateAt(at: string, name: string, dev?: bigint): State | undefined {
  const s = lstat(at)
  if (!s) return null
  if (name === '.git') return leftOut(at, s, 'git')
  if (s.isSymbolicLink()) return { ...basics(s, 'link'), to: fs.readlinkSync(at) }
  if (s.isFile()) return basics(s, 'file')
  if (!s.isDirectory()) return undefined
  if (dev !== undefined && s.dev !== dev) return leftOut(at, s, 'drive')
  return MADE.has(name) ? leftOut(at, s, 'made') : basics(s, 'folder')
}
/** Why a folder that is not known by its name is left out, if it is. */
function reason(at: string, names: string[]): Why | undefined {
  if (['HEAD', 'objects', 'refs'].every(n => names.includes(n))) return 'git'
  if (names.includes('pyvenv.cfg')) return 'made'
  if (!names.includes('CACHEDIR.TAG')) return
  try {
    const fd = fs.openSync(`${at}/CACHEDIR.TAG`, C.O_RDONLY | C.O_NOFOLLOW | C.O_NONBLOCK)
    try {
      const b = Buffer.alloc(CACHE_MARK.length)
      fs.readSync(fd, b, 0, b.length, 0)
      return b.toString() === CACHE_MARK ? 'made' : undefined
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return
  }
}

/** What new copies may still take, which is worked out when the first one is made, and until when. */
type Budget = { left?: number; full?: boolean; until: number; /** Bytes that are still to come. */ need?: number }
export const budget = (patience = LIMITS.patience): Budget => ({ until: Date.now() + patience })
/** Room for copies, and how much of it is left. `times` it for what must not go too soon. */
const roomLeft = (times = 1) => {
  const used = usedRoom(),
    disk = fs.statfsSync(STORE)
  return times * Math.min(LIMITS.room, (disk.bavail * disk.bsize + used) / 10) - used
}
/** Copies that share their data with a file that is still there take no room. */
const usedRoom = () =>
  Number(
    db
      .prepare(
        `SELECT TOTAL(size) n FROM copies WHERE NOT shared
         OR id NOT IN (SELECT state->>'copy' FROM seen WHERE state->>'copy' IS NOT NULL)`,
      )
      .get()!.n,
  )
/** Drives that can't share the data of a file between it and its copy. */
const plain = new Set<bigint>()
const CANT_SHARE = ['ENOTSUP', 'EOPNOTSUPP', 'ENOTTY', 'EXDEV', 'ENOSYS']
export const copyPath = (id: string) => path.join(COPIES, id)
async function copyOf(fd: number, s: Stats, b: Budget): Promise<string | Why> {
  const size = Number(s.size),
    id = randomUUID(),
    from = `/proc/self/fd/${fd}`
  const note = (shared: number) => {
    fresh.add(id)
    db.prepare('INSERT INTO copies VALUES(?,?,?)').run(id, size, shared)
  }
  const over = () => Date.now() > b.until
  b.left ??= roomLeft()
  if (!plain.has(s.dev) && size <= LIMITS.shared && !over() && b.left > -LIMITS.room * (LIMITS.recent - 1)) {
    note(1)
    try {
      await fs.promises.copyFile(from, copyPath(id), C.COPYFILE_EXCL | C.COPYFILE_FICLONE_FORCE)
      fs.chmodSync(copyPath(id), 0o600)
      return id
    } catch (e) {
      drop(id)
      if (CANT_SHARE.includes(codeOf(e))) plain.add(s.dev)
    }
  }
  if (size > LIMITS.copied) return 'size'
  if (over() || b.full) return 'room'
  if (size > b.left) {
    b.full = !roomFor(size, Math.max(size, b.need ?? 0))
    if (b.full) return 'room'
    b.left = roomLeft()
  }
  note(0)
  try {
    await fs.promises.copyFile(from, copyPath(id), C.COPYFILE_EXCL)
    fs.chmodSync(copyPath(id), 0o600)
  } catch (e) {
    drop(id)
    return codeOf(e) === 'ENOSPC' ? 'room' : 'closed' // such as a damaged place on the drive
  }
  b.left -= size
  return id
}
function drop(id: string) {
  fs.rmSync(copyPath(id), { force: true })
  db.prepare('DELETE FROM copies WHERE id=?').run(id)
}
async function sameBytes(a: number, b: number, size: number): Promise<boolean> {
  const [x, y] = [Buffer.alloc(Math.min(size, 1 << 18)), Buffer.alloc(Math.min(size, 1 << 18))]
  for (let at = 0; at < size;) {
    const n = fs.readSync(a, x, 0, x.length, at)
    if (n !== fs.readSync(b, y, 0, y.length, at) || !n || x.compare(y, 0, n, 0, n)) return false
    at += n
    await breathe()
  }
  return true
}
const withCopy = async <T>(id: string, work: (fd: number) => Promise<T>, otherwise: T): Promise<T> => {
  let fd: number
  try {
    fd = fs.openSync(copyPath(id), 'r')
  } catch {
    return otherwise
  }
  try {
    return await work(fd)
  } finally {
    fs.closeSync(fd)
  }
}
/** Whether two things are the same to the user. Two copies are compared only when they could be. */
export async function alike(a: State, b: State): Promise<boolean> {
  if (!a || !b) return a === b
  // Untouched, but only one of the two looks had the time or the room to copy it.
  if (a.kind !== b.kind) return (a.kind === 'large' || b.kind === 'large') && a.stamp === b.stamp
  // Not by the stamp of a file: two changes in the same moment can leave the same one.
  if (a.kind !== 'file') return a.stamp === b.stamp || ((a.kind === 'link' || a.kind === 'folder') && a.to === b.to)
  if (a.copy === b.copy) return true
  return a.size === b.size && withCopy(a.copy!, x => withCopy(b.copy!, y => sameBytes(x, y, a.size), false), false)
}
/** Adds the content to what is known about a file. `known` are earlier states that it may still be in. */
async function keep(p: string, s: There, known: State[], b: Budget): Promise<State> {
  let fd: number
  try {
    fd = openAt(p, C.O_RDONLY)
  } catch (e) {
    if (nothing(e)) return null
    // Only its rights changed, so what was in it still is.
    const [dev, ino, size, time] = s.stamp.split(':')
    const old = known.find(k => k?.copy && k.stamp.startsWith(`${dev}:${ino}:${size}:${time}:`))
    return old ? { ...s, copy: again(old.copy!) } : { ...s, kind: 'large', why: 'closed' }
  }
  try {
    const st = fs.fstatSync(fd, { bigint: true })
    if (!st.isFile()) return null
    const now = basics(st, 'file')
    for (const k of known)
      if (k?.copy && k.size === now.size && (await withCopy(k.copy, c => sameBytes(fd, c, now.size), false)))
        return { ...now, copy: again(k.copy) }
    const id = await copyOf(fd, st, b)
    if (id.length < 36) return { ...now, kind: 'large', why: id as Why }
    // It changed while it was copied, so the next look must not trust this one.
    const quiet = stampOf(fs.fstatSync(fd, { bigint: true })) === now.stamp
    return { ...now, copy: id, ...(quiet ? {} : { stamp: `${now.stamp}:moving` }) }
  } finally {
    fs.closeSync(fd)
  }
}
type Known = { state: There; at: number }
/** Whether a file is as it was. One that was only just changed then could have changed again in the same moment. */
const untouched = (k: Known | undefined, s: There) =>
  !!k?.state.copy && k.state.stamp === s.stamp && changedAt(s) + 100 < k.at
/** What is at one place now, with a copy of it. */
export async function glance(p: string, known: State[], b: Budget): Promise<State> {
  let dir: number
  try {
    dir = openAt(path.dirname(p), STEP)
  } catch (e) {
    if (nothing(e)) return null
    throw e
  }
  try {
    const s = stateAt(`/proc/self/fd/${dir}/${path.basename(p)}`, path.basename(p)) ?? null
    if (s?.kind !== 'file') return s
    const seen = (sql.sameFile.all(p) as { state: string; at: number }[]).map(r => ({
      state: JSON.parse(r.state),
      at: r.at,
    }))
    const same = seen.find(k => untouched(k, s))
    return same ? { ...s, copy: again(same.state.copy!) } : await keep(p, s, [...known, ...seen.map(k => k.state)], b)
  } finally {
    fs.closeSync(dir)
  }
}

const UNREADABLE: There = { kind: 'left', mode: 0, time: 0, size: 0, stamp: '', why: 'name' }
/** Everything in a folder, without the content. `cut` is where it stopped when there is more than is looked at. */
async function walk(root: string, known: Map<string, Known>, signal?: AbortSignal) {
  const all = new Map<string, There>(),
    queue = [root]
  let cut: string | undefined, dev: bigint | undefined
  for (let i = 0; i < queue.length && !cut; i++) {
    const dir = queue[i]
    const shut = () => all.set(dir, { ...all.get(dir)!, closed: true })
    let fd: number
    try {
      fd = openAt(dir, C.O_RDONLY | C.O_DIRECTORY)
    } catch (e) {
      if (dir === root) throw e
      if (nothing(e)) all.delete(dir)
      else shut()
      continue
    }
    try {
      const at = `/proc/self/fd/${fd}`,
        names = fs.readdirSync(at).sort()
      dev ??= fs.fstatSync(fd, { bigint: true }).dev
      // One that held ordinary files before stays in, so an agent can't hide it by adding such a file.
      const why = dir === root || known.get(dir)?.state.kind === 'folder' ? undefined : reason(at, names)
      if (why) {
        all.set(dir, leftOut(at, fs.fstatSync(fd, { bigint: true }), why))
        continue
      }
      for (const name of names) {
        const p = path.join(dir, name)
        if (all.size >= LIMITS.entries) {
          cut = p
          break
        }
        // Names from other systems can have signs that get lost here, so the file can't be found by them.
        let s: State | undefined = UNREADABLE
        try {
          if (!name.includes('\ufffd')) s = stateAt(`${at}/${name}`, name, dev)
        } catch (e) {
          if (nothing(e)) continue // gone just now
          if (dir === root) throw e
          shut() // its names can be read, but nothing about them
          break
        }
        if (!s) continue
        all.set(p, s)
        if (s.kind === 'folder') queue.push(p)
      }
    } finally {
      fs.closeSync(fd)
    }
    await breathe(signal)
  }
  return { all, cut }
}
/** Whether the walk comes to `a` before `b`: level by level, and by name in each folder. */
function sooner(a: string, b: string): boolean {
  const [x, y] = [a.split(path.sep), b.split(path.sep)]
  if (x.length !== y.length) return x.length < y.length
  const i = x.findIndex((name, i) => name !== y[i])
  return i >= 0 && x[i] < y[i]
}
/**
 * What was at places that are seen for the first time. Mostly nothing, and then Undo deletes what is there now. But the
 * last look can't see everything, so what may have been there before is never called new.
 */
function unseen(folder: string, known: Map<string, Known>, last: { looked: number | null; cut: string | null }) {
  const hidden = new Map<string, Why>(),
    covered = new Map<string, boolean>()
  for (const [p, { state: s }] of known) {
    covered.set(idOf(s), s.kind !== 'left')
    if (s.kind === 'left' || s.closed) hidden.set(p, s.why ?? 'closed')
  }
  const looked = (last.looked ?? 0) - 100 // the clock of a drive goes in small steps
  /** Older than the last look, but not one of those it saw: it came from somewhere else. */
  const alien = (s: There) =>
    !(covered.get(idOf(s)) ?? (s.born ?? (s.kind === 'left' ? Infinity : changedAt(s))) >= looked)
  const first = (p: string, s: There): State => {
    const dir = path.dirname(p),
      above = hidden.get(dir)
    const beyond = last.cut !== null && (dir === folder || known.has(dir)) && !sooner(p, last.cut)
    const why = above ?? (beyond ? 'many' : alien(s) ? 'moved' : undefined)
    if (!why) return null
    hidden.set(p, why)
    // Nothing happened to it, or only to something in it.
    if ((above || beyond) && (s.kind === 'left' || s.kind === 'folder' || changedAt(s) < looked)) return s
    return { ...s, kind: 'left', why, stamp: '', copy: undefined }
  }
  return { first, alien }
}

const turns = new Map<string, Promise<unknown>>()
/** Two looks at the same folder go one after the other. */
export function inTurn<T>(folder: string, work: () => Promise<T>): Promise<T> {
  const mine = (turns.get(folder) ?? Promise.resolve()).then(work, work)
  turns.set(folder, mine)
  const over = () => turns.get(folder) === mine && turns.delete(folder)
  mine.then(over, over)
  return mine
}
/** Looks at a folder again, keeps what is new in it, and notes what changed for the steps that work in it now. */
export const look = (folder: string, signal?: AbortSignal) => busy(() => lookAt(folder, signal))
async function lookAt(folder: string, signal?: AbortSignal): Promise<{ cut: boolean }> {
  const last = db.prepare('SELECT looked, cut FROM folders WHERE folder=?').get(folder) ?? { looked: null, cut: null }
  const known = new Map<string, Known>()
  for (const r of sql.seen.all(folder) as { path: string; state: string; at: number }[])
    known.set(r.path, { state: JSON.parse(r.state), at: r.at })
  await breathe(signal)
  const at = Date.now()
  // First, so making room does not forget it meanwhile.
  db.prepare('INSERT INTO folders(folder, at) VALUES(?,?) ON CONFLICT DO UPDATE SET at=excluded.at').run(folder, at)
  const { all, cut } = await walk(folder, known, signal)
  const fresh: [string, There][] = []
  for (const [p, s] of all)
    if (s.kind === 'file') {
      const k = known.get(p)
      if (untouched(k, s)) s.copy = k!.state.copy
      else fresh.push([p, s])
    }
  // The small ones first: those are written by people, and all of them fit.
  fresh.sort((a, b) => a[1].size - b[1].size)
  const b = budget()
  b.need = fresh.reduce((n, [, s]) => n + (s.size > LIMITS.copied ? 0 : s.size), 0)
  // One that was moved needs no second copy.
  const body = (s: There) => s.stamp.split(':', 4).join(':')
  const moved = new Map([...known.values()].flatMap(k => (k.state.copy ? [[body(k.state), k.state]] : [])))
  for (const [p, s] of fresh) {
    const now = await keep(p, s, [known.get(p)?.state ?? null, moved.get(body(s)) ?? null], b)
    if (now) all.set(p, now)
    else all.delete(p)
    if (s.size <= LIMITS.copied) b.need -= s.size
    await breathe(signal)
  }
  // What was not looked at this time is not gone. What can't be looked at is not known any more, because the user may go
  // on working there.
  const hidden = [...all].filter(([, s]) => s.closed).map(([p]) => p + path.sep),
    unknown: string[] = []
  for (const [p, k] of known) {
    if (all.has(p)) continue
    let now: State | undefined = null
    if (hidden.some(h => p.startsWith(h))) now = undefined
    else if (cut) now = await glance(p, [k.state], b).catch(() => undefined)
    if (now) all.set(p, now)
    else if (now === undefined) unknown.push(p)
    await breathe(signal)
  }
  const open = (sql.open.all() as { id: string; folder: string }[]).filter(s => s.folder === folder)
  for (const p of unknown) known.delete(p)
  const changes: Row[] = [],
    { first, alien } = unseen(folder, known, last as Parameters<typeof unseen>[2])
  for (const p of new Set([...known.keys(), ...all.keys()])) {
    const after = all.get(p) ?? null,
      old = known.get(p)?.state,
      before = old ?? first(p, after!)
    if (await differs(before, after))
      changes.push({ path: p, before, after: old && after && alien(after) ? { ...after, alien: true } : after })
    await breathe()
  }
  together(() => {
    for (const [p, s] of all) {
      const k = known.get(p)
      const same = k && k.state.stamp === s.stamp && k.state.copy === s.copy
      if (!same || (s.kind === 'file' && !untouched(k, s))) sql.see.run(folder, p, json(s), at)
    }
    for (const p of [...known.keys(), ...unknown]) if (!all.has(p)) sql.unsee.run(folder, p)
    db.prepare('UPDATE folders SET looked=?, cut=? WHERE folder=?').run(at, cut ?? null, folder)
    for (const s of open) for (const c of changes) sql.merge.run(s.id, c.path, json(c.before), json(c.after))
  })
  return { cut: !!cut }
}
/** Whether a step did something to it. A new date alone is nothing to take back. */
export const differs = async (a: State, b: State) =>
  !(await alike(a, b)) || (!!a && !!b && a.kind !== 'link' && a.kind !== 'left' && a.mode !== b.mode)

// Room -------------------------------------------------------------------------
let working = 0,
  tidied = Date.now()
/** Copies that a look or an undo made or found just now, and that are not noted anywhere yet. */
const fresh = new Set<string>()
const again = (copy: string) => {
  fresh.add(copy)
  return copy
}
/** Steps that are being undone now. */
export const held = new Set<string>()
export async function busy<T>(work: () => Promise<T>): Promise<T> {
  working++
  try {
    return await work()
  } finally {
    if (!--working) for (const s of [fresh, held]) s.clear()
  }
}
const DAY = 86_400_000
/** Replies that lost steps to make room. One that still goes on is not whole any more, and has to say so. */
export const shortened = new Set<string>()
/** Forgets replies, or what is known about folders, and deletes the copies that only they needed. */
function forget(what: { replies?: string[]; folder?: string }) {
  for (const message of what.replies ?? []) {
    db.prepare('DELETE FROM files WHERE step IN (SELECT id FROM steps WHERE message=?)').run(message)
    db.prepare('DELETE FROM steps WHERE message=?').run(message)
    shortened.add(message)
  }
  if (what.folder) for (const t of ['seen', 'folders']) db.prepare(`DELETE FROM ${t} WHERE folder=?`).run(what.folder)
  const loose = db
    .prepare(
      `SELECT id FROM copies WHERE id NOT IN (SELECT state->>'copy' c FROM seen WHERE c NOT NULL
       UNION SELECT before->>'copy' c FROM files WHERE c NOT NULL UNION SELECT after->>'copy' c FROM files WHERE c NOT NULL)`,
    )
    .all()
  for (const { id } of loose) if (!fresh.has(String(id))) drop(String(id))
}
/** Replies go as a whole, so that no half of one is left. Not those that work, or are being undone now. */
const repliesBefore = (at: number) =>
  db
    .prepare(
      `SELECT message, json_group_array(id) ids FROM steps GROUP BY message HAVING MAX(open)=0 AND MAX(at)<?
       ORDER BY MAX(seq)`,
    )
    .all(at)
    .filter(r => !(JSON.parse(String(r.ids)) as string[]).some(id => held.has(id)))
    .map(r => String(r.message))
const foldersBefore = (at: number) =>
  db
    .prepare(
      'SELECT folder FROM folders WHERE at<? AND folder NOT IN (SELECT folder FROM steps WHERE open=1) ORDER BY at',
    )
    .all(at)
    .map(f => String(f.folder))
/** First what only makes the next look faster, then the oldest replies. Those of the last day only when `all` may go. */
const mayGo = (all: boolean) => ({
  folders: foldersBefore(Date.now() - DAY),
  replies: all ? repliesBefore(Infinity).slice(0, -1) : repliesBefore(Date.now() - DAY),
})
function makeRoom(enough: () => boolean, all: boolean) {
  const { folders, replies } = mayGo(all)
  for (const what of [...folders.map(folder => ({ folder })), ...replies.map(r => ({ replies: [r] }))]) {
    if (enough()) return
    forget(what)
  }
}
/** How much room there would be without all that may go. */
function mostRoom(all: boolean): number {
  const { folders, replies } = mayGo(all)
  const loose = db
    .prepare(
      `WITH s AS (SELECT folder, state->>'copy' c FROM seen WHERE c NOT NULL),
         f AS (SELECT before, after FROM files WHERE step NOT IN
           (SELECT id FROM steps WHERE message IN (SELECT value FROM json_each(?))))
       SELECT id, size FROM copies WHERE (NOT shared OR id NOT IN (SELECT c FROM s)) AND id NOT IN
         (SELECT c FROM s WHERE folder NOT IN (SELECT value FROM json_each(?))
          UNION SELECT before->>'copy' c FROM f WHERE c NOT NULL UNION SELECT after->>'copy' c FROM f WHERE c NOT NULL)`,
    )
    .all(JSON.stringify(replies), JSON.stringify(folders))
  return loose.reduce((n, c) => n + (fresh.has(String(c.id)) ? 0 : Number(c.size)), roomLeft())
}
/**
 * Room for a new copy. Nothing is forgotten when that would not be enough. And what was done in the last day goes only for
 * a folder that fits in as a whole, because one with too many pictures would push out everything else at every step.
 */
function roomFor(size: number, need: number): boolean {
  for (const all of [false, true]) {
    const most = mostRoom(all)
    if (most < (all ? need : size)) continue
    makeRoom(() => roomLeft() >= Math.min(need, most), all)
    return roomLeft() >= size
  }
  return false
}
/** Now and then, and when a step changed a lot. */
export function tidySometimes(changes: number) {
  if (changes > 5000 || (changes && roomLeft() < 0) || Date.now() - tidied > 3_600_000) tidy()
}
/** Forgets what is too old or too much. */
export function tidy() {
  tidied = Date.now()
  const old = Date.now() - LIMITS.days * DAY,
    changes = () => Number(db.prepare('SELECT COUNT(*) n FROM files').get()!.n)
  for (const folder of foldersBefore(old)) forget({ folder })
  forget({ replies: repliesBefore(old) })
  makeRoom(() => changes() <= LIMITS.changes, true)
  makeRoom(() => roomLeft() >= 0, false)
  makeRoom(() => roomLeft(LIMITS.recent) >= 0, true)
}
/** How much room the copies take, and how long they are kept. */
export const keptCopies = () => ({ bytes: usedRoom(), days: LIMITS.days })
/** Deletes all copies. Nothing that was done until now can be undone after this. */
export function forgetCopies() {
  if (sql.open.all().length) throw new Error('An agent is working now. Stop it, or wait until it is done.')
  together(() => ['files', 'steps', 'seen', 'folders', 'copies'].forEach(t => db.exec(`DELETE FROM ${t}`)))
  fs.rmSync(COPIES, { recursive: true, force: true })
  fs.mkdirSync(COPIES, { mode: 0o700 })
}
