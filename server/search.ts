// Finds chats by what was said in them. The index is a file of its own, which can be made again from the chats at any
// time. So a damaged one is simply replaced, and an older version of the app never sees it.
import fs from 'node:fs'
import path from 'node:path'
import { closest, distance } from './close.ts'
import { DATA } from './config.ts'
import { changed, db, type Chat, type Part } from './db.ts'
import { fold, INSIDE, marks, pieces, spaced, wordsOf } from './match.ts'

const FILE = path.join(DATA, 'search.db')
const FORMAT = 1 // another number makes every index anew
/** Text in pieces, each with whether it is one of the words that were looked for. */
type Pieces = ReturnType<typeof pieces>
type Place = { message: string; mine: boolean; text: Pieces }
export type Found = {
  list: { chat: Chat; title: Pieces; places: Place[] }[]
  /** The words to mark in an opened chat. */
  words: string[]
  /** What was looked for instead of a misspelled word. */
  instead: [written: string, meant: string][]
  /** Older chats are still being read, so there can be more. */
  reading: boolean
}

function open() {
  db.prepare('ATTACH ? AS find').run(FILE)
  const { user_version: format } = db.prepare('PRAGMA find.user_version').get() as { user_version: number }
  if (format && format !== FORMAT) throw new Error('The index is from another version.')
  // docs: one for each message, and one for the title of each chat, whose key is the chat itself.
  db.exec(`PRAGMA find.journal_mode=WAL; PRAGMA find.synchronous=NORMAL; PRAGMA find.user_version=${FORMAT};
    CREATE TABLE IF NOT EXISTS find.docs(id INTEGER PRIMARY KEY, key TEXT UNIQUE, chat TEXT, size INTEGER);
    CREATE INDEX IF NOT EXISTS find.d_chat ON docs(chat);
    CREATE VIRTUAL TABLE IF NOT EXISTS find.said USING fts5(words, content='', contentless_delete=1,
      tokenize="unicode61 remove_diacritics 0 categories 'L* N* M*'");
    CREATE VIRTUAL TABLE IF NOT EXISTS find.terms USING fts5vocab(said, 'row');`)
  if (!format) compare()
}
let ready = false
/** Works with the index, and makes a new one when it is damaged. */
function withIndex<T>(work: () => T): T {
  try {
    if (!ready) open()
    ready = true
    return work()
  } catch (e) {
    console.error('The search index is made again:', (e as Error).message)
    try {
      db.exec('DETACH find')
    } catch {
      /* it could not even be opened */
    }
    for (const end of ['', '-wal', '-shm']) fs.rmSync(FILE + end, { force: true })
    ready = false
    // The drive is full or does not work, not the index. A new one would only fill it again, without end.
    if ([10, 13].includes(((e as { errcode?: number }).errcode ?? 0) & 255)) throw e
    open()
    ready = true
    return work()
  }
}

/** Notes everything that was added, changed or deleted since the index was written, also by another version of the app. */
function compare() {
  const all = `SELECT id, octet_length(parts) size FROM messages UNION ALL SELECT id, octet_length(parts) FROM kept
    UNION ALL SELECT id, octet_length(title) FROM chats`
  const rows = db
    .prepare(
      `SELECT a.id FROM (${all}) a LEFT JOIN find.docs d ON d.key=a.id WHERE d.size IS NOT a.size
      UNION ALL SELECT key FROM find.docs WHERE key NOT IN (SELECT id FROM (${all}))`,
    )
    .all() as { id: string }[]
  for (const r of rows) changed.add(r.id)
}

/** What was said in a stored message. One that can't be read must not end the search in all the others. */
function wordsIn(stored: string): string {
  try {
    return (JSON.parse(stored) as Part[]).flatMap(p => (p.type === 'text' ? [p.text] : [])).join('\n')
  } catch {
    return ''
  }
}
const BATCH = 200
/** Brings part of the index up to date. */
function readSome() {
  const message = db.prepare(
      'SELECT chatId, parts FROM messages WHERE id=?1 UNION ALL SELECT chatId, parts FROM kept WHERE id=?1',
    ),
    chat = db.prepare('SELECT title FROM chats WHERE id=?'),
    old = db.prepare('SELECT id FROM find.docs WHERE key=?1 OR chat=?1'),
    drop = [db.prepare('DELETE FROM find.said WHERE rowid=?'), db.prepare('DELETE FROM find.docs WHERE id=?')],
    add = db.prepare('INSERT INTO find.docs(key, chat, size) VALUES(?,?,octet_length(?)) RETURNING id'),
    say = db.prepare('INSERT INTO find.said(rowid, words) VALUES(?,?)'),
    own = db.prepare('SELECT id FROM find.docs WHERE key=?')
  db.exec('BEGIN')
  try {
    for (const key of [...changed].slice(0, BATCH)) {
      const m = message.get(key) as { chatId: string; parts: string } | undefined,
        title = m ? undefined : (chat.get(key) as { title: string } | undefined)?.title
      // Without a message or a chat of this name, all that belongs to it goes.
      for (const { id } of (m || title !== undefined ? own : old).all(key) as { id: number }[])
        for (const d of drop) d.run(id)
      if (m || title !== undefined) {
        const stored = m?.parts ?? title!
        const { id } = add.get(key, m?.chatId ?? key, stored) as { id: number }
        say.run(id, spaced(fold(m ? wordsIn(m.parts) : title!)))
      }
      changed.delete(key)
    }
    db.exec('COMMIT')
  } catch (e) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw e
  }
  stale = true
}
let going: Promise<void> | undefined
/** Reads everything that is new, a little at a time so that the app stays quick. */
export const readAll = () => (going ??= readOn().finally(() => (going = undefined)))
async function readOn() {
  try {
    withIndex(compare)
    while (changed.size) {
      withIndex(readSome)
      await new Promise(r => setImmediate(r))
    }
  } catch (e) {
    console.error('The chats could not be read for the search:', (e as Error).message)
  }
}

