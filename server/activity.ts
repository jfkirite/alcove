// The list of what agents did on this computer, over all chats. It is written by the app while steps run, and no agent
// has a tool that reads or changes it. Keys and the content of files are left out before anything is stored.
import { db, type Part } from './db.ts'
import { landing } from './files.ts'
import { mcpKey, mcpTools, secretsInUse } from './mcp.ts'
import { hide } from './net.ts'
import type { Place } from './projects.ts'
import { keysInUse } from './providers.ts'
import { undoOf, type Change, type Undoable } from './undo.ts'
import { visible } from './visible.ts'

type ToolPart = Extract<Part, { type: 'tool' }>
export const KINDS = ['files', 'command', 'app', 'service', 'media', 'web', 'other'] as const
export type Kind = (typeof KINDS)[number]
/** What the user said to a question. earlier: allowed for the whole reply. setting: Settings say not to ask. */
export type Answer = 'yes' | 'always' | 'no' | 'earlier' | 'setting'
export type Doer = { chatId: string; messageId: string; agent: string; modelName: string }

const KEEP = 20_000
db.exec(`CREATE TABLE IF NOT EXISTS activity(seq INTEGER PRIMARY KEY, id TEXT UNIQUE, at INTEGER, chat TEXT, message TEXT,
  agent TEXT, model TEXT, kind TEXT, title TEXT, detail TEXT, place TEXT, state TEXT, answer TEXT DEFAULT '',
  files TEXT DEFAULT '[]', total INTEGER DEFAULT 0);
CREATE INDEX IF NOT EXISTS a_message ON activity(message, kind);`)

