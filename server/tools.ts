// The tools agents can use, and which of them wait for your approval.
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import { asAdmin, canAsk, checkAdmin, loosen, remembered, runsFromWeb } from './admin.ts'
import { settings } from './config.ts'
import type { Place } from './projects.ts'
import type { Mode } from './db.ts'
import {
  browserClick,
  browserOpen,
  browserRead,
  browserScreenshot,
  browserTarget,
  browserType,
  type Target,
} from './browser.ts'
import { findApp, openApp, type App } from './apps.ts'
import { desktop } from './desktop.ts'
import { describeWrite, listInside, locate, openInside, readInside, writeInside } from './files.ts'
import { aboutCall, callMcp, mcpTools } from './mcp.ts'
import { generate, LONGEST, mediaFile, saveImage } from './media.ts'
import type { Tell } from './progress.ts'
import { decodeEntities, guardedGet, isHere, pageText } from './net.ts'
import { gitCommit, runCommand, runOutside, type CommandResult } from './sandbox.ts'
import { hasBrowser, sandboxState } from './system.ts'

/** With Full access: the one real place a file step may touch, which is what the user was shown. */
type Spot = { path: string; away: boolean }
type Ctx = {
  place: Place
  target?: Target
  app?: App
  spot?: Spot
  signal: AbortSignal
  say: Tell
  delegate: (task: string, title: string) => Promise<string>
}
export type Result = { text: string; media?: string[] }
type Group = 'apps' | 'web' | 'browser' | 'files' | 'command' | 'system' | 'media' | 'team' | 'desktop' | 'person'
type Args = Record<string, unknown>
/** risky: waits for the user. outside: returns content written by strangers. */
type Def = {
  group: Group
  description: string
  /** What the model is told instead when Full access is on. */
  full?: string
  params: Record<string, object>
  required?: string[]
  risky?: boolean
  outside?: boolean
  run: (a: Args, c: Ctx) => Promise<Result>
}

const str = (description: string) => ({ type: 'string', description }),
  int = (description: string) => ({ type: 'integer', description }),
  bool = (description: string) => ({ type: 'boolean', description })
const LIMIT = 9000
/** Where a file really is, because "/etc/x" means a place inside the workspace unless there is Full access. */
const saved = (a: Args, c: Ctx) => c.spot?.path ?? `/workspace/${describeWrite(c.place.folder, String(a.path)).path}`
const clip = (s: string, n = LIMIT) => (s.length > n ? `${s.slice(0, n)}\n[cut: ${s.length - n} more characters]` : s)
const shot = (b: Buffer | string): string =>
  saveImage(`data:image/jpeg;base64,${typeof b === 'string' ? b : b.toString('base64')}`)

async function getJson(url: string, signal: AbortSignal) {
  const p = await guardedGet(url, { signal })
  if (p.status !== 200) throw new Error(`status ${p.status}`)
  return JSON.parse(p.body.toString())
}
type Hit = { title: string; url: string; note: string; from: string }
const plain = (s: string) =>
  decodeEntities(String(s ?? '').replace(/<[^>]+>/g, ''))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 260)

