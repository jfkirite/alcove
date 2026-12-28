// Takes back what agents change in files. Before a step that can change files, what is there is kept, and after it what
// became of that is noted. Undo asks before it replaces anything that changed since, and can be undone itself.
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Part } from './db.ts'
import { landing, locate } from './files.ts'
import type { Place } from './projects.ts'
import {
  alike,
  breathe,
  budget,
  busy,
  codeOf,
  copyPath,
  db,
  differs,
  glance,
  held,
  idOf,
  inTurn,
  json,
  LIMITS,
  look,
  lstat,
  nothing,
  openAt,
  rowsOf,
  shortened,
  sql,
  stampOf,
  STEP,
  tidy,
  tidySometimes,
  together,
  type Row,
  type State,
  type Why,
} from './undo-store.ts'

const C = fs.constants
type Note = 'cut' | 'mixed' | 'outside' | 'agent' | 'closed' | 'short'
export type Asked = {
  id: string
  chat: string
  message: string
  /** The folder of the chat, for showing short paths. */
  base: string
  /** Everything in this folder, or only these places. */
  folder?: string
  paths?: string[]
  notes?: Note[]
}
function addNote(id: string, note: Note) {
  const notes = JSON.parse(String(sql.note.get(id)?.notes ?? '[]')) as Note[]
  if (!notes.includes(note)) db.prepare('UPDATE steps SET notes=? WHERE id=?').run(JSON.stringify([...notes, note]), id)
}
const under = (p: string, dir: string) => p === dir || p.startsWith(dir + path.sep)
function insert(o: Asked, kind: 'step' | 'undo' | 'redo', covers: string[] = [], scope = '') {
  const folder = o.folder ?? '',
    at = folder || o.paths?.[0] // nothing at all when everything is as it was already
  if (shortened.has(o.message)) o.notes = [...(o.notes ?? []), 'short']
  for (const s of sql.open.all() as { id: string; folder: string }[])
    if (at && (under(at, s.folder) || (folder && under(s.folder, folder)))) {
      addNote(s.id, 'mixed')
      if (folder) o.notes = [...(o.notes ?? []), 'mixed']
    }
  db.prepare(
    'INSERT OR REPLACE INTO steps(id, kind, chat, message, base, folder, at, open, notes, covers, scope) VALUES(?,?,?,?,?,?,?,1,?,?,?)',
  ).run(
    ...[o.id, kind, o.chat, o.message, o.base, folder, Date.now()],
    ...[JSON.stringify([...new Set(o.notes)]), JSON.stringify(covers), scope],
  )
}
/** What is in a folder that can't be opened any more. */
const SHUT: State = { kind: 'left', mode: 0, time: 0, size: 0, stamp: '', why: 'closed' }
/** Keeps what is there before a step changes it. */
export async function before(o: Asked, signal?: AbortSignal) {
  if (o.folder) {
    const folder = o.folder
    await inTurn(folder, async () => {
      const { cut } = await look(folder, signal)
      insert({ ...o, notes: [...(o.notes ?? []), ...(cut ? ['cut' as const] : [])] }, 'step')
    })
  } else await beforeAt(o, 'step', new Map())
}
async function beforeAt(
  o: Asked,
  kind: 'step' | 'undo' | 'redo',
  known: Map<string, State>,
  covers?: string[],
  scope?: string,
) {
  const b = budget(kind === 'step' ? undefined : Infinity),
    rows: [string, State][] = []
  await busy(async () => {
    for (const p of o.paths!) rows.push([p, known.has(p) ? known.get(p)! : await glance(p, [], b)])
    together(() => {
      insert(o, kind, covers, scope)
      for (const [p, s] of rows) sql.merge.run(o.id, p, json(s), json(s))
    })
  })
}
/** Notes what a step changed. Without a change nothing is left of it. `meant`: what an undo left where it can't look. */
export async function after(id: string, meant = new Map<string, State>()): Promise<Change[]> {
  const step = db.prepare('SELECT * FROM steps WHERE id=?').get(id) as StepRow | undefined
  if (!step) return []
  try {
    if (step.folder)
      await inTurn(step.folder, async () => {
        const { cut } = await look(step.folder)
        if (cut) addNote(id, 'cut')
        db.prepare('UPDATE steps SET open=2 WHERE id=?').run(id) // it takes in no more, but is not done yet
      }).catch(e => {
        if (!nothing(e)) throw e // the whole folder is gone, so there is nothing to see
      })
    const b = budget()
    await busy(async () => {
      for (const r of rowsOf(id)) {
        const now = step.folder
          ? r.after
          : await glance(r.path, [r.before], b).catch(() => (meant.has(r.path) ? meant.get(r.path)! : SHUT))
        if (!(await differs(r.before, now))) db.prepare('DELETE FROM files WHERE step=? AND path=?').run(id, r.path)
        else if (!step.folder) sql.merge.run(id, r.path, json(r.before), json(now))
        await breathe()
      }
    })
  } finally {
    db.prepare('UPDATE steps SET open=0, ended=? WHERE id=?').run(Date.now(), id)
  }
  const rows = rowsOf(id)
  if (!rows.length && step.kind === 'step') db.prepare('DELETE FROM steps WHERE id=?').run(id)
  tidySometimes(rows.length)
  return rows.map(r => changeOf(r, step.base))
}
/** Notes what steps changed that were cut off when Alcove closed. */
export async function mend(done: (step: { id: string; chat: string; message: string }, changes: Change[]) => void) {
  for (const s of db.prepare('SELECT * FROM steps WHERE open>0 ORDER BY seq').all() as unknown as StepRow[]) {
    addNote(s.id, 'closed')
    await after(s.id).then(
      changes => done(s, changes),
      e => console.error('What a step changed could not be noted:', e),
    )
  }
  tidy()
}

