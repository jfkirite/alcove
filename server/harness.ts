// Other agent programs that can drive a chat instead of the built-in loop.
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { acp, asArgs, cut, ended, finish, kill, NotSignedIn, planner, signedOut, streamer, wordsOnly } from './acp.ts'
import type { ToolPart } from './acp.ts'
import { recordFiles } from './activity.ts'
import { loosen } from './admin.ts'
import { DATA, harnessDir, settings } from './config.ts'
import type { Message, Part } from './db.ts'
import { readInside } from './files.ts'
import type { Run } from './agent.ts'
import { mediaFile } from './media.ts'
import { findGit, sandboxedProgram, tidyGit } from './sandbox.ts'
import { claudePath, hermesReady, noSandbox, sandboxState, which } from './system.ts'
import { sockets } from './tools.ts'
import { undoable } from './undo.ts'

/** 'alcove' is the built-in agent. The others are named below, or were added by the user. */
export type HarnessId = string
type Harness = {
  id: HarnessId
  name: string
  about: string
  ready: boolean
  missing?: string
  /** Brings its own model, and sends the chat to the company behind it. */
  cloud: boolean
  /** What the user must know before a message goes to it. */
  warning?: string
  /** More to know before choosing it. */
  caution?: string
  /** Signs in inside the agent's own program. This app never sees or stores a sign-in. */
  signIn?: string
  /** How an agent the user added is started. */
  command?: string
}

const SERVICE = 'the AI service you set up in it'
const COST = 'It uses your own account there, which can cost money or use up your plan.'
const ANY_FILE =
  "It works in this chat's folder, but it can open, change and delete all your files. It decides itself what it asks you first."
const about = (to: string) => `Sends the chat and the files it reads to ${to}. ${COST}`
const warning = (name: string, to: string, how = ANY_FILE) =>
  `${name} sends this chat and the files it reads to ${to}. ${COST} ${how}`

type Known = { id: HarnessId; name: string; company?: string; start: [string, ...string[]]; signIn: string }
/** Agents with an ACP mode of their own. Start commands from their documentation, checked in December 2026. */
const KNOWN: Known[] = [
  { id: 'antigravity', name: 'Antigravity', company: 'Google', start: ['agy', 'acp'], signIn: 'agy' },
  { id: 'gemini', name: 'Gemini CLI', company: 'Google', start: ['gemini', '--acp'], signIn: 'gemini' },
  {
    id: 'copilot',
    name: 'GitHub Copilot CLI',
    company: 'GitHub',
    start: ['copilot', '--acp', '--stdio'],
    signIn: 'copilot login',
  },
  { id: 'opencode', name: 'OpenCode', start: ['opencode', 'acp'], signIn: 'opencode auth login' },
  { id: 'vibe', name: 'Mistral Vibe', company: 'Mistral', start: ['vibe-acp'], signIn: 'vibe --setup' },
  { id: 'qwen', name: 'Qwen Code', start: ['qwen', '--acp'], signIn: 'qwen' },
  { id: 'goose', name: 'Goose', start: ['goose', 'acp'], signIn: 'goose configure' },
  { id: 'kimi', name: 'Kimi', company: 'Moonshot AI', start: ['kimi', 'acp'], signIn: 'kimi login' },
]
// Section 6 of antigravity.google/terms allows it, and so does the FAQ. On discuss.ai.google.dev staff said in November
// 2026 that personal plans may not be used this way, and in December that they may, but without a guarantee (215057).
const GOOGLE =
  "Careful: some people lost access to Antigravity after using their personal Google subscription through another app. Google's terms allow it, but Google staff say they can't rule this out. The safer way to use Google's models here is a key: make one at Google AI Studio, then open Models, press Add a service and pick Google Gemini."
const CODEX =
  "It works without asking before each step. It can read all your files, but it can only change those in the chat's folder, in temporary folders and where you allowed it in Codex."