export async function webSearch(q: string, signal: AbortSignal): Promise<string> {
  const e = encodeURIComponent(q)
  if (settings().searxngUrl) {
    const r = await fetch(`${settings().searxngUrl}/search?q=${e}&format=json`, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
    })
    if (!r.ok) throw new Error(`SearXNG answered ${r.status}. Its settings must list "json" under search formats.`)
    const j = (await r.json()) as { results: { title: string; url: string; content: string }[] }
    return (
      j.results
        .slice(0, 8)
        .map(x => `- ${plain(x.title)}\n  ${x.url}\n  ${plain(x.content)}`)
        .join('\n') || 'No results.'
    )
  }
  const sources: Promise<Hit[]>[] = [
    getJson(
      `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${e}&format=json&srlimit=4`,
      signal,
    ).then(j =>
      j.query.search.map((x: { title: string; snippet: string }) => ({
        title: x.title,
        url: 'https://en.wikipedia.org/wiki/' + encodeURIComponent(x.title.replace(/ /g, '_')),
        note: x.snippet,
        from: 'Wikipedia',
      })),
    ),
    getJson(`https://hn.algolia.com/api/v1/search?query=${e}&tags=story&hitsPerPage=4`, signal).then(j =>
      j.hits
        .filter((x: { url?: string }) => x.url)
        .map((x: { title: string; url: string; points: number; created_at: string }) => ({
          title: x.title,
          url: x.url,
          note: `${x.points} points, ${x.created_at.slice(0, 10)}`,
          from: 'Hacker News',
        })),
    ),
    getJson(
      `https://api.stackexchange.com/2.3/search/advanced?q=${e}&site=stackoverflow&pagesize=3&order=desc&sort=relevance`,
      signal,
    ).then(j =>
      j.items.map((x: { title: string; link: string; is_answered: boolean }) => ({
        title: x.title,
        url: x.link,
        note: x.is_answered ? 'answered' : 'no accepted answer',
        from: 'Stack Overflow',
      })),
    ),
    getJson(`https://api.github.com/search/repositories?q=${e}&per_page=3`, signal).then(j =>
      j.items.map((x: { full_name: string; html_url: string; description: string; stargazers_count: number }) => ({
        title: x.full_name,
        url: x.html_url,
        note: `${x.description ?? ''} (${x.stargazers_count} stars)`,
        from: 'GitHub',
      })),
    ),
  ]
  const done = await Promise.allSettled(sources)
  signal.throwIfAborted()
  const hits = done.flatMap(d => (d.status === 'fulfilled' ? d.value : []))
  const tail =
    '\nThese come from Wikipedia, Hacker News, Stack Overflow and GitHub only. For news, shopping or anything else, open a search site with browser_open, or fetch a known address with web_fetch.'
  return (
    (hits.map(h => `- ${plain(h.title)} [${h.from}]\n  ${h.url}\n  ${plain(h.note)}`).join('\n') || 'No results.') +
    tail
  )
}
export async function webFetch(url: string, signal: AbortSignal): Promise<string> {
  const p = await guardedGet(/^https?:/i.test(url) ? url : 'https://' + url, { signal })
  if (!/text|json|xml|javascript/.test(p.type) && p.type)
    throw new Error(`That address is a file of type ${p.type}, not a readable page.`)
  const raw = p.body.toString('utf8')
  return `Address: ${p.url}\nStatus: ${p.status}\n\n${clip(/html/.test(p.type) ? await pageText(raw, p.url) : raw)}`
}

/** Where a file tool looks: in the folder of the chat, or with Full access at one place anywhere. */
const at = (a: Args, c: Ctx): [folder: string, path: string] =>
  c.spot ? ['/', c.spot.path] : [c.place.folder, String(a.path ?? '')]
const outcome = (r: CommandResult): Result => ({
  text: `${r.timedOut ? 'Stopped after 2 minutes.' : `Exit code ${r.code}`}\n${r.output.length > LIMIT ? `[start cut]\n${r.output.slice(-LIMIT)}` : r.output}`,
})

const see = async (): Promise<Result> => {
  const r = await desktop('screenshot')
  const f = shot(String(r.jpeg))
  return {
    text: 'Screenshot of the desktop is attached. Coordinates go from 0 to 1000 on both axes, starting top left.',
    media: [f],
  }
}
const act = async (op: string, a: Args): Promise<Result> => {
  await desktop(op, a)
  return see()
}