/** What an agent does with files, kept so that it can be taken back. When that fails, the step goes on without it. */
export async function undoable<T>(
  run: { chatId: string; messageId: string; ctl: AbortController; status: (text: string) => void },
  place: Place,
  what: { id?: string; file?: string; spot?: string; notes?: Note[]; say?: (text?: string) => void },
  work: () => Promise<T>,
  done: (id: string, changes: Change[]) => void = () => {},
): Promise<T> {
  const id = what.id ?? run.messageId,
    base = fs.realpathSync(place.folder)
  const o: Asked = { id, chat: run.chatId, message: run.messageId, base, notes: what.notes }
  if (what.file === undefined) o.folder = base
  else
    try {
      o.paths = newOnTheWay(what.spot ?? landing(base, what.file))
    } catch {
      return work() // not a place for agents, which the tool itself will say
    }
  let slow = false
  const wait = setTimeout(() => {
    slow = true
    what.say?.('Keeping a copy of the files first, so you can undo this')
  }, 700)
  let kept = false
  try {
    await before(o, run.ctl.signal)
    kept = true
  } catch (e) {
    run.ctl.signal.throwIfAborted()
    console.error('Undo is not possible for a step:', e)
    run.status("Undo won't work for the next step, because no copy could be kept")
  } finally {
    clearTimeout(wait)
    if (slow) what.say?.()
  }
  try {
    run.ctl.signal.throwIfAborted() // Stop can have come while the copies were made
    return await work()
  } finally {
    if (kept)
      await after(id).then(
        changes => done(id, changes),
        e => console.error('What a step changed could not be noted:', e),
      )
  }
}
/** A place, and the folders above it that are not there yet. */
function newOnTheWay(p: string): string[] {
  const list = [p]
  for (let d = path.dirname(p); !lstat(d) && d !== '/'; d = path.dirname(d)) list.unshift(d)
  return list
}