// Apps started from a menu often don't get the folders that a terminal looks in.
const FOLDERS = ['.local/bin', '.opencode/bin', '.npm-global/bin', '.bun/bin', '.cargo/bin'].map(d =>
  path.join(os.homedir(), d),
)
const find = (program: string) =>
  which(program) ||
  FOLDERS.map(d => path.join(d, program)).find(f => {
    try {
      fs.accessSync(f, fs.constants.X_OK)
      return true
    } catch {
      return false
    }
  }) ||
  ''
const env = () => ({ ...process.env, PATH: [process.env.PATH, ...FOLDERS].filter(Boolean).join(':') })

type Added = { id: string; name: string; command: string }
const FILE = path.join(DATA, 'agents.json')
let added: Added[] = []
try {
  added = JSON.parse(fs.readFileSync(FILE, 'utf8'))
} catch {
  /* none yet */
}
const save = (list: Added[]) => {
  fs.writeFileSync(FILE + '.tmp', JSON.stringify(list, null, 2), { mode: 0o600 })
  fs.renameSync(FILE + '.tmp', FILE)
  added = list
}
export function addAgent(b: Record<string, unknown>) {
  const name = String(b.name ?? '').trim(),
    command = String(b.command ?? '').trim()
  if (!/^[\w -]{1,40}$/.test(name))
    throw new Error(
      'Give the agent a short name with only letters from A to Z, numbers and spaces, no dots or other signs.',
    )
  if (!command || /[\r\n]/.test(command)) throw new Error('Enter the command that starts it, on one line.')
  const taken = [...harnesses(), ...KNOWN, { name: 'Claude Code' }, { name: 'Codex' }]
  if (taken.some(h => h.name.toLowerCase() === name.toLowerCase()))
    throw new Error(`There is already an agent called "${name}". Choose another name.`)
  save([...added, { id: randomUUID(), name, command }])
}
export const removeAgent = (id: string) => save(added.filter(a => a.id !== id))

/** Agents from other companies are only listed once their program is on this computer. */
export function harnesses(): Harness[] {
  const hermes = hermesReady(),
    box = sandboxState()
  const small = settings().contextSize < 64000
  const outside = (h: Omit<Harness, 'ready' | 'cloud'>): Harness => ({ ...h, ready: true, cloud: true })
  return [
    {
      id: 'alcove',
      name: 'Built-in agent',
      about: 'Part of this app. It works with the model you pick, and only it can use your connections.',
      ready: true,
      cloud: false,
    },
    {
      id: 'hermes',
      name: 'Hermes Agent',
      about:
        "Made by Nous Research, with its own memory and skills. It runs on this computer with a model on this computer, in a sandbox: a closed area where it only reaches the files in the chat's folder. It asks once before it starts, then runs ordinary commands without asking.",
      ready: hermes && !small && box.ok,
      cloud: false,
      missing: !box.ok
        ? noSandbox()
        : !hermes
          ? 'Hermes Agent is not installed yet. Open Setup to add it.'
          : small
            ? 'Hermes Agent has to read more at once. In Settings, set "Context size, in tokens" to at least 64000.'
            : undefined,
    },
    ...(claudePath()
      ? [
          outside({
            id: 'claude-code',
            name: 'Claude Code',
            about: about('Anthropic'),
            warning: warning(
              'Claude Code',
              'Anthropic',
              "It changes files in this chat's folder without asking. What else it may do is set in Claude Code itself.",
            ),
            signIn: 'claude auth login',
          }),
        ]
      : []),
    ...(find('codex')
      ? [
          outside({
            id: 'codex',
            name: 'Codex',
            about: `${about('OpenAI')} ${CODEX}`,
            warning: warning('Codex', 'OpenAI', CODEX),
            signIn: 'codex login',
          }),
        ]
      : []),
    ...KNOWN.filter(k => find(k.start[0])).map(k =>
      outside({
        id: k.id,
        name: k.name,
        about: `${about(k.company ?? SERVICE)} When it asks before a step, you answer here.`,
        warning:
          warning(k.name, k.company ?? SERVICE) +
          (k.id === 'antigravity'
            ? ' If you use a personal Google subscription, you could lose access to Antigravity. The Connections page says more.'
            : ''),
        caution: k.id === 'antigravity' ? GOOGLE : undefined,
        signIn: k.signIn,
      }),
    ),
    ...added.map(a =>
      outside({
        id: a.id,
        name: a.name,
        about: `Added by you. ${about(SERVICE)} When it asks before a step, you answer here.`,
        warning: warning(a.name, SERVICE),
        command: a.command,
      }),
    ),
  ]
}
/** For the page about agents: what is there, and what would appear by itself once installed. */
export const listAgents = () => {
  const list = harnesses()
  return {
    list,
    others: ['Claude Code', 'Codex', ...KNOWN.map(k => k.name)].filter(n => !list.some(h => h.name === n)),
  }
}