// Leaving out keys and content -----------------------------------------------
const NAMED = String.raw`[\w-]{0,60}(?:key|token|secret|passw|passphrase|pwd|auth(?!or)|cred)[\w-]{0,60}`
/** Something in quotes, which the end of the text can cut off. */
const QUOTES = String.raw`"[^"]*(?:"|$)|'[^']*(?:'|$)`
const GONE = '•••'
/** What looks like a key wherever it stands, by how the well-known ones begin, and by being long and random. */
const SECRETS: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]+-----[\s\S]*?(-----END [A-Z ]+-----|$)/g, GONE],
  [/\b(?:sk|pk|rk|gh[opsu]|github_pat|glpat|xox[abeprs]|hf|shpat|dop_v1|npm|pypi)[-_][\w-]{8,}/g, GONE],
  [/\b(?:AIza|AKIA|ASIA|ya29\.|eyJ)[\w.-]{12,}/g, GONE],
  [/\b(bearer|basic)\s+[\w.~+/=-]{6,}/gi, `$1 ${GONE}`],
  [/(:\/\/)[^/\s@'"]+@/g, `$1${GONE}@`],
  // Whoever knows such an address can send to it.
  [/((?:\b(?:hooks|webhook)\.[\w.-]+|\/webhooks?\w*)\/)[^\s"']+/gi, `$1${GONE}`],
  [new RegExp(String.raw`(--?${NAMED}[= ]\s*)(${QUOTES}|[^\s"']+)`, 'gi'), `$1${GONE}`],
  [new RegExp(String.raw`((?:^|[^\w-])["']?${NAMED}["']?\s*[=:]\s*)(${QUOTES}|[^\s"'&;|]+)`, 'gi'), `$1${GONE}`],
  [/((?:^|\s)(?:-u|--user)[= ]?["']?[^\s:"']+:)[^\s"']+/g, `$1${GONE}`],
  // Programs that take a password after a single letter.
  ...[
    String.raw`(?:mysql\w*|mariadb|sshpass|7z\w*|rar|unrar)\b[^|;&\n]*?\s-h?p`,
    String.raw`(?:zip|unzip)\b[^|;&\n]*?\s-P`,
    String.raw`redis-cli\b[^|;&\n]*?\s-a`,
    'pass:',
  ].map((p): [RegExp, string] => [new RegExp(String.raw`\b(${p}\s*)(${QUOTES}|[^\s"'<>|;&]+)`, 'g'), `$1${GONE}`]),
  [/\b(?=[\w+=]*\d)(?=[\w+=]*[a-z])[\w+=]{32,}/gi, GONE],
  [/\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b/gi, GONE],
]
/**
 * The start of a text, without the keys that Alcove knows. Most patterns here take far too long for a long text, and
 * nothing else can run meanwhile. The last word goes too, because it can be half of a key.
 */
function start(text: string, most = 2000): string {
  const t = hide(text, [...keysInUse(), ...secretsInUse(), mcpKey()])
  if (t.length <= most) return t
  const cut = t.slice(0, most)
  return `${cut.slice(0, Math.max(...[' ', '\n', '\t'].map(c => cut.lastIndexOf(c) + 1)))}…`
}
export function clean(text: string, max = 300): string {
  let t = start(text)
  for (const [what, by] of SECRETS) t = t.replace(what, by)
  t = visible(t.replace(/[^\S\n]+/g, ' ').trim())
  return t.length > max ? `${t.slice(0, max)}…` : t
}
/** Leaves out what follows << until its end mark. */
function withoutHere(command: string): string {
  const kept: string[] = [],
    marks: { tabs: boolean; end: string }[] = []
  for (const line of command.split('\n')) {
    if (marks.length) {
      if ((marks[0].tabs ? line.replace(/^\t+/, '') : line) === marks[0].end) marks.shift()
      continue
    }
    for (const [, tabs, end] of line.matchAll(/(?<!<)<<(-?)[ \t]*((?:\\.|"[^"]*"|'[^']*'|[^\s"'\\<>|;&()])+)/g))
      marks.push({ tabs: !!tabs, end: end.replace(/["'\\]/g, '') })
    kept.push(marks.length ? `${line} ${GONE}` : line)
  }
  return kept.join('\n')
}
/** A long text in quotes is a script or the content of something, not a name. So is one that was cut off. */
const withoutLong = (command: string) =>
  command.replace(/\\.|"[^"\\]*(?:\\.[^"\\]*)*(?:"|\\?$)|'[^']*(?:'|$)/gs, q => {
    const cut = q.endsWith('…')
    return q.length < 82 && !cut ? q : `${q[0]}${GONE}${cut ? '…' : q[0]}`
  })
const WORDS = String.raw`(?:\\.|"(?:\\.|[^"\\])*"|'[^']*'|[^"'\\|;&\n>])*`
/** What is given to echo or printf for a file or for another program, also from inside of { } and ( ). */
const ECHO = new RegExp(String.raw`\b(echo|printf)\b${WORDS}(?=>|\|(?!\|)|…$|[;\n][^(){}]*[)}]\s*[>|])`, 'g')
const SCRIPT = new RegExp(String.raw`\b(python[\d.]*|node|deno|bun|perl|ruby|php|sed)\b(${WORDS})`, 'g')
/** A command without what it would write into files. */
export function cleanCommand(command: string, max = 400): string {
  const short = withoutLong(start(withoutLong(start(withoutHere(command), 1_000_000))))
    .replace(new RegExp(String.raw`<<<\s*(${QUOTES}|\S+)`, 'g'), `<<< ${GONE}`)
    .replace(ECHO, `$1 ${GONE} `)
    .replace(SCRIPT, (all, name, rest) =>
      (name === 'sed' ? /\s(-\w*i|--in-place)/ : /\s(-\w*[cepr]|--eval|--print)\b/i).test(rest)
        ? name + rest.replace(/"(?:\\.|[^"\\])*"|'[^']*'/g, (q: string) => `${q[0]}${GONE}${q[0]}`)
        : all,
    )
  return clean(short, max)
}
/** The address of a page can be written wrongly, and is listed all the same. */
function plain(address: string): string {
  try {
    return decodeURIComponent(address)
  } catch {
    return address
  }
}
/** What follows the question mark can hold keys and what was typed. */
function address(raw: unknown): string {
  const u = URL.parse(/^[a-z]+:/i.test(String(raw)) ? String(raw) : `https://${raw}`)
  return clean(u ? `${u.host}${plain(u.pathname).replace(/\/$/, '')}` : String(raw))
}

// What a step was --------------------------------------------------------------
type Told = { kind: Kind; title: string; detail: string; place?: string }
const SCREEN: Record<string, string> = {
  desktop_screenshot: 'Looked at your screen',
  desktop_read: 'Read the active window',
  desktop_press: 'Pressed a control',
  desktop_click: 'Clicked',
  desktop_type: 'Typed text',
  desktop_key: 'Pressed keys',
  desktop_scroll: 'Scrolled',
}
const said = (p: ToolPart, label: string) => p.about?.find(a => a.label === label)?.value ?? ''
/** Puts a step into words, or nothing for one that changed, sent and opened nothing. */
function tell(p: ToolPart, place?: Place, spot?: { path: string; away: boolean }): Told | undefined {
  const { name, args: a } = p
  const file = () => {
    try {
      return spot?.path ?? landing(place!.folder, String(a.path ?? ''))
    } catch {
      return String(a.path ?? '')
    }
  }
  if (name === 'write_file' || name === 'edit_file')
    return { kind: 'files', title: 'Changed a file', detail: clean(file()) }
  if ((name === 'read_file' || name === 'list_files') && spot?.away)
    return { kind: 'files', title: "Looked outside the chat's folder", detail: clean(spot.path) }
  if (name === 'run_command')
    return {
      kind: 'command',
      title: 'Ran a command',
      detail: cleanCommand(String(a.command ?? '')),
      place: place && (place.full ? 'Full access' : 'Sandbox'),
    }
  if (name === 'run_as_admin')
    return {
      ...{ kind: 'command', title: 'Changed the system', place: 'Administrator' },
      detail: cleanCommand(String(a.command ?? ''), 1000),
    }
  if (name === 'git_commit')
    return { kind: 'command', title: 'Committed with git', detail: clean(String(a.message ?? '')) }
  if (name === 'open_app')
    return { kind: 'app', title: 'Opened an app', detail: clean(said(p, 'App') || String(a.name ?? '')) }
  if (name.startsWith('desktop_')) return { kind: 'app', title: 'Used your screen', detail: SCREEN[name] ?? '' }
  if (name === 'generate_image' || name === 'generate_video')
    return {
      kind: 'media',
      title: name === 'generate_image' ? 'Made a picture' : 'Made a video',
      detail: clean(String(a.prompt ?? ''), 160),
    }
  if (name === 'web_search')
    return { kind: 'web', title: 'Used the web', detail: `Searched: ${clean(String(a.query ?? ''), 160)}` }
  if (name === 'weather')
    return { kind: 'web', title: 'Used the web', detail: `Weather in ${clean(String(a.place ?? ''), 160)}` }
  if (a.url && /^(web|browser)_/.test(name)) return { kind: 'web', title: 'Used the web', detail: address(a.url) }
  if (name === 'browser_click' || name === 'browser_type') {
    const did = name === 'browser_click' ? `Clicked ${clean(said(p, 'Clicks'), 80)}` : 'Typed'
    return { kind: 'web', title: 'Used the web', detail: `${did} on ${address(said(p, 'On page'))}` }
  }
  const t = mcpTools().find(t => t.full === name)
  if (!t) return
  const files = (p.about ?? []).filter(x => x.label === 'Sends the file').map(x => clean(x.value, 120))
  return {
    kind: 'service',
    title: `Used ${t.conn.name}`,
    detail: [t.tool.name, ...files.map(f => `Sent the file ${f}`)].join('. '),
  }
}
/** The same for steps of other agents, which name them as they like. */
const OTHERS: [RegExp, Kind, string][] = [
  [/^(run_command|bash|shell|execute|terminal)\b/i, 'command', 'Ran a command'],
  [
    /^(change|edit|write|multiedit|notebookedit|delete|move|rename|create|apply_patch|replace)\b/i,
    'files',
    'Changed files',
  ],
  [/^(web|fetch)/i, 'web', 'Used the web'],
  [/__/, 'service', 'Used a tool of its own'],
]
const DOES: Record<string, [Kind, string]> = {
  execute: ['command', 'Ran a command'],
  edit: ['files', 'Changed files'],
  delete: ['files', 'Deleted files'],
  move: ['files', 'Moved files'],
  fetch: ['web', 'Used the web'],
}
const QUIET = /^(plan$|read|glob|grep|ls$|list|search|todo|view|think|start_|sign in to|start )/i
function tellOther(p: ToolPart): Told | undefined {
  const { name, args: a } = p
  const [kind, title] = DOES[p.does ?? ''] ?? OTHERS.find(([like]) => like.test(name))?.slice(1) ?? []
  if (!kind && (QUIET.test(name) || /^(read|search|think|switch_mode)$/.test(p.does ?? ''))) return
  const word = (v: unknown) => (typeof v === 'string' ? v : undefined)
  const file = word(a.file_path) ?? word(a.path),
    url = word(a.url)
  const detail =
    kind === 'command'
      ? cleanCommand(word(a.command) ?? name)
      : kind === 'web'
        ? url
          ? address(url)
          : `Searched: ${clean(word(a.query) ?? name, 160)}`
        : clean(kind === 'files' && file ? file : name.replace(/__/g, ': '))
  return { kind: (kind as Kind) ?? 'other', title: (title as string) ?? 'Another step', detail }
}

// The list ---------------------------------------------------------------------
const insert =
  db.prepare(`INSERT INTO activity(id, at, chat, message, agent, model, kind, title, detail, place, state, answer)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET kind=excluded.kind, title=excluded.title,
  detail=excluded.detail, state=excluded.state`)
const update = db.prepare("UPDATE activity SET state=?, answer=CASE WHEN ?='' THEN answer ELSE ? END WHERE id=?")
type More = { answer?: Answer; place?: Place; spot?: { path: string; away: boolean }; other?: boolean }
/** Notes a step, and later what became of it. It is only a list, so a fault in it never stops the work itself. */
export function record(who: Doer, p: ToolPart, { answer, place, spot, other }: More = {}): boolean {
  try {
    // Other agents can still change the name and the input of a step.
    const known = update.run(p.state, answer ?? '', answer ?? '', p.id).changes > 0
    if (known && !other) return true
    const t = other ? tellOther(p) : tell(p, place, spot)
    if (!t) return false
    const agent = p.depth ? `${who.agent}, helper` : who.agent
    insert.run(
      ...[p.id, Date.now(), who.chatId, who.messageId, agent, who.modelName, t.kind, t.title, t.detail],
      ...[t.place ?? '', p.state, answer ?? ''],
    )
    return true
  } catch (e) {
    console.error('A step could not be added to the activity list:', e)
    return false
  }
}
/** Adds which files a step changed. `whole`: a reply of another agent, whose steps don't say it. */
export function recordFiles(who: Doer, id: string, changes: Change[], whole = false) {
  if (!changes.length) return
  if (whole)
    insert.run(
      ...[id, Date.now(), who.chatId, who.messageId, who.agent, who.modelName, 'files', 'Changed files', ''],
      ...['', 'done', ''],
    )
  if (changes.every(c => c.what === 'new'))
    db.prepare("UPDATE activity SET title='Made a file' WHERE id=? AND title='Changed a file'").run(id)
  db.prepare('UPDATE activity SET files=?, total=? WHERE id=?').run(
    JSON.stringify(changes.slice(0, 60).map(({ path, what }) => ({ path, what }))),
    changes.length,
    id,
  )
}
export type Did = {
  /** The same for as long as the entry is there, also when a group grows. */
  id: string
  at: number
  /** Missing when the chat was deleted. */
  chat?: { id: string; title: string; message: string }
  agent: string
  model: string
  kind: Kind
  title: string
  detail: string
  /** Everything in a group, such as the pages that one reply read. */
  details: string[]
  count: number
  place: string
  state: ToolPart['state'] | 'stopped'
  answer: Answer | ''
  files: Change[]
  total: number
  undo?: Undoable
}
const PAGE = 50
/** The newest entries first. Pages read and steps on the screen are one entry for each reply, without those declined. */
export function listActivity(o: { kind?: string; q?: string; before?: number }): { list: Did[]; more?: number } {
  const where: string[] = [],
    values: (string | number)[] = []
  if (KINDS.includes(o.kind as Kind)) {
    where.push(o.kind === 'files' ? "(a.kind='files' OR a.total>0)" : 'a.kind=?')
    if (o.kind !== 'files') values.push(o.kind!)
  }
  for (const w of (o.q ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 8)) {
    const like = `%${w.replace(/[\\%_]/g, '\\$&')}%`,
      columns = ['a.title', 'a.detail', 'a.files', 'a.agent', 'a.model', 'a.place', 'c.title']
    where.push(`(${columns.map(c => `COALESCE(${c}, '') LIKE ? ESCAPE '\\'`).join(' OR ')})`)
    values.push(...columns.map(() => like))
  }
  const rows = db
    .prepare(
      `SELECT a.*, c.title chatTitle, COUNT(*) n, MAX(a.seq) last, json_group_array(a.detail) details,
       CASE WHEN (a.kind='web' OR a.title='Used your screen') AND a.state<>'declined' THEN a.message || a.title ELSE a.id END entry
       FROM activity a LEFT JOIN chats c ON c.id=a.chat ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       GROUP BY entry HAVING last<? ORDER BY last DESC LIMIT ?`,
    )
    .all(...values, o.before || Number.MAX_SAFE_INTEGER, PAGE + 1) as Record<string, string | number>[]
  const list = rows.slice(0, PAGE).map(r => ({
    ...{ id: r.entry, at: r.at, agent: r.agent, model: r.model, kind: r.kind, title: r.title, detail: r.detail },
    ...{ place: r.place, state: r.state, answer: r.answer, count: r.n, total: r.total },
    details: [...new Set(JSON.parse(String(r.details)) as string[])].slice(-100),
    files: JSON.parse(String(r.files)),
    ...(r.chatTitle !== null && { chat: { id: r.chat, title: r.chatTitle, message: r.message } }),
    ...(Number(r.total) > 0 && { undo: undoOf(String(r.id)) }),
  })) as Did[]
  return { list, ...(rows.length > PAGE && { more: Number(rows[PAGE - 1].last) }) }
}
export const clearActivity = () => void db.exec('DELETE FROM activity')
/** At the start: what was running when Alcove closed has stopped, and the oldest entries make room. */
export function tidyActivity() {
  db.exec("UPDATE activity SET state='stopped' WHERE state IN ('running', 'waiting')")
  db.prepare('DELETE FROM activity WHERE seq <= (SELECT MAX(seq) FROM activity) - ?').run(KEEP)
}