// For showing ----------------------------------------------------------------
type StepRow = {
  seq: number
  id: string
  kind: 'step' | 'undo' | 'redo'
  chat: string
  message: string
  base: string
  folder: string
  at: number
  ended: number | null
  open: number
  notes: string
  undone: string
  covers: string
  scope: string
}
/** `stuck` says why this can't be brought back. */
export type Change = { path: string; what: 'new' | 'changed' | 'deleted'; stuck?: string }
export type Undoable = {
  /** The step, or the whole reply. */
  id: string
  message: string
  /** The first of them, and how many there are. */
  files: Change[]
  total: number
  notes: string[]
  /** Said at once, not only in the list. */
  warn?: string
  state: 'working' | 'ready' | 'undone'
  /** What brings the changes back, when they were taken back right here. */
  redo?: string
}
const WHYS: Record<Why, string> = {
  size: 'too large to keep a copy',
  room: 'no copy was kept, because there was too much to copy',
  made: 'not covered, because a program made it and can make it again',
  git: 'not covered, because git keeps its own history there',
  drive: 'not covered, because it is on another drive',
  closed: 'not covered, because it could not be read',
  name: 'not covered, because its name has signs that can not be read',
  many: 'not covered, because this folder holds too many files',
  moved: 'it was somewhere else before, where Undo does not reach',
}
const NOTES: Record<Note | 'while', string> = {
  cut: `This folder holds more than ${LIMITS.entries.toLocaleString('en')} files. Undo covers only some of them.`,
  mixed: 'Another chat worked in this folder at the same time, so its changes can be in this list too.',
  outside: 'This step could also reach other places on your computer. Undo only covers the folder of this chat.',
  agent:
    'This agent works with its own program. Undo covers what changed in the folder of this chat while it worked, also what you changed there yourself. It covers no other places.',
  closed: 'Alcove closed before this was finished, so what changed since then can be in this list too.',
  short: "The first steps of this reply can't be undone any more, because there was no room to keep their copies.",
  while: 'If you changed files in the folder of this chat while a command ran, they are in this list too.',
}
/** Why the way back is closed for this one. */
const stuckAt = (r: Row): string | undefined => {
  const s = [r.before, r.after?.kind === 'left' ? r.after : null].find(s => s?.kind === 'large' || s?.kind === 'left')
  return s ? WHYS[s.why!] : undefined
}
const short = (p: string, base: string) => (p !== base && under(p, base) ? path.relative(base, p) : p)
/** The same file with the same content, by what can be seen without a copy of it. */
const bodyOf = (s: State) => (s ? `${idOf(s)} ${s.size} ${s.time}` : '')
/** `here`: files that are somewhere now. One that was only moved can come back without a copy. */
function changeOf(r: Row, base: string, here = new Set<string>()): Change {
  const folder = (r.before ?? r.after)?.kind === 'folder' ? '/' : ''
  const back = r.before?.kind === 'large' && here.has(bodyOf(r.before)) && !/large|left/.test(r.after?.kind ?? '')
  const stuck = back ? undefined : stuckAt(r)
  const isNew = !r.before || r.before.why === 'moved'
  return {
    path: short(r.path, base) + folder,
    what: isNew ? 'new' : !r.after ? 'deleted' : 'changed',
    ...(stuck && { stuck }),
  }
}
const SHOWN = 60
const counted = new Map<string, { files: Change[]; total: number }>()
function countOf(steps: StepRow[]) {
  const key = steps.map(s => s.id).join(),
    known = counted.get(key)
  if (known) return known
  const all = new Map<string, Row>()
  for (const s of steps)
    for (const r of rowsOf(s.id))
      all.set(r.path, { ...r, before: all.has(r.path) ? all.get(r.path)!.before : r.before })
  // Something made and deleted again by the same reply is nothing in the end.
  const rows = [...all.values()].filter(r => r.before || r.after)
  const here = new Set(rows.map(r => bodyOf(r.after)))
  const count = { files: rows.slice(0, SHOWN).map(r => changeOf(r, steps[0].base, here)), total: rows.length }
  if (counted.size > 1000) counted.clear()
  if (!steps.some(s => s.open)) counted.set(key, count) // it stays as it is from now on
  return count
}
const summary = (id: string, steps: StepRow[]): Undoable => {
  const notes = new Set(
    steps.flatMap(s => {
      const own = JSON.parse(s.notes) as (Note | 'while')[]
      return s.folder && !own.includes('agent') ? [...own, 'while' as const] : own
    }),
  )
  const short = notes.delete('short') && id === steps[0].message
  const undone = steps.every(s => s.undone),
    ops = undone ? steps.map(s => s.undone) : []
  // Redo is where Undo was pressed. When part of a reply is back already, its other steps each have it.
  let redo = ops.find(o => db.prepare('SELECT id FROM steps WHERE id=? AND scope=?').get(o, id))
  if (!redo && undone && id !== steps[0].message && stepsOf('message', steps[0].message).some(s => !s.undone))
    redo = ops[0]
  return {
    id,
    message: steps[0].message,
    ...countOf(steps),
    notes: [...notes].map(n => NOTES[n]),
    ...(short && { warn: NOTES.short }),
    state: steps.some(s => s.open) ? 'working' : undone ? 'undone' : 'ready',
    ...(redo && { redo }),
  }
}
const stepsOf = (where: 'id' | 'chat' | 'message', value: string) =>
  db.prepare(`SELECT * FROM steps WHERE ${where}=? AND kind='step' ORDER BY seq`).all(value) as StepRow[]