const transcript = (h: Message[]) => {
  const say = (m: Message) =>
    m.parts
      .map(p => (p.type === 'text' ? p.text : ''))
      .filter(Boolean)
      .join('\n')
  const last = say(h.at(-1)!) || 'See the attached picture.',
    before = h
      .slice(0, -1)
      .map(m => `${m.role === 'user' ? 'User' : 'Assistant'}: ${say(m)}`)
      .join('\n\n')
      .slice(-12_000)
  return before ? `Earlier in this conversation:\n${before}\n\nThe user's new message:\n${last}` : last
}

/** What an agent takes from the folder it works in that can make it start programs, or ask less. From the documentation
 *  of each, checked in December 2026. Claude Code is told to leave such files alone, and Hermes runs in the sandbox. */
const READS: Record<HarnessId, string[]> = {
  antigravity: ['.agents', '.gemini/config.json'],
  codex: ['.codex'],
  copilot: [
    '.mcp.json',
    ...['mcp.json', 'lsp.json', 'hooks', 'extensions', 'copilot', 'agents'].map(f => `.github/${f}`),
    ...['settings.json', 'settings.local.json', 'agents'].map(f => `.claude/${f}`),
  ],
  gemini: ['.gemini', '.env'],
  goose: ['.agents/plugins'],
  kimi: ['.kimi-code', '.mcp.json'],
  opencode: ['.opencode', 'opencode.json', 'opencode.jsonc'],
  qwen: ['.qwen', '.mcp.json', '.lsp.json', '.env'],
  vibe: ['.vibe'],
}
/** Many agents start their tools with npx or bun, which look here for settings and programs before anywhere else. */
const TOOLS = ['.npmrc', 'bunfig.toml', 'node_modules', 'node_modules/.bin']
/** npx also runs a program that package.json names. Most of these files name none. */
function named(folder: string): string[] {
  try {
    const { bin, directories } = JSON.parse(readInside(folder, 'package.json'))
    const files = [...(typeof bin === 'string' ? [bin] : Object.values(bin ?? {})), directories?.bin]
    const real = files.filter(f => f && typeof f === 'string')
    return real.length ? ['package.json', ...real] : []
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? [] : ['package.json'] // not readable here, but maybe there
  }
}
/**
 * Agents are started in this empty folder, because npx and many others run what they find where they start. Nothing can
 * be written there, so an agent that does not go to the chat's folder says so, and its files are not lost.
 */
const START = path.join(DATA, 'run', 'start')
const MOST = 20_000
/** The files in a folder that can make an agent start programs, and a mark that changes as soon as one of them does. */
function starters(folder: string, reads: string[]) {
  const files: string[] = [],
    hash = createHash('sha256').update(folder)
  let seen = 0
  const look = (name: string) => {
    if (++seen > MOST) return // links can lead around in circles
    let state = ''
    try {
      const f = path.join(folder, name),
        s = fs.statSync(f)
      // What programs are there is enough to know. All their files would be far too many.
      if (s.isDirectory() && name !== 'node_modules') {
        for (const n of fs.readdirSync(f).sort()) look(path.join(name, n))
        return
      }
      state = `${s.ino} ${s.size} ${s.ctimeMs}`
    } catch (e) {
      if (/^(ENOENT|ENOTDIR)$/.test((e as NodeJS.ErrnoException).code!)) return
    }
    files.push(name)
    hash.update(`\0${name}\0${state}`)
  }
  const own = named(folder)
  for (const name of new Set([...TOOLS, ...own.slice(0, 1), ...reads, ...own])) look(name)
  return { files, mark: seen > MOST ? '' : hash.digest('hex') } // no mark: too many to look at them all
}
const agreed = new Set<string>()
/**
 * An agent outside the sandbox can take settings from the folder that make it start programs at once, and any other
 * agent could have written them there. So the user is asked about them, again only once they have changed.
 */
