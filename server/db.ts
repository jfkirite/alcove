// Chats, messages, projects and flows, kept in one SQLite file.
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { DATA } from './config.ts'

export type Mode = 'chat' | 'code' | 'image' | 'video' | 'agent'
export type Part =
  /** `from` marks reasoning that the cloud model named here wants back. */
  | { type: 'text' | 'thinking'; text: string; ms?: number; depth?: number; from?: string }
  | { type: 'status'; text: string }
  | { type: 'step'; title: string }
  /** A command is one the user can run in a terminal to put it right. */
  | { type: 'error'; text: string; command?: string }
  | { type: 'image'; file: string }
  | {
      type: 'stats'
      model: string
      tokens: number
      perSecond: number
      promptTokens: number
      ms: number
      depth?: number
      /** Something from outside was read before this answer. */
      outside?: boolean
    }
  | {
      type: 'tool'
      id: string
      name: string
      args: Record<string, unknown>
      state: 'waiting' | 'running' | 'done' | 'failed' | 'declined'
      result?: string
      media?: string[]
      ms?: number
      progress?: string
      /** How much of it is done, from 0 to 1, and about how many seconds are left. */
      share?: number
      left?: number
      /** This computer never did this before, so the time is a guess. */
      rough?: boolean
      depth?: number
      needs?: 'approval' | 'handover'
      /** Every such step is asked about on its own, so a yes can't cover the rest of the reply. */
      once?: boolean
      about?: { label: string; value: string }[]
      preview?: string[]
      /** The kind of step, where another agent says it. */
      does?: string
      /** What the cloud model that asked for this step must get back with it. Never sent to another one. */
      cloud?: { from: string; id: string; extra?: unknown; echo?: Record<string, unknown> }
    }
export type Message = { id: string; chatId: string; role: 'user' | 'assistant'; parts: Part[]; created: number }
export type Chat = { id: string; title: string; mode: Mode; created: number; updated: number; projectId: string }
export type Project = { id: string; name: string; folder: string; created: number }
/** How an answer was asked for, so that it can be asked for again in the same way. */
export type How = { mode: Mode; model: string; harness: string; size?: object; flow?: string }
type FlowStep = { title: string; instructions: string; mode: 'chat' | 'code' | 'agent' }
export type Flow = { id: string; name: string; steps: FlowStep[] }