/** What can be undone in a chat: single steps by their id, and whole replies by the id of the message. */
export function undoIn(chat: string): { steps: Record<string, Undoable>; replies: Record<string, Undoable> } {
  const list = stepsOf('chat', chat),
    replies = Map.groupBy(list, s => s.message)
  return {
    steps: Object.fromEntries(list.map(s => [s.id, summary(s.id, [s])])),
    replies: Object.fromEntries([...replies].map(([m, steps]) => [m, summary(m, steps)])),
  }
}
/** One step, or a whole reply, for the list of everything the AI did. */
export function undoOf(id: string): Undoable | undefined {
  const steps = stepsOf('id', id)
  return steps.length ? summary(id, steps) : undefined
}
/** Tells the model which of its changes the user took back, so it does not count on them. */
export function withUndone<T extends { id?: string; parts: Part[] }>(chat: string, history: T[]): T[] {
  const gone = new Map(stepsOf('chat', chat).flatMap(s => (s.undone ? [[s.id, s] as const] : [])))
  if (!gone.size) return history
  const told = (steps: StepRow[]) => {
    const { files, total } = countOf(steps),
      names = files.slice(0, 8).map(f => f.path)
    if (total > 8) names.push(`and ${total - 8} more`)
    return `[The user took these changes back on purpose, so this is as it was before: ${names.join(', ')}. Do not make them again unless the user asks for it now.]`
  }
  return history.map(m => {
    // In front, because the end of a long result is the first to go when room gets short.
    const parts = m.parts.map(p =>
      p.type === 'tool' && gone.has(p.id) ? { ...p, result: `${told([gone.get(p.id)!])}\n${p.result ?? ''}` } : p,
    )
    // In words too: other agents get only those, and the steps of a helper are never sent.
    // Not in the reply that goes on now, which would end with them, as if the model had said so.
    const all = m.id ? [...gone.values()].filter(s => s.message === m.id) : []
    return { ...m, parts: all.length ? [...parts, { type: 'text' as const, text: told(all) }] : parts }
  })
}