export const TOOLS: Record<string, Def> = {
  web_search: {
    group: 'web',
    outside: true,
    description: 'Search the web. Returns titles, addresses and short notes.',
    params: { query: str('What to search for') },
    required: ['query'],
    run: async (a, c) => ({ text: await webSearch(String(a.query), c.signal) }),
  },
  web_fetch: {
    group: 'web',
    outside: true,
    description: 'Read a public web page as text.',
    params: { url: str('Full address') },
    required: ['url'],
    run: async (a, c) => ({ text: await webFetch(String(a.url), c.signal) }),
  },
  browser_open: {
    group: 'browser',
    outside: true,
    description: 'Open a page in your own Chrome window, for pages that need clicking or scripts.',
    params: { url: str('Full address') },
    required: ['url'],
    run: async a => ({ text: clip(await browserOpen(String(a.url))) }),
  },
  browser_read: {
    group: 'browser',
    outside: true,
    description: 'Read the current browser page again, with numbered controls.',
    params: {},
    run: async () => ({ text: clip(await browserRead()) }),
  },
  browser_click: {
    group: 'browser',
    outside: true,
    risky: true,
    description: 'Click a numbered control on the browser page.',
    params: { control: int('Number from the controls list'), reason: str('What this click does') },
    required: ['control', 'reason'],
    run: async (a, c) => ({ text: clip(await browserClick(c.target ?? (await browserTarget(a.control)))) }),
  },
  browser_type: {
    group: 'browser',
    outside: true,
    risky: true,
    description: 'Type into a numbered control. Never for sign-in or payment fields.',
    params: {
      control: int('Number from the controls list'),
      text: str('Text to type'),
      press_enter: bool('Press Enter afterwards'),
    },
    required: ['control', 'text'],
    run: async (a, c) => ({
      text: clip(
        await browserType(c.target ?? (await browserTarget(a.control)), String(a.text), a.press_enter === true),
      ),
    }),
  },
  browser_look: {
    group: 'browser',
    outside: true,
    description: 'Take a picture of the browser page and look at it.',
    params: {},
    run: async () => {
      const f = shot(await browserScreenshot())
      return { text: 'Picture of the browser page is attached.', media: [f] }
    },
  },
  list_files: {
    group: 'files',
    description: 'List files in the workspace.',
    full: "List the files in any folder of the user's computer.",
    params: { path: str('Folder, default is the top') },
    run: async (a, c) => ({
      text:
        // A whole home folder would bury what is asked for, so elsewhere it is one folder at a time.
        listInside(...at(a, c), 300, c.spot?.away ? 0 : 4)
          .map(f => (c.spot ? '/' : '') + f.path + (f.folder ? '/' : f.link ? ' (link)' : ` (${f.size} bytes)`))
          .join('\n') || 'The folder is empty.',
    }),
  },
  read_file: {
    group: 'files',
    outside: true,
    description: 'Read a text file from the workspace.',
    full: "Read any text file on the user's computer.",
    params: { path: str('File path'), start_line: int('First line, default 1') },
    required: ['path'],
    run: async (a, c) => ({
      text: clip(
        readInside(...at(a, c))
          .split('\n')
          .slice(Math.max(0, Number(a.start_line ?? 1) - 1))
          .join('\n'),
      ),
    }),
  },
  write_file: {
    group: 'files',
    description: 'Create or replace a file in the workspace.',
    full: "Create or replace a file anywhere on the user's computer.",
    params: { path: str('File path'), content: str('Whole file content') },
    required: ['path', 'content'],
    run: async (a, c) => {
      writeInside(...at(a, c), String(a.content))
      return { text: `Saved ${saved(a, c)} (${String(a.content).length} characters).` }
    },
  },
  edit_file: {
    group: 'files',
    description: 'Replace one exact piece of text in a workspace file.',
    full: "Replace one exact piece of text in any file on the user's computer.",
    params: { path: str('File path'), find: str('Exact text, must appear once'), replace: str('New text') },
    required: ['path', 'find', 'replace'],
    run: async (a, c) => {
      const t = readInside(...at(a, c)),
        n = t.split(String(a.find)).length - 1
      if (n !== 1)
        throw new Error(
          n
            ? `That text appears ${n} times. Include more around it.`
            : 'That text is not in the file. Read the file first.',
        )
      writeInside(
        ...at(a, c),
        t.replace(String(a.find), () => String(a.replace)),
      )
      return { text: `Changed ${saved(a, c)}.` }
    },
  },
  git_commit: {
    group: 'command',
    risky: true,
    description: 'Commit changes in the workspace git repository. Git history can only be changed with this tool.',
    full: 'Commit changes in the git repository of your working folder, without starting any of its hooks.',
    params: {
      message: str('Commit message'),
      paths: { type: 'array', items: { type: 'string' }, description: 'Files to include, default all changes' },
    },
    required: ['message'],
    run: async (a, c) => {
      const r = await gitCommit(String(a.message), Array.isArray(a.paths) ? a.paths.map(String) : [], sockets.proxy, {
        workspace: c.place.folder,
        signal: c.signal,
        author: await gitAuthor(),
      })
      if (r.code) throw new Error(clip(r.output, 2000))
      return { text: clip(r.output, 2000) }
    },
  },
  run_command: {
    group: 'command',
    outside: true,
    risky: true,
    description:
      'Run a bash command in an isolated sandbox. Only /workspace is kept. The public internet works, through a proxy.',
    full: "Run a bash command on the user's real computer, with the user's own rights and without a sandbox. It starts in your working folder. After 2 minutes it is stopped, and normally so is all it started.",
    params: { command: str('Bash command'), reason: str('What it does, in a few plain words') },
    required: ['command', 'reason'],
    run: async (a, c) => {
      const command = String(a.command)
      const r = c.place.full
        ? await runOutside(command, { signal: c.signal, cwd: c.place.folder })
        : await runCommand(command, sockets.proxy, {
            signal: c.signal,
            workspace: c.place.folder,
            home: c.place.home,
          })
      c.signal.throwIfAborted()
      return outcome(r)
    },
  },
  run_as_admin: {
    group: 'system',
    outside: true,
    risky: true,
    description:
      "Run one command as the administrator of the user's real computer, to install a program or change a system setting. The user must allow each one, and their system may ask them for the password. Nobody can answer the command's questions, so add options such as -y. It starts in the administrator's own folder, so use full paths, and it is stopped after 30 minutes.",
    params: {
      command: str('One command on one line, without sudo'),
      reason: str('What it does, in a few plain words'),
    },
    required: ['command', 'reason'],
    run: async (a, c) => {
      return outcome(await asAdmin(String(a.command), { signal: c.signal, say: c.say }))
    },
  },
  generate_image: {
    group: 'media',
    description: 'Make a picture. It is shown to the user.',
    params: {
      prompt: str('Detailed description'),
      width: int('Pixels, 256 to 2048'),
      height: int('Pixels, 256 to 2048'),
      photo: bool('Make it look like a real photo'),
    },
    required: ['prompt'],
    run: async (a, c) => {
      const r = await generate('image', a, c.say, c.signal)
      return { text: r.summary, media: r.files }
    },
  },
  generate_video: {
    group: 'media',
    description: 'Make a short video. Slow: takes several minutes. It is shown to the user.',
    params: {
      prompt: str('Detailed description'),
      image: str('Optional: file name of a picture to animate'),
      seconds: int(`1 to ${LONGEST}. Each 5 seconds take several minutes`),
      best: bool('Best quality in 1920x1080, at most 5 seconds. Takes very long, so only when the user asks for it'),
      photo: bool('Make it look like a real photo'),
    },
    required: ['prompt'],
    run: async (a, c) => {
      const r = await generate('video', a, c.say, c.signal)
      return { text: r.summary, media: r.files }
    },
  },
  delegate: {
    group: 'team',
    outside: true,
    description: 'Give one self-contained task to a helper agent with a fresh memory. It returns a report.',
    params: { title: str('Short name of the task'), task: str('Everything the helper needs to know') },
    required: ['title', 'task'],
    run: async (a, c) => ({ text: clip(await c.delegate(String(a.task), String(a.title))) }),
  },
  open_app: {
    group: 'apps',
    risky: true,
    description:
      "Start a program that is installed on the user's computer, such as a browser or a game. It knows what is installed and finds misspelled names, so try it before you search the web. The user is asked first. You can't see or control it afterwards.",
    params: { name: str('Its name, in the words of the user') },
    required: ['name'],
    // The app that the question showed. By now another one could fit the name better.
    run: async (a, c) => ({ text: await openApp(c.app ?? findApp(String(a.name))) }),
  },
  desktop_screenshot: {
    group: 'desktop',
    outside: true,
    description: "Look at the user's screen.",
    params: {},
    risky: true,
    run: see,
  },
  desktop_read: {
    group: 'desktop',
    outside: true,
    risky: true,
    description: 'List the named controls in the active window. More exact than a screenshot.',
    params: {},
    run: async () => ({ text: clip(String((await desktop('read')).text)) }),
  },
  desktop_press: {
    group: 'desktop',
    outside: true,
    risky: true,
    description: 'Press a numbered control from desktop_read.',
    params: { element: int('Number'), reason: str('What this does') },
    required: ['element', 'reason'],
    run: a => act('press', a),
  },
  desktop_click: {
    group: 'desktop',
    outside: true,
    risky: true,
    description: 'Click a point on the screen.',
    params: {
      x: int('0 to 1000 from the left'),
      y: int('0 to 1000 from the top'),
      button: { type: 'string', enum: ['left', 'right', 'middle'] },
      double: bool('Double click'),
      reason: str('What this does'),
    },
    required: ['x', 'y', 'reason'],
    run: a => act('click', a),
  },
  desktop_type: {
    group: 'desktop',
    outside: true,
    risky: true,
    description: 'Type text where the cursor is. Never passwords.',
    params: { text: str('Text') },
    required: ['text'],
    run: a => act('type', a),
  },
  desktop_key: {
    group: 'desktop',
    outside: true,
    risky: true,
    description: 'Press keys together, for example ctrl+t or enter.',
    params: { keys: str('Keys joined with +') },
    required: ['keys'],
    run: a => act('key', a),
  },
  desktop_scroll: {
    group: 'desktop',
    outside: true,
    risky: true,
    description: 'Scroll at a point. Positive steps go down.',
    params: { x: int('0 to 1000'), y: int('0 to 1000'), steps: int('-20 to 20') },
    required: ['x', 'y', 'steps'],
    run: a => act('scroll', a),
  },
  hand_over: {
    group: 'person',
    description:
      'Pause and let the user do something only they may do: sign in, enter a code, solve a CAPTCHA, pay. Continues when they say they are done.',
    params: { request: str('What the user should do, and where') },
    required: ['request'],
    run: async () => ({ text: 'The user says it is done. Look at the page or screen again before you continue.' }),
  },
}
const gitAuthor = async () => {
  const get = (k: string) =>
    new Promise<string>(ok =>
      execFile('git', ['config', '--global', k], { timeout: 3000 }, (_e, o) => ok((o ?? '').trim())),
    )
  return { name: await get('user.name'), email: await get('user.email') }
}
export const sockets = { proxy: '', model: '' }

