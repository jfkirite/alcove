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
      /** What the cloud model that asked for this step must get back with it. Never sent to another one. */
      cloud?: { from: string; id: string; extra?: unknown; echo?: Record<string, unknown> }
    }
export type Message = { id: string; chatId: string; role: 'user' | 'assistant'; parts: Part[]; created: number }
export type Chat = { id: string; title: string; mode: Mode; created: number; updated: number; projectId: string }
export type Project = { id: string; name: string; folder: string; created: number }
type FlowStep = { title: string; instructions: string; mode: 'chat' | 'code' | 'agent' }
export type Flow = { id: string; name: string; steps: FlowStep[] }

const db = new DatabaseSync(path.join(DATA, 'alcove.db'))
db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS chats(id TEXT PRIMARY KEY, title TEXT, mode TEXT, created INTEGER, updated INTEGER);
CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY, chatId TEXT REFERENCES chats(id) ON DELETE CASCADE, role TEXT, parts TEXT, created INTEGER, seq INTEGER);
CREATE INDEX IF NOT EXISTS m_chat ON messages(chatId, seq);
CREATE TABLE IF NOT EXISTS flows(id TEXT PRIMARY KEY, name TEXT, steps TEXT, created INTEGER);
CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY, name TEXT, folder TEXT UNIQUE, created INTEGER);`)
if (!(db.prepare('PRAGMA table_info(chats)').all() as { name: string }[]).some(c => c.name === 'projectId'))
  db.exec("ALTER TABLE chats ADD COLUMN projectId TEXT NOT NULL DEFAULT ''")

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
  return c
}
export const touchChat = (id: string, mode: Mode) => {
  db.prepare('UPDATE chats SET updated=?, mode=? WHERE id=?').run(Date.now(), mode, id)
}
export const deleteChat = (id: string) => {
  db.prepare('DELETE FROM chats WHERE id=?').run(id)
}
export const getMessages = (chatId: string) =>
  (db.prepare('SELECT * FROM messages WHERE chatId=? ORDER BY seq').all(chatId) as Row[]).map(msg)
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
  return m
}
export const saveParts = (id: string, parts: Part[]) => {
  db.prepare('UPDATE messages SET parts=? WHERE id=?').run(JSON.stringify(parts), id)
}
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