// Taking back -----------------------------------------------------------------
/** Where a file without a copy was moved from, so that it can go back there, and what is there now. */
type Home = { path: string; mode: number; now: State }
type Goal = { path: string; now: State; target: State; home?: Home }
export type Outcome = {
  /** Nothing was done yet. The user decides about these first. `final`: what is there now would be gone for good. */
  asks?: { path: string; why: string; final: boolean }[]
  done?: number
  /** What could not be brought back, and why. */
  left: { path: string; why: string }[]
}
/** Takes back a step or a whole reply, or brings its changes back. `how`: what to do with files that changed since. */
export async function undo(
  b: { step?: string; reply?: string; redo?: string },
  how: 'ask' | 'skip' | 'all' = 'ask',
): Promise<Outcome> {
  const op = b.redo ? (db.prepare("SELECT * FROM steps WHERE id=? AND kind='undo'").get(b.redo) as StepRow) : undefined
  const covers = op
    ? (JSON.parse(op.covers) as string[]).filter(id => stepsOf('id', id)[0]?.undone === op.id)
    : stepsOf(b.reply ? 'message' : 'id', b.reply ?? b.step ?? '').flatMap(s => (s.undone ? [] : [s.id]))
  if (!covers.length) throw new Error('This can not be undone any more, or was undone already.')
  const steps = covers.flatMap(id => stepsOf('id', id))
  if (steps.some(s => s.open)) throw new Error('This step is not done yet. Stop it, or wait a moment.')
  // One after the other, and no agent looks at the folder in between.
  return inTurn(steps[0].base, () => busy(() => takeBack(steps, op, b.reply ?? b.step ?? op!.scope, how)))
}
async function takeBack(
  steps: StepRow[],
  op: StepRow | undefined,
  scope: string,
  how: 'ask' | 'skip' | 'all',
): Promise<Outcome> {
  const covers = steps.map(s => s.id),
    base = steps[0].base
  if (covers.some(id => stepsOf('id', id)[0]?.undone !== (op?.id ?? ''))) throw new Error('This was done already.')
  if (!lstat(base))
    throw new Error(`The folder ${base} is not there now. If it is on a drive, connect the drive first.`)
  const { goals, asks, left } = await plan(steps, op, how)
  if (how === 'ask' && asks.length) return { asks, left }
  if (!goals.length && left.length) return { done: 0, left }
  for (const s of sql.open.all() as { id: string; folder: string }[])
    if (goals.some(g => under(g.path, s.folder)))
      throw new Error('An agent is working in this folder now. Stop it, or wait until it is done.')

  // Folders that are gone by now are needed again for what belongs in them.
  const places = new Set(goals.map(g => g.path))
  for (const g of [...goals])
    for (const to of [g.target && g.path, g.home?.path])
      for (const p of to ? newOnTheWay(to).slice(0, -1) : []) {
        if (places.has(p)) continue
        places.add(p)
        goals.push(newFolder(p))
      }
  const id = randomUUID(),
    all = goals.map(g => ({ ...g })), // as they are now, because they change while they are worked on
    was = new Map([...goals, ...goals.flatMap(g => g.home ?? [])].map(g => [g.path, g.now])),
    o: Asked = { id, chat: steps[0].chat, message: steps[0].message, base, paths: [...was.keys()] }
  await beforeAt(o, op ? 'redo' : 'undo', was, covers, scope)
  const failed = await bring(goals)
  // The same when something did not come back after all, and the only other place is empty by now.
  const missing = all.flatMap(g => (failed.has(g.path) ? [{ name: short(g.path, base), target: g.target }] : []))
  const saved = await onlyHere(
    missing,
    all.filter(g => !failed.has(g.path)),
  )
  for (const [{ path: p, now }, why] of saved) {
    await bring([...newOnTheWay(p).slice(0, -1).map(newFolder), { path: p, now: null, target: now }])
    failed.set(p, why)
  }
  for (const [p, why] of failed) left.push({ path: short(p, base), why })
  const done = goals.length - failed.size
  // First, so that Redo is there whatever happens next.
  const mark = db.prepare('UPDATE steps SET undone=? WHERE id=?')
  if (done || !goals.length) together(() => covers.forEach(c => mark.run(op ? '' : id, c)))
  const meant = new Map(was)
  for (const g of goals)
    if (!failed.has(g.path)) {
      if (g.home) meant.set(g.home.path, was.get(g.path)!)
      meant.set(g.path, g.target)
    }
  await after(id, meant)
  return { done, left }
}