export const db = new DatabaseSync(path.join(DATA, 'alcove.db'), { timeout: 5000 })
db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS chats(id TEXT PRIMARY KEY, title TEXT, mode TEXT, created INTEGER, updated INTEGER);
CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY, chatId TEXT REFERENCES chats(id) ON DELETE CASCADE, role TEXT, parts TEXT, created INTEGER, seq INTEGER);
CREATE INDEX IF NOT EXISTS m_chat ON messages(chatId, seq);
CREATE TABLE IF NOT EXISTS flows(id TEXT PRIMARY KEY, name TEXT, steps TEXT, created INTEGER);
CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY, name TEXT, folder TEXT UNIQUE, created INTEGER);`)
// Version 0.4.0 adds messages without naming the columns, so that table can't get new ones: going back would break it.
// It never looks at these two, and what they hold goes with the chat there too.
// kept: messages that are not shown, because another version is. A version is everything that came after the message it
// follows, and is named after its first message. how: see the type.
db.exec(`CREATE TABLE IF NOT EXISTS kept(id TEXT PRIMARY KEY, chatId TEXT REFERENCES chats(id) ON DELETE CASCADE, role TEXT, parts TEXT, created INTEGER, seq INTEGER, version TEXT, follows TEXT);
CREATE INDEX IF NOT EXISTS k_chat ON kept(chatId, version);
CREATE TABLE IF NOT EXISTS how(id TEXT PRIMARY KEY, chatId TEXT REFERENCES chats(id) ON DELETE CASCADE, how TEXT);
CREATE INDEX IF NOT EXISTS h_chat ON how(chatId);`)
if (!(db.prepare('PRAGMA table_info(chats)').all() as { name: string }[]).some(c => c.name === 'projectId'))
  db.exec("ALTER TABLE chats ADD COLUMN projectId TEXT NOT NULL DEFAULT ''")

/** Chats and messages that the search has not read yet since they were changed. */
export const changed = new Set<string>()
/** All of it is stored, or nothing. A plain BEGIN leaves the search index alone, so a damaged one can't stop a chat. */
function whole<T>(work: () => T): T {
  db.exec('BEGIN')
  try {
    const r = work()
    db.exec('COMMIT')
    return r
  } catch (e) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw e
  }
}

type Row = Record<string, string | number>
const msg = (r: Row) =>
  ({
    id: r.id,
    chatId: r.chatId,
    role: r.role,
    created: r.created,
    parts: JSON.parse(String(r.parts)),
  }) as unknown as Message

export const listChats = () =>
  db.prepare('SELECT * FROM chats ORDER BY updated DESC LIMIT 500').all() as unknown as Chat[]
export const getChat = (id: string) =>
  db.prepare('SELECT * FROM chats WHERE id=?').get(id) as unknown as Chat | undefined
export function createChat(mode: Mode, title: string, projectId = ''): Chat {
  const c: Chat = { id: randomUUID(), title, mode, created: Date.now(), updated: Date.now(), projectId }
  db.prepare('INSERT INTO chats(id,title,mode,created,updated,projectId) VALUES(?,?,?,?,?,?)').run(
    c.id,
    c.title,
    c.mode,
    c.created,
    c.updated,
    projectId,
  )
  changed.add(c.id)
  return c
}
/** The place in the list stays, because nothing new was said. */
export const renameChat = (id: string, title: string) => {
  db.prepare('UPDATE chats SET title=? WHERE id=?').run(title, id)
  changed.add(id)
}
export const touchChat = (id: string, mode: Mode) => {
  db.prepare('UPDATE chats SET updated=?, mode=? WHERE id=?').run(Date.now(), mode, id)
}
export const deleteChat = (id: string) => {
  db.prepare('DELETE FROM chats WHERE id=?').run(id)
  changed.add(id)
}
export const getMessages = (chatId: string) =>
  (db.prepare('SELECT * FROM messages WHERE chatId=? ORDER BY seq').all(chatId) as Row[]).map(msg)
/** The messages of a chat that are not shown, because another version is. */
export const getKept = (chatId: string) =>
  (db.prepare('SELECT * FROM kept WHERE chatId=?').all(chatId) as Row[]).map(msg)
export function addMessage(chatId: string, role: Message['role'], parts: Part[]): Message {
  const m: Message = { id: randomUUID(), chatId, role, parts, created: Date.now() }
  db.prepare('INSERT INTO messages SELECT ?,?,?,?,?, COALESCE(MAX(seq),0)+1 FROM messages WHERE chatId=?').run(
    m.id,
    chatId,
    role,
    JSON.stringify(parts),
    m.created,
    chatId,
  )
  changed.add(m.id)
  return m
}
export const saveParts = (id: string, parts: Part[]) => {
  db.prepare('UPDATE messages SET parts=? WHERE id=?').run(JSON.stringify(parts), id)
  changed.add(id)
}

// Versions: a changed message or another answer takes the place of the old one, which is kept with all that followed ----
/** Moves everything after this message out of sight. Empty stands for the start of the chat. */
function setAside(chatId: string, follows: string) {
  const at = db.prepare('SELECT seq FROM messages WHERE id=? AND chatId=?').get(follows, chatId) as Row | undefined
  if (follows && !at) throw new Error('That message is not in this chat any more. Open the chat again.')
  const from = at?.seq ?? 0
  const first = db
    .prepare('SELECT id FROM messages WHERE chatId=? AND seq>? ORDER BY seq LIMIT 1')
    .get(chatId, from) as Row | undefined
  if (!first) return
  db.prepare('INSERT INTO kept SELECT id,chatId,role,parts,created,seq,?,? FROM messages WHERE chatId=? AND seq>?').run(
    first.id,
    follows,
    chatId,
    from,
  )
  db.prepare('DELETE FROM messages WHERE chatId=? AND seq>?').run(chatId, from)
}
/** Shows the version that this message is in, and keeps the one shown until now. */
function bring(chatId: string, id: string) {
  const to = db.prepare('SELECT version, follows FROM kept WHERE id=? AND chatId=?').get(id, chatId) as Row | undefined
  if (!to) return
  bring(chatId, String(to.follows)) // the message it follows can be in a version that is not shown either
  setAside(chatId, String(to.follows))
  db.prepare('INSERT INTO messages SELECT id,chatId,role,parts,created,seq FROM kept WHERE chatId=? AND version=?').run(
    chatId,
    to.version,
  )
  db.prepare('DELETE FROM kept WHERE chatId=? AND version=?').run(chatId, to.version)
}
export const showVersion = (chatId: string, id: string) => whole(() => bring(chatId, id))
/** For each message shown that has other versions: the first message of every version in its place, oldest first. */
export function versionsOf(chatId: string, shown: Message[]): Record<string, string[]> {
  const others = db
    .prepare('SELECT id, created, follows FROM kept WHERE chatId=? AND id=version')
    .all(chatId) as unknown as { id: string; created: number; follows: string }[]
  return Object.fromEntries(
    shown.flatMap((m, i) => {
      const here = others.filter(o => o.follows === (shown[i - 1]?.id ?? ''))
      const all = [...here, m].sort((a, b) => a.created - b.created || (a.id < b.id ? -1 : 1))
      return here.length ? [[m.id, all.map(o => o.id)]] : []
    }),
  )
}
/**
 * Stores what a new answer needs, and gives the id of that answer. Without `parts` it answers the last message once
 * more. With `follows`, it takes the place of everything after that message.
 */
export const startAnswer = (chatId: string, how: How, parts?: Part[], follows?: string) =>
  whole(() => {
    if (follows !== undefined) setAside(chatId, follows)
    if (parts) addMessage(chatId, 'user', parts)
    touchChat(chatId, how.mode)
    const { id } = addMessage(chatId, 'assistant', [])
    db.prepare('INSERT INTO how VALUES(?,?,?)').run(id, chatId, JSON.stringify(how))
    return id
  })
/** How each answer of a chat was asked for. Those from before version 0.5.0 are missing. */
export const howOf = (chatId: string): Record<string, How> =>
  Object.fromEntries(
    (db.prepare('SELECT id, how FROM how WHERE chatId=?').all(chatId) as Row[]).map(r => [
      r.id,
      JSON.parse(String(r.how)),
    ]),
  )
export const listProjects = () => db.prepare('SELECT * FROM projects ORDER BY name').all() as unknown as Project[]
export const getProject = (id: string) =>
  db.prepare('SELECT * FROM projects WHERE id=?').get(id) as unknown as Project | undefined
export function addProject(name: string, folder: string): Project {
  const old = db.prepare('SELECT * FROM projects WHERE folder=?').get(folder) as unknown as Project | undefined
  if (old) return old
  const p = { id: randomUUID(), name, folder, created: Date.now() }
  db.prepare('INSERT INTO projects VALUES(?,?,?,?)').run(p.id, p.name, p.folder, p.created)
  return p
}
/** Forgets the project and its chats. The folder and its files are never touched. */
export const removeProject = (id: string) => {
  for (const c of db.prepare('SELECT id FROM chats WHERE projectId=?').all(id) as Row[]) changed.add(String(c.id))
  db.prepare('DELETE FROM chats WHERE projectId=?').run(id)
  db.prepare('DELETE FROM projects WHERE id=?').run(id)
}
export const listFlows = () =>
  (db.prepare('SELECT * FROM flows ORDER BY created').all() as Row[]).map(
    r => ({ id: r.id, name: r.name, steps: JSON.parse(String(r.steps)) }) as Flow,
  )
export function saveFlow(f: { id?: string; name: string; steps: FlowStep[] }): Flow {
  const id = f.id || randomUUID()
  db.prepare(
    'INSERT INTO flows VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, steps=excluded.steps',
  ).run(id, f.name, JSON.stringify(f.steps), Date.now())
  return { id, name: f.name, steps: f.steps }
}
export const deleteFlow = (id: string) => {
  db.prepare('DELETE FROM flows WHERE id=?').run(id)
}
/** What a step only says while it runs. */
export const OVER = { progress: undefined, share: undefined, left: undefined, rough: undefined }
/** Work that was running when the app closed can't resume, so mark it plainly. */
export function closeInterrupted() {
  for (const r of db
    .prepare(
      `SELECT * FROM messages WHERE role='assistant' AND (parts LIKE '%"state":"running"%' OR parts LIKE '%"state":"waiting"%')`,
    )
    .all() as Row[]) {
    const m = msg(r)
    saveParts(
      m.id,
      m.parts.map(p =>
        p.type === 'tool' && (p.state === 'running' || p.state === 'waiting')
          ? {
              ...p,
              state: 'failed',
              needs: undefined,
              ...OVER,
              // The password window may still have been open. What is stored can be too old to tell.
              result: `Alcove closed before this finished.${p.name === 'run_as_admin' && p.state === 'running' ? ' If it was already changing the system, something may be half done.' : ''}`,
            }
          : p,
      ),
    )
  }
}