/** Every word that was ever said, the most common first. Collecting them takes a moment, so they are kept for a minute. */
let known: string[] | null = null
let stale = false
function allWords(): string[] {
  if (known) return known
  stale = false
  setTimeout(() => (known = null), 60_000).unref()
  return (known = (db.prepare('SELECT term FROM find.terms ORDER BY doc DESC').all() as { term: string }[]).map(
    t => t.term,
  ))
}
const exact = (word: string) => `"${spaced(word).trim().replace(/ +/g, ' ')}"`
/** What to look for when someone writes this word: words that start with it, hold it, or else come closest to it. */
function wanted(word: string): { match: string; words: string[]; meant?: string } {
  const start = `${exact(word)}*`
  const any = db.prepare('SELECT 1 FROM find.said WHERE said MATCH ? LIMIT 1').get(start)
  if (spaced(word) !== word || (any && word.length < INSIDE)) return { match: start, words: [word] }
  if (!any && stale) known = null // it can be a new word
  const hold =
    word.length < 3
      ? []
      : allWords()
          .filter(w => w.includes(word))
          .slice(0, 80)
  if (any || hold.length)
    return { match: [start, ...hold.map(exact)].join(' OR '), words: word.length < INSIDE ? hold : [word] }
  // Stricter than for the name of an app, because another word is always near when thousands of them are known.
  const most = word.length < 8 ? 1 : 2
  const close = closest(word, allWords(), w => [w])
    .filter(w => distance(word, w) <= most)
    .slice(0, 3)
  if (!close.length) return { match: start, words: [word] }
  return { match: close.map(exact).join(' OR '), words: close, meant: close.join(', ') }
}

/** The part of a text around the words that were found, without the signs that Markdown uses. */
function around(text: string, words: string[]): Pieces {
  const plain = text
    .replace(/^[ \t]{0,3}(```.*|#+ |>+ |[-|: ]+$)/gm, ' ')
    .replace(/\*\*|__|[`|]/g, ' ')
    .replace(/\s+/g, ' ')
  const at = marks(plain, words).map(m => m[0])
  // The start from which most of them can be seen. One pass, as a long text can have thousands of them.
  let best = at[0] ?? 0
  for (let i = 0, end = 0, most = 0; i < at.length; i++) {
    while (at[end] < at[i] + 90) end++
    if (end - i > most) [best, most] = [at[i], end - i]
  }
  const from = best < 40 ? 0 : plain.lastIndexOf(' ', best - 24) + 1
  let part = plain.slice(from, from + 160)
  if (from + 160 < plain.length) part = `${part.replace(/ \S{0,20}$/, '')} …`
  return pieces((from ? '… ' : '') + part.trim(), words)
}

const MOST = 40
export function search(text: string): Found {
  const written = [...new Set(wordsOf(text.slice(0, 200)))].slice(0, 8)
  const none: Found = { list: [], words: [], instead: [], reading: false }
  if (!written.length) return none
  return withIndex(() => {
    if (changed.size > BATCH) void readAll()
    else if (changed.size) readSome()
    const all = written.map(wanted),
      words = [...new Set(all.flatMap(w => w.words))],
      any = all.map(w => `(${w.match})`)
    // Each word can be in another message, or in the title. Chats that have all of them in the title come first.
    const has = 'SELECT d.chat FROM find.said JOIN find.docs d ON d.id=said.rowid WHERE said MATCH ?'
    const chats = db
      .prepare(
        `SELECT * FROM chats WHERE id IN (${any.map(() => has).join(' INTERSECT ')})
        ORDER BY id IN (${has} AND d.key=d.chat) DESC, updated DESC LIMIT ${MOST}`,
      )
      .all(...any, any.join(' AND ')) as unknown as Chat[]
    // In each chat, the messages with the most of the words, and the newest of those.
    const near = `SELECT d.id, d.chat, d.key FROM find.said JOIN find.docs d ON d.id=said.rowid
      WHERE said MATCH ? AND d.key<>d.chat AND d.chat IN (SELECT value FROM json_each(?))`
    const picked = JSON.stringify(chats.map(c => c.id))
    const hits = db
      .prepare(
        `SELECT chat, key FROM (${any.map(() => near).join(' UNION ALL ')}) GROUP BY id ORDER BY count(*) DESC, id DESC`,
      )
      .all(...any.flatMap(w => [w, picked])) as { chat: string; key: string }[]
    const message = db.prepare(
      'SELECT role, parts FROM messages WHERE id=?1 UNION ALL SELECT role, parts FROM kept WHERE id=?1',
    )
    const best = new Map<string, Place[]>()
    for (const h of hits) {
      const places = best.get(h.chat) ?? []
      best.set(h.chat, places)
      if (places.length === 3) continue
      const m = message.get(h.key) as { role: string; parts: string } | undefined
      if (m) places.push({ message: h.key, mine: m.role === 'user', text: around(wordsIn(m.parts), words) })
    }
    return {
      list: chats.map(chat => ({ chat, title: pieces(chat.title, words), places: best.get(chat.id) ?? [] })),
      words,
      instead: all.flatMap((w, i) => (w.meant ? [[written[i], w.meant] as [string, string]] : [])),
      reading: changed.size > 0,
    }
  })
}