/** What to bring back, what to ask about, and what has to stay as it is. */
async function plan(steps: StepRow[], op: StepRow | undefined, how: 'ask' | 'skip' | 'all') {
  const covers = steps.map(s => s.id),
    base = steps[0].base
  // Everything that happened to these steps: what they did, and what was undone and brought back since.
  const story = (db.prepare('SELECT * FROM steps ORDER BY seq').all() as StepRow[]).filter(
    s =>
      covers.includes(s.id) || (s.kind !== 'step' && (JSON.parse(s.covers) as string[]).some(c => covers.includes(c))),
  )
  for (const s of story) held.add(s.id)
  const past = new Map<string, Row[]>(),
    first = op ? [op.id] : covers,
    copies = new Map<string, State>(),
    aliens = new Set<string>()
  for (const s of story)
    for (const r of rowsOf(s.id)) {
      if (past.has(r.path)) past.get(r.path)!.push(r)
      else if (first.includes(s.id)) past.set(r.path, [r])
      for (const x of [r.before, r.after]) if (x?.copy) copies.set(bodyOf(x), x)
      if (r.after?.alien) aliens.add(idOf(r.after))
    }
  // What could not be copied in time was often copied a moment later, perhaps at another place.
  for (const [r] of past.values()) {
    const copy = r.before?.kind === 'large' && copies.get(bodyOf(r.before))?.copy
    if (copy) r.before = { ...r.before!, kind: 'file', copy }
  }

  const room = budget(Infinity),
    goals: Goal[] = [],
    asks: NonNullable<Outcome['asks']> = [],
    left: Outcome['left'] = [],
    stuck = new Map<string, string>(),
    gone = new Map<string, { path: string; mode: number; body: string }>(),
    others = op ? new Set<string>() : meanwhile(steps),
    stays: { name: string; target: State }[] = []
  for (const [p, rows] of past) {
    const s = rows[0].before,
      why = stuckAt({ path: p, before: s, after: op ? null : rows.at(-1)!.after })
    if (why) stuck.set(p, why)
    if (why && s?.copy) stays.push({ name: short(p, base), target: s })
    // There is no copy of it, or it was not there before, so whatever may be this file now is never deleted.
    const lost = s?.kind === 'left' ? rows[0].after : s
    if (lost && (s!.kind === 'left' ? !/folder|left/.test(lost.kind) : s!.kind === 'large'))
      for (const k of [idOf(lost), lost.size]) gone.set(String(k), { path: p, mode: lost.mode, body: bodyOf(lost) })
  }
  for (const [p, rows] of past) {
    if (stuck.has(p)) continue
    const target = rows[0].before,
      expected = rows.at(-1)!.after,
      name = short(p, base)
    // In a folder that is closed now it can only be what it was. Before it is replaced, that is checked again.
    const now = await glance(p, [expected, target], room).catch(() => expected)
    if (!(await differs(now, target))) continue
    const old = now && (gone.get(idOf(now)) ?? (now.kind === 'large' ? gone.get(String(now.size)) : undefined)),
      there = (old && (await glance(old.path, [], room).catch(() => null))) ?? null
    let home: Home | undefined
    if (old && !(there && idOf(there) === idOf(now))) {
      // What took its place in these steps has a copy.
      const free = !there || (/file|link/.test(there.kind) && (await alike(there, past.get(old.path)!.at(-1)!.after)))
      if (!free || (old.body !== bodyOf(now) && !(target && now.copy))) {
        stays.push({ name, target })
        left.push({ path: name, why: `it can be the only copy of ${short(old.path, base)}, so it stays here` })
        continue
      }
      if (old.body === bodyOf(now)) {
        home = { path: old.path, mode: old.mode, now: there }
        gone.delete(idOf(now)) // another name of the same file is only a name from now on
      }
    }
    const alien = !!now && !old && now.kind !== 'folder' && aliens.has(idOf(now))
    if (alien && (!target || now.kind === 'large')) {
      stays.push({ name, target })
      left.push({ path: name, why: `${WHYS.moved}, so it stays here` })
      continue
    }
    let since = !(await alike(now, expected))
    for (let i = 1; i < rows.length && !since; i++) since = !(await alike(rows[i - 1].after, rows[i].before))
    const forGood = !home && (now?.kind === 'large' || now?.kind === 'left')
    if (since || forGood || alien || others.has(p)) {
      if (how === 'skip') {
        stays.push({ name, target })
        left.push({ path: name, why: 'left as it is now' })
      } else
        asks.push({
          path: name,
          why: forGood
            ? `${WHYS[now!.why!]}, so Redo can't bring back what is there now`
            : since
              ? 'changed later, by you, by another chat or by a later step'
              : alien
                ? WHYS.moved
                : 'another chat worked on it at the same time',
          final: forGood,
        })
      if (how === 'skip') continue
    }
    goals.push({ path: p, now, target, home })
  }
  // A new file can be the old version of one that stays as it is, such as a copy that was made before a change.
  for (const [g, why] of await onlyHere(stays, goals)) {
    goals.splice(goals.indexOf(g), 1)
    left.push({ path: short(g.path, base), why })
  }
  const back = new Set(goals.map(g => g.home?.path))
  for (const [p, why] of stuck)
    if (!back.has(p) || past.get(p)![0].before!.kind === 'left') left.push({ path: short(p, base), why })
  return { goals, asks, left }
}
const newFolder = (p: string): Goal => ({
  path: p,
  now: null,
  target: { kind: 'folder', mode: 0o755, time: 0, size: 0, stamp: '' },
})
/** New files that hold what was in one that does not come back, such as a copy that was made before a change. */
async function onlyHere(missing: { name: string; target: State }[], goals: Goal[]): Promise<Map<Goal, string>> {
  const found = new Map<Goal, string>()
  if (!missing.some(m => m.target?.copy)) return found
  const bySize = Map.groupBy(
    goals.filter(g => !g.target && g.now?.copy),
    g => g.now!.size,
  )
  for (const { name, target } of missing)
    for (const g of (target?.copy && target.size && bySize.get(target.size)) || [])
      if (!found.has(g) && (await alike(g.now, target)))
        found.set(g, `it holds what was in ${name} before, so it stays here`)
  return found
}
/** What other steps changed while these ran. It is in the lists of both, and nobody can tell whose it is. */
function meanwhile(steps: StepRow[]): Set<string> {
  const others = (db.prepare("SELECT * FROM steps WHERE kind='step'").all() as StepRow[]).filter(
    o => !steps.some(s => s.id === o.id) && steps.some(s => o.at < s.ended! && s.at < (o.ended ?? Infinity)),
  )
  return new Set(others.flatMap(o => rowsOf(o.id).map(r => r.path)))
}