export type Switches = { web?: boolean; desktop?: boolean }
/** What OpenAI takes in one request. */
const MOST_TOOLS = 128
/** The connected tools that fit beside the conversation: at most a third of the context, taken from each connection in turn. */
function connectedTools(context: number, most: number): string[] {
  const all = mcpTools(),
    fit = new Set<string>()
  let room = (context / 3) * 3.2 // in letters, as fit() in agent.ts counts them
  for (const t of all.toSorted((a, b) => a.turn - b.turn)) {
    const size = JSON.stringify(schemaOf(t)).length
    if (size > room || fit.size >= most) continue
    room -= size
    fit.add(t.full)
  }
  return all.map(t => t.full).filter(n => fit.has(n))
}
/** Whether some of the connected tools did not fit. */
export const someLeftOut = (names: string[]) => mcpTools().some(t => !names.includes(t.full))
export function toolsFor(
  mode: Mode,
  sw: Switches,
  helper = false,
  context = settings().contextSize,
  full = false,
): string[] {
  const g = new Set<Group>()
  if (!helper) g.add('apps')
  if (sw.web !== false) {
    g.add('web')
    if (mode !== 'chat') g.add('browser')
  }
  if (mode === 'code' || mode === 'agent') {
    g.add('files')
    g.add('command')
    if (!helper && canAsk()) g.add('system')
  }
  if (mode === 'agent') {
    g.add('media')
    if (!helper) g.add('team')
  }
  if (mode === 'agent' && sw.desktop && settings().desktopControl) g.add('desktop')
  if (g.has('browser') || g.has('desktop')) g.add('person')
  if (!sandboxState().ok) g.delete('command')
  if (!hasBrowser()) g.delete('browser')
  const names = Object.entries(TOOLS)
    .filter(([n, d]) => g.has(d.group) || (full && n === 'run_command')) // which then needs no sandbox
    .map(([n]) => n)
  return mode === 'chat' ? names : [...names, ...connectedTools(context, MOST_TOOLS - names.length)]
}
const schemaOf = ({ full, tool }: ReturnType<typeof mcpTools>[number]) => ({
  type: 'function',
  function: { name: full, description: (tool.description ?? '').slice(0, 600), parameters: tool.inputSchema },
})
export function schemas(names: string[], full = false) {
  const ext = new Map(mcpTools().map(t => [t.full, t]))
  return names.map(name => {
    const d = TOOLS[name],
      connected = ext.get(name)
    if (connected) return schemaOf(connected)
    const parameters = { type: 'object', properties: d.params, required: d.required ?? [] }
    return { type: 'function', function: { name, description: (full && d.full) || d.description, parameters } }
  })
}
const CHANGES = ['write_file', 'edit_file'],
  FILES = [...CHANGES, 'read_file', 'list_files']