async function mayStart(run: Run, { id, name }: Harness, reads: string[]): Promise<boolean> {
  for (;;) {
    const { files, mark } = starters(run.place.folder, reads)
    if (mark && (!files.length || agreed.has(id + mark))) return true
    const short = files.map(f => f.replace(/^node_modules\/.*/s, 'node_modules')),
      own = [...new Set(short)].filter(f => !f.includes('node_modules/')).slice(0, 12),
      more = short.filter(f => !own.includes(f)).length
    const rest = mark ? (more ? [`and ${more} more`] : []) : ['A very large number of files'],
      list = [...own.map(f => f.replaceAll('\n', ' ')), ...rest]
    if (run.mode() === 'never') {
      run.status(`${name} reads files in this folder that can start other programs: ${list.join(', ')}`)
      return true
    }
    const p = run.add<ToolPart>({
      type: 'tool',
      id: randomUUID(),
      name: `Start ${name}`,
      args: {},
      state: 'running',
      once: true,
      about: [
        { label: 'Found in this folder', value: list.join('\n') },
        {
          label: 'What can happen',
          value: `${name} and the tools it starts use these files. They can make it run other programs on your computer without asking you. Allow this only if you know these files.`,
        },
      ],
    })
    if ((await run.ask(p, 'approval')) === 'no') {
      run.status(`You declined, so ${name} was not started. To use it in this folder, allow these files or delete them`)
      return false
    }
    run.patch(p, { state: 'done' })
    if (!mark) return true // a change could go unnoticed, so it asks every time
    agreed.add(id + mark) // and looks again, because they could have changed while the question was open
  }
}

/** What these agents do in the folder of the chat can be undone together, because only they know their single steps. */
const watched = (run: Run, work: () => Promise<void>) =>
  undoable(run, run.place, { notes: ['agent'], say: t => t && run.status(t) }, work, (id, files) =>
    recordFiles(run, id, files, true),
  )

export async function runHarness(id: HarnessId, run: Run, history: Message[], model: string) {
  run.tainted = true
  const h = harnesses().find(x => x.id === id)!,
    asked = history.at(-1)!.parts,
    prompt = transcript(history)
  try {
    run.agent = h.name
    run.other = true
    if (id === 'hermes') return await hermes(run, asked, prompt, model)
    loosen() // the others have the user's own rights
    if (id === 'claude-code') return await watched(run, () => claudeCode(run, asked, prompt))
    // What an agent the user added reads is not known, so it could be any of them.
    if (!(await mayStart(run, h, READS[id] ?? Object.values(READS).flat()))) return
    if (id === 'codex') return await watched(run, () => codex(run, asked, prompt))
    const k = KNOWN.find(x => x.id === id)
    run.status(`Sending this chat to ${h.name} (${k?.company ? `${k.company} cloud` : SERVICE})`)
    const [command, ...args] = k
      ? [find(k.start[0]), ...k.start.slice(1)]
      : ['/usr/bin/bash', '-c', `exec ${h.command}`]
    fs.mkdirSync(START, { recursive: true, mode: 0o500 })
    const program = { name: h.name, command, args, cwd: run.place.folder, start: START, env: env() }
    await watched(run, () => acp(run, { ...program, asked, offerSignIn: !k }, prompt))
  } catch (e) {
    if (!(e instanceof NotSignedIn) || run.ctl.signal.aborted) throw e
    run.add({
      type: 'error',
      text: h.signIn
        ? `${h.name} is not signed in. Run this command in a terminal and sign in there. Then send your message again.`
        : `${h.name} is not signed in. Start it in a terminal and sign in there. Then send your message again.`,
      command: h.signIn,
    })
    run.status(`${h.name} said: ${cut(e.message, 400)}`)
  }
}