/** Puts everything into its state from before, and says what did not work. Nothing outside these places changes. */
async function bring(goals: Goal[]): Promise<Map<string, string>> {
  const failed = new Map<string, string>()
  const depth = (p: string) => p.split(path.sep).length
  const each = async (list: Goal[], work: (g: Goal) => unknown) => {
    for (const g of list) {
      if (failed.has(g.path)) continue
      try {
        for (const dir of [g.path, g.home?.path ?? g.path].map(p => path.dirname(p)))
          if (locate('/', dir).path !== dir) throw new Error('a folder on the way is a link now')
        await work(g)
      } catch (e) {
        failed.set(g.path, problem(e as NodeJS.ErrnoException))
      }
      await breathe()
    }
  }
  const down = goals.toSorted((a, b) => depth(a.path) - depth(b.path)),
    up = down.toReversed()
  const folders = (list: Goal[]) => list.filter(g => g.target?.kind === 'folder')
  const dirs = folders(down)
  // A folder that was closed to its owner has to open first.
  await each(
    dirs.filter(g => g.now?.kind === 'folder' && (g.now.mode & 0o700) !== 0o700),
    g => setMode(g.path, g.target!.mode | 0o700, STEP),
  )
  const make = (g: Goal) => {
    inParent(g.path, at => fs.mkdirSync(at, 0o700))
    g.now = g.target
  }
  // What was only moved goes back before the folder it is in can go.
  await each(
    goals.filter(g => g.home),
    g => {
      for (const f of dirs) if (!f.now && under(g.home!.path, f.path)) make(f)
      goHome(g)
    },
  )
  await each(
    up.filter(({ now, target: t }) => now && now.kind !== t?.kind && !(now.kind === 'large' && t?.kind === 'file')),
    remove,
  )
  await each(
    down.filter(g => g.target),
    async g => {
      if (g.target!.kind !== 'folder') await put(g)
      else if (g.now?.kind !== 'folder') make(g)
    },
  )
  await each(folders(up), g => setMode(g.path, g.target!.mode, STEP))
  return failed
}
const PROBLEMS: Record<string, string> = {
  EACCES: 'you have no right to change it',
  EPERM: 'you have no right to change it',
  EROFS: 'its drive can only be read',
  ENOSPC: 'the drive is full',
  ENOTEMPTY: 'other files are in it now',
  ENOENT: 'its place is gone',
  ENOTDIR: 'its place is gone',
  EMOVED: 'its folder was moved or replaced',
  EEXIST: 'something else is there now',
}
const problem = (e: NodeJS.ErrnoException) =>
  PROBLEMS[e.code ?? ''] ?? (e.code ? `it did not work (${e.code})` : e.message)