/** Where a file step goes with Full access. Everything after this uses the place found here, and no other. */
export const spotOf = (name: string, a: Args, place: Place): Spot | undefined =>
  place.full && FILES.includes(name) ? locate(place.folder, String(a.path ?? '')) : undefined

type Traits = { risky: boolean; outside: boolean; handover: boolean; host: boolean }
/**
 * Changing files needs a yes inside a project, because those are the user's real files. `host` tools act outside the
 * sandbox, as everything does that answers at an address on this computer. With `full` access commands and changes to
 * files do too, and so does looking at files that are `away` from the folder of the chat. The names of files are words of
 * strangers as well, in folders such as Downloads.
 */
export function traits(name: string, project = false, full = false, away = false): Traits {
  const d = Object.hasOwn(TOOLS, name) ? TOOLS[name] : undefined // other agents name their steps as they like
  if (d) {
    const changes = CHANGES.includes(name)
    return {
      risky: !!d.risky || (changes && (project || full)) || away,
      outside: !!d.outside || (full && name === 'list_files'),
      handover: name === 'hand_over',
      host: ['desktop', 'apps', 'system'].includes(d.group) || (full && (changes || name === 'run_command')) || away,
    }
  }
  const c = mcpTools().find(t => t.full === name)?.conn
  return {
    risky: true,
    outside: true,
    handover: false,
    host: !c || (c.kind === 'program' ? !c.sandbox : isHere(new URL(c.server ?? c.url))),
  }
}
type About = { label: string; value: string }[]
/** What a step will really do, worked out by the app and not taken from the model's words. */
export async function examine(
  name: string,
  a: Args,
  place: Place,
  spot?: Spot,
): Promise<{ about: About; target?: Target; app?: App; media?: string[] }> {
  const away = spot?.away ? [{ label: 'Place', value: "Outside this chat's folder" }] : []
  if (spot && !CHANGES.includes(name))
    return { about: [{ label: name === 'list_files' ? 'Folder' : 'File', value: spot.path }, ...away] }
  if (CHANGES.includes(name)) {
    const w = describeWrite(spot ? '/' : place.folder, spot?.path ?? String(a.path ?? ''))
    return {
      about: [
        { label: 'File', value: spot?.path ?? w.path },
        ...away,
        {
          label: 'Effect',
          value:
            name === 'edit_file'
              ? 'Changes part of this file'
              : w.exists
                ? 'Replaces the file that is there now'
                : 'Makes a new file',
        },
        ...(spot && !spot.away
          ? [{ label: 'For this reply', value: 'Covers only this folder, until the AI reads something new' }]
          : []),
      ],
    }
  }
  if (name === 'run_command')
    return {
      about: place.full
        ? [
            { label: 'Runs in', value: place.folder },
            { label: 'Can reach', value: 'All your files and programs, because Full access is on' },
          ]
        : [{ label: 'Runs in', value: place.id ? place.folder : 'The sandboxed workspace' }],
    }
  if (name === 'run_as_admin') {
    const files = checkAdmin(String(a.command ?? ''))
    return {
      about: [
        { label: 'Runs as', value: 'Administrator. It can change everything on this computer' },
        {
          label: 'Password',
          value: remembered()
            ? 'Not asked for now, because you gave it a short while ago'
            : 'Your system asks for it after you press Allow. Alcove never sees it',
        },
        ...(files.length ? [{ label: 'Take care', value: `Any program could change this: ${files.join(', ')}` }] : []),
        ...(runsFromWeb(String(a.command))
          ? [
              {
                label: 'Take care',
                value:
                  "This gets a script from the internet and runs it. Alcove can't show you what is in it. Only allow it if you trust the address.",
              },
            ]
          : []),
      ],
    }
  }
  if (name === 'browser_click' || name === 'browser_type') {
    const t = await browserTarget(a.control)
    return {
      target: t,
      about: [
        { label: name === 'browser_click' ? 'Clicks' : 'Types into', value: t.label },
        { label: 'On page', value: t.url },
        ...(t.link ? [{ label: 'Leads to', value: t.link }] : []),
      ],
    }
  }
  if (name === 'open_app') {
    const app = findApp(String(a.name ?? ''))
    return {
      app,
      about: [
        { label: 'App', value: app.name },
        { label: 'Starts', value: app.command.join(' ') },
      ],
    }
  }
  if (name === 'desktop_press')
    return { about: [{ label: 'Presses', value: String((await desktop('label', { element: a.element })).text) }] }
  if (name === 'desktop_click' || name === 'desktop_scroll')
    return {
      about: [{ label: 'At', value: 'The marked point in this picture of your screen' }],
      media: [shot(String((await desktop('peek', { x: a.x, y: a.y })).jpeg))],
    }
  return { about: aboutCall(name, a) }
}
/** A file the agent passes on to a connected service: one from the chat or the workspace, also with Full access. */
const openFor = (place: Place) => (name: string) => {
  try {
    return fs.readFileSync(mediaFile(name))
  } catch {
    /* not one from the chat */
  }
  const f = openInside(place.folder, name)
  try {
    if (f.size > 200_000_000) throw new Error(`"${name}" is too large to send.`)
    return fs.readFileSync(f.fd)
  } finally {
    fs.closeSync(f.fd)
  }
}
export async function runTool(name: string, args: Args, ctx: Ctx): Promise<Result> {
  const d = TOOLS[name]
  if (d?.group !== 'system' && traits(name, false, ctx.place.full, ctx.spot?.away).host) loosen()
  if (d) {
    for (const r of d.required ?? []) if (args[r] === undefined || args[r] === '') throw new Error(`"${r}" is missing.`)
    return d.run(args, ctx)
  }
  const r = await callMcp(name, args, ctx.signal, openFor(ctx.place))
  return { text: clip(r.text), media: r.media }
}