/** Hermes on the local model, in the sandbox. It is the only agent here whose changes to git are guarded. */
async function hermes(run: Run, asked: Part[], prompt: string, model: string) {
  wordsOnly(run, asked)
  if (settings().approval !== 'never') {
    const p = run.add<ToolPart>({
      type: 'tool',
      id: randomUUID(),
      name: 'start_hermes',
      args: {},
      state: 'running',
      about: [
        { label: 'Can change', value: run.place.id ? run.place.folder : 'The sandboxed workspace' },
        {
          label: 'Without asking again',
          value: 'Ordinary commands and scripts. It still asks before those it considers dangerous.',
        },
      ],
    })
    if ((await run.ask(p, 'approval')) === 'no') return
    run.patch(p, { state: 'done' })
  }
  const before = await findGit(run.place.folder)
  run.ctl.signal.throwIfAborted() // nothing below waits until Stop is being listened for
  const HERMES = path.join(harnessDir(), 'hermes')
  // Written outside the sandbox home, which the agent could have filled with links, and copied in from inside.
  const config = path.join(DATA, 'run', `hermes-${run.id}.yaml`)
  fs.writeFileSync(
    config,
    JSON.stringify(
      {
        model: {
          default: model || 'local',
          provider: 'custom',
          base_url: 'http://127.0.0.1:3129/v1',
          api_key: 'local',
          context_length: settings().contextSize,
        },
        approvals: { mode: 'manual' },
      },
      null,
      2,
    ),
    { mode: 0o600 },
  )
  run.status('Starting Hermes Agent in the sandbox')
  const p = sandboxedProgram(
    'rm -rf ~/.hermes/config.yaml; mkdir -p ~/.hermes && cp /run/hermes.yaml ~/.hermes/config.yaml && exec /opt/hermes/venv/bin/python -m acp_adapter',
    sockets.proxy,
    {
      git: before,
      workspace: run.place.folder,
      home: run.place.home,
      extra: [
        '--ro-bind',
        HERMES,
        '/opt/hermes',
        '--ro-bind',
        HERMES,
        HERMES,
        '--ro-bind',
        sockets.model,
        '/run/model.sock',
        '--ro-bind',
        config,
        '/run/hermes.yaml',
      ],
      env: { HERMES_HOME: '/home/agent/.hermes', NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' },
    },
  )
  const program = { name: 'Hermes Agent', command: p.command, args: p.args, cwd: '/workspace', boxed: true }
  try {
    await watched(run, () => acp(run, program, prompt))
  } finally {
    fs.rmSync(config, { force: true })
    const note = await tidyGit(run.place.folder, before, sockets.proxy)
    if (note) run.status(note.trim())
  }
}

/** Claude Code in print mode. It may edit files in the workspace; anything else it would ask about is refused. */
async function claudeCode(run: Run, asked: Part[], prompt: string) {
  wordsOnly(run, asked)
  run.status('Sending this chat to Claude Code (Anthropic cloud)')
  const child = spawn(
    claudePath(),
    [
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--permission-mode',
      'acceptEdits',
      '--strict-mcp-config',
      '--setting-sources',
      'user',
    ],
    { cwd: run.place.folder, stdio: ['pipe', 'pipe', 'pipe'], detached: true },
  )
  child.stdin.on('error', () => {})
  child.stdin.end(prompt)
  run.ctl.signal.addEventListener('abort', () => kill(-child.pid!, 'SIGTERM'), { once: true })
  let errors = '',
    signIn = ''
  child.stderr.on('data', b => {
    errors = (errors + b).slice(-2000)
  })
  const out = streamer(run),
    calls = new Map<string, ToolPart>()
  createInterface({ input: child.stdout }).on('line', line => {
    let m: Record<string, never> & {
      type: string
      event?: { delta?: { type: string; text?: string; thinking?: string } }
      message?: { content: unknown }
      is_error?: boolean
      result?: string
      total_cost_usd?: number
    }
    try {
      m = JSON.parse(line)
    } catch {
      return
    }
    if (!m || typeof m !== 'object') return
    const d = m.event?.delta
    if (d?.type === 'text_delta') out.push('text', d.text ?? '')
    else if (d?.type === 'thinking_delta') out.push('thinking', d.thinking ?? '')
    const blocks = (Array.isArray(m.message?.content) ? m.message.content : []) as {
      type: string
      id: string
      name: string
      input: Record<string, unknown>
      tool_use_id: string
      content: unknown
      is_error?: boolean
    }[]
    for (const b of blocks) {
      if (m.type === 'assistant' && b.type === 'tool_use') {
        out.cut()
        calls.set(
          b.id,
          run.add<ToolPart>({ type: 'tool', id: randomUUID(), name: b.name, args: b.input, state: 'running' }),
        )
      }
      if (m.type === 'user' && b.type === 'tool_result') {
        const t = calls.get(b.tool_use_id)
        if (t)
          run.patch(t, {
            state: b.is_error ? 'failed' : 'done',
            result: (typeof b.content === 'string'
              ? b.content
              : ((b.content as { text?: string }[]) ?? []).map(x => x.text ?? '').join('\n')
            ).slice(0, 9000),
          })
      }
    }
    if (m.type === 'result') {
      if (m.is_error && signedOut(m.result ?? '')) signIn = m.result!
      else if (m.is_error) run.add({ type: 'error', text: m.result ?? 'Claude Code reported a failure.' })
      if (m.total_cost_usd) run.status(`Claude Code usage for this reply: about $${m.total_cost_usd.toFixed(3)}`)
    }
  })
  const code = await ended(child)
  run.ctl.signal.throwIfAborted()
  if (signIn) throw new NotSignedIn(signIn)
  if (code && !run.parts.some(p => p.type === 'error'))
    throw new Error(`Claude Code stopped (exit code ${code}). ${errors}`)
}

type Item = {
  id: string
  type: string
  text?: string
  message?: string
  status?: string
  command?: string
  aggregated_output?: string
  exit_code?: number | null
  changes?: { path: string; kind: string }[]
  server?: string
  tool?: string
  name?: string
  arguments?: unknown
  result?: { content?: { type: string; text?: string }[] } | null
  error?: { message: string } | null
  query?: string
  action?: { url?: string }
  prompt?: string | null
  items?: { text: string; completed: boolean }[]
}
const CHANGED: Record<string, string> = { add: 'Added', update: 'Changed', delete: 'Deleted' }
/** The name, input and result to show for a step of Codex, or nothing for what is not a step. */
function stepOf(i: Item, folder: string): { name: string; args: Record<string, unknown>; result?: string } | undefined {
  switch (i.type) {
    case 'command_execution':
      return {
        name: 'run_command',
        args: { command: i.command ?? '' },
        result:
          i.status === 'declined'
            ? 'Codex did not allow this command.'
            : `${i.aggregated_output ?? ''}${i.exit_code ? `\n[exit code ${i.exit_code}]` : ''}`.trim(),
      }
    case 'file_change': {
      const files = (i.changes ?? []).map(c => ({ ...c, path: path.relative(folder, c.path) || c.path }))
      return {
        name: files.length === 1 ? `Change ${files[0].path}` : `Change ${files.length} files`,
        args: {},
        result: files.map(c => `${CHANGED[c.kind] ?? c.kind} ${c.path}`).join('\n'),
      }
    }
    case 'mcp_tool_call':
      return {
        name: `${i.server}__${i.tool}`,
        args: asArgs(i.arguments),
        result: i.error?.message ?? i.result?.content?.map(c => c.text ?? `[${c.type}]`).join('\n'),
      }
    case 'web_search':
      return { name: 'web_search', args: { query: i.query || i.action?.url || '' } }
    case 'collab_tool_call':
      return { name: `Helper: ${i.tool}`, args: i.prompt ? { task: i.prompt } : {} }
    case 'tool_call':
      return { name: `Codex: ${i.tool}`, args: {} }
  }
}
/** Some failures arrive as the raw answer of the service. */
const plainly = (text: string) => {
  try {
    const e = JSON.parse(text)
    return String(e.error?.message ?? e.message ?? text)
  } catch {
    return text
  }
}
/** Codex has no ACP mode. This mode prints one event per line, never asks, and keeps commands in its own sandbox.
 *  The events: codex-rs/exec/src/exec_events.rs in github.com/openai/codex, read at version 0.180.0. */
async function codex(run: Run, asked: Part[], prompt: string) {
  run.status('Sending this chat to Codex (OpenAI cloud)')
  const pictures = asked.flatMap(p => (p.type === 'image' ? ['--image', mediaFile(p.file)] : []))
  const child = spawn(
    find('codex'),
    [
      'exec',
      ...pictures,
      '--json',
      '--sandbox',
      'workspace-write',
      '--skip-git-repo-check',
      '-C',
      run.place.folder,
      '-', // the prompt comes over stdin, where other programs can't read it
    ],
    { cwd: run.place.folder, env: env(), stdio: ['pipe', 'pipe', 'pipe'], detached: true },
  )
  child.stdin.on('error', () => {})
  child.stdin.end(prompt)
  // Codex ends its running command by itself when it is interrupted.
  run.ctl.signal.addEventListener('abort', () => finish(child, () => kill(-child.pid!, 'SIGINT')), { once: true })
  let errors = '',
    failure = '',
    last = ''
  child.stderr.on('data', b => {
    errors = (errors + b).slice(-2000)
  })
  const plan = planner(run),
    parts = new Map<string, Part>()
  const show = (i: Item, over: boolean) => {
    if (i.type === 'agent_message' || i.type === 'reasoning') {
      const p = parts.get(i.id) ?? run.add({ type: i.type === 'reasoning' ? 'thinking' : 'text', text: '' })
      parts.set(i.id, p)
      // Thoughts are shown as plain text, so the marks around their headings would only be in the way.
      return run.patch(p, { text: i.type === 'reasoning' ? (i.text ?? '').replaceAll('**', '') : (i.text ?? '') })
    }
    if (i.type === 'todo_list')
      return plan((i.items ?? []).map(t => ({ text: t.text, state: t.completed ? 'done' : 'todo' })))
    if (i.type === 'error') return run.status(`Codex: ${plainly(i.message ?? '')}`)
    const s = stepOf(i, run.place.folder)
    if (!s) return
    const p = parts.get(i.id) ?? run.add<ToolPart>({ type: 'tool', id: randomUUID(), ...s, state: 'running' })
    parts.set(i.id, p)
    const bad = i.error || ['failed', 'declined', 'interrupted'].includes(i.status ?? '')
    run.patch(p, {
      name: s.name,
      args: s.args,
      ...(s.result ? { result: cut(s.result) } : {}),
      state: bad ? 'failed' : over ? 'done' : 'running',
    })
  }
  createInterface({ input: child.stdout }).on('line', line => {
    let m: {
      type: string
      item?: Item
      message?: string
      error?: { message: string }
      usage?: { input_tokens: number; output_tokens: number }
    }
    try {
      m = JSON.parse(line)
      if (m.item) show(m.item, m.type === 'item.completed')
    } catch {
      return
    }
    if (m?.type === 'turn.failed') failure = plainly(m.error?.message ?? 'The reply failed.')
    else if (m?.type === 'error' && m.message) {
      last = plainly(m.message)
      run.status(`Codex: ${last}`) // often only a retry
    } else if (m?.type === 'turn.completed' && m.usage)
      run.status(
        `Codex usage for this reply: ${m.usage.input_tokens.toLocaleString('en')} tokens read, ${m.usage.output_tokens.toLocaleString('en')} written`,
      )
  })
  const code = await ended(child).catch(e => {
    throw new Error(`Codex could not be started: ${(e as Error).message}`)
  })
  run.ctl.signal.throwIfAborted()
  if (code && !failure) failure = last || `It stopped (exit code ${code}). ${errors.trim()}`
  if (signedOut(failure)) throw new NotSignedIn(failure)
  if (failure) throw new Error(`Codex: ${failure}`)
  for (const p of run.parts) if (p.type === 'tool' && p.state === 'running') run.patch(p, { state: 'done' })
}