/** Works on a name in its folder, held open, so that nobody can swap the folder for another one meanwhile. */
function inParent<T>(p: string, work: (at: string, dir: string) => T): T {
  const fd = openAt(path.dirname(p), STEP)
  const over = () => fs.closeSync(fd)
  let r: T
  try {
    r = work(`/proc/self/fd/${fd}/${path.basename(p)}`, `/proc/self/fd/${fd}`)
  } catch (e) {
    over()
    throw e
  }
  if (r instanceof Promise) return r.finally(over) as T
  over()
  return r
}
/** Another program may have been here since the last look. Only the last time does not count, because it also changes
 * when another name of the same file goes. */
function stillThere(at: string, now: State) {
  const s = lstat(at),
    same = (stamp: string) => stamp.split(':', 4).join()
  if ((s ? same(stampOf(s)) : '') !== (now ? same(now.stamp) : '')) throw new Error('it changed just now')
}
const remove = (g: Goal) =>
  inParent(g.path, at => {
    if (g.now!.kind === 'folder') return fs.rmdirSync(at)
    if (g.now!.kind === 'left') throw new Error('it holds things that are not covered')
    stillThere(at, g.now)
    fs.unlinkSync(at)
  })
function goHome(g: Goal) {
  const { path: home, mode, now } = g.home!
  inParent(g.path, from =>
    inParent(home, to => {
      stillThere(from, g.now)
      stillThere(to, now)
      fs.renameSync(from, to)
    }),
  )
  if (g.now!.mode !== mode) setMode(home, mode, 0o10000000)
  g.now = null
}
/** Sets the rights of exactly this file or folder, also when it can't be opened for reading. */
function setMode(p: string, mode: number, flags: number, time?: number): boolean {
  const fd = openAt(p, flags)
  try {
    const folder = !!(flags & C.O_DIRECTORY)
    if (!folder && fs.fstatSync(fd).nlink > 1) return false // it has other names, perhaps in other places
    fs.chmodSync(`/proc/self/fd/${fd}`, mode & (folder ? 0o3777 : 0o777))
    if (time !== undefined) fs.utimesSync(`/proc/self/fd/${fd}`, new Date(), time / 1000)
    return true
  } finally {
    fs.closeSync(fd)
  }
}
/** Writes a new file beside the old one and swaps them. The old one itself can have a second name somewhere else. */
const put = ({ path: p, now, target }: Goal) =>
  inParent(p, async (at, dir) => {
    const t = target!,
      same = now?.kind === 'file' && t.kind === 'file' && now.size === t.size && (await alike(now, t))
    if (same && setMode(p, t.mode, 0o10000000, t.time)) return
    const fresh = `${dir}/.${randomUUID()}.undo`
    try {
      if (t.kind === 'link') fs.symlinkSync(t.to!, fresh)
      else {
        const fd = fs.openSync(fresh, C.O_WRONLY | C.O_CREAT | C.O_EXCL | C.O_NOFOLLOW, 0o600)
        try {
          await fs.promises.copyFile(copyPath(t.copy!), `/proc/self/fd/${fd}`, C.COPYFILE_FICLONE)
          fs.fchmodSync(fd, t.mode & 0o777)
          fs.futimesSync(fd, new Date(), t.time / 1000)
        } finally {
          fs.closeSync(fd)
        }
      }
      stillThere(at, now?.kind === t.kind || (now?.kind === 'large' && t.kind === 'file') ? now : null)
      fs.renameSync(fresh, at)
    } catch (e) {
      fs.rmSync(fresh, { force: true })
      if (codeOf(e) === 'ENOENT' && !fs.existsSync(copyPath(t.copy ?? ''))) throw new Error('its copy is gone')
      throw e
    }
  })
