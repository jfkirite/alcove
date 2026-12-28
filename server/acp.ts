// One client for every agent program that speaks the Agent Client Protocol over stdin and stdout.
// https://agentclientprotocol.com
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { createInterface } from 'node:readline'
import { stripVTControlCharacters } from 'node:util'
import type { Run } from './agent.ts'
import { settings, VERSION } from './config.ts'
import type { Part } from './db.ts'
import { imageDataUrl } from './media.ts'
import { LIMIT } from './spending.ts'
import { TOOLS } from './tools.ts'

export type ToolPart = Extract<Part, { type: 'tool' }>
type Data = Record<string, unknown>

/** The user has to sign in inside the agent's own program first. The message is what the agent said about it. */
export class NotSignedIn extends Error {}
const SIGNED_OUT =
  /authentication required|unauthori[sz]ed|invalid api key|not (logged|signed) in|(log|sign) ?in (again|first)|run [^.\n]{0,30}login/i
export const signedOut = (text: string) => SIGNED_OUT.test(text)

/** Puts streamed text and thoughts into parts, a new one whenever something else came in between. */
export function streamer(run: Run) {
  let cur: Extract<Part, { type: 'text' | 'thinking' }> | null = null
  return {
    push(type: 'text' | 'thinking', s: string) {
      if (cur?.type !== type || run.parts.at(-1) !== cur) cur = run.add({ type, text: '' })
      run.delta(cur, s)
    },
    cut() {
      cur = null
    },
  }
}
/** Shows an agent's to-do list as one step that changes along with it. */
export function planner(run: Run) {
  let part: ToolPart | undefined
  return (list: { text: string; state: 'todo' | 'now' | 'done' }[]) => {
    part ??= run.add<ToolPart>({ type: 'tool', id: randomUUID(), name: 'Plan', args: {}, state: 'running' })
    run.patch(part, {
      result: list.map(e => `${{ todo: '[ ]', now: '[>]', done: '[x]' }[e.state]} ${e.text}`).join('\n'),
      state: list.every(e => e.state === 'done') ? 'done' : 'running',
    })
  }
}
export const cut = (s: string, max = 9000) =>
  s.length > max ? `${s.slice(0, max)}\n[${s.length - max} more characters not shown]` : s
export const asArgs = (v: unknown): Data =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Data) : v === undefined || v === null ? {} : { input: v }

/** Waits for a program to end. Something it left running can keep its output open, so that is not waited for. */
export const ended = (c: ChildProcess) =>
  new Promise<number | null>((ok, no) => {
    c.once('error', no)
    c.once('close', code => ok(code))
    c.once('exit', code => setTimeout(() => ok(code), 1000))
  })
/** What a program started, also what left its process group. */
const below = (pid: number): number[] => {
  try {
    return fs
      .readdirSync(`/proc/${pid}/task`)
      .flatMap(t => fs.readFileSync(`/proc/${pid}/task/${t}/children`, 'utf8').split(' ').filter(Boolean))
      .flatMap(p => [Number(p), ...below(Number(p))])
  } catch {
    return []
  }
}
export const kill = (pid: number, signal: NodeJS.Signals) => {
  try {
    process.kill(pid, signal)
  } catch {
    /* gone */
  }
}
/** Lets a program end by itself after `ask`. If it does not, it is ended with everything it started. */
export function finish(child: ChildProcess, ask: () => void, wait = 2000) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  const hard = () => [...below(child.pid!), -child.pid!].forEach(p => kill(p, 'SIGKILL'))
  ask()
  const timers = [setTimeout(() => kill(-child.pid!, 'SIGTERM'), wait), setTimeout(hard, wait + 1000)]
  process.once('exit', hard) // quitting the app does not wait for the timers
  child.once('exit', () => {
    timers.forEach(clearTimeout)
    process.off('exit', hard)
  })
}

export function wordsOnly(run: Run, asked: Part[]) {
  if (!asked.some(p => p.type === 'image')) return
  if (!asked.some(p => p.type === 'text'))
    throw new Error("This agent can't see attached pictures. Use the built-in agent, or describe the picture in words.")
  run.status("This agent can't see attached pictures, so only your words were sent")
}

type Block = { type?: string; text?: string; uri?: string; resource?: { text?: string } } | undefined
const words = (c: Block): string =>
  c?.text ?? c?.resource?.text ?? (c?.type === 'resource_link' ? (c.uri ?? '') : c?.type ? `[${c.type}]` : '')
type Diff = { path: string; oldText?: string | null; newText: string }
/** The lines that change, with two lines around them. */
export function diff({ path, oldText, newText }: Diff): string {
  const a = oldText ? oldText.split('\n') : [],
    b = newText.split('\n')
  let from = 0,
    same = 0
  while (from < a.length && from < b.length && a[from] === b[from]) from++
  while (same < Math.min(a.length, b.length) - from && a.at(-1 - same) === b.at(-1 - same)) same++
  const mark = (sign: string, lines: string[]) => lines.map(l => `${sign} ${l}`)
  return [
    path,
    ...mark(' ', a.slice(Math.max(0, from - 2), from)),
    ...mark('-', a.slice(from, a.length - same)),
    ...mark('+', b.slice(from, b.length - same)),
    ...mark(' ', a.slice(a.length - same, a.length - same + 2)),
  ].join('\n')
}
const contentOf = (info: Data) =>
  (Array.isArray(info.content) ? info.content : [])
    .map(x => (x?.type === 'diff' ? diff(x) : x?.type === 'content' ? words(x.content) : ''))
    .filter(Boolean)
    .join('\n')

const KINDS: Record<string, string> = {
  read: 'Read files',
  edit: 'Change files',
  delete: 'Delete files',
  move: 'Move or rename files',
  search: 'Search',
  execute: 'Run a command',
  fetch: 'Get something from the internet',
  switch_mode: 'Change how it works',
}
/** Everything known about a step, in full, for the user to decide on. The title alone is only the agent's word for it. */
function facts(info: Data) {
  const args = asArgs(info.rawInput),
    kind = KINDS[String(info.kind)],
    content = contentOf(info)
  const paths = (Array.isArray(info.locations) ? info.locations : []).map(l => String(l?.path ?? '')).filter(Boolean)
  return [
    { label: 'Step', value: String(info.title ?? 'Not named by the agent') },
    ...(kind ? [{ label: 'Kind', value: kind }] : []),
    ...[...new Set(paths)].map(value => ({ label: 'File', value })),
    // The question leaves these names out of the input it shows, because the built-in tools explain them here.
    ...['path', 'control', 'element']
      .filter(k => k in args && !paths.includes(String(args[k])))
      .map(k => ({ label: k, value: typeof args[k] === 'string' ? args[k] : JSON.stringify(args[k]) })),
    ...(content ? [{ label: 'Details', value: cut(content, 6000) }] : []),
  ]
}

const WHY: Record<string, string> = {
  max_tokens: 'stopped because its reply got too long',
  max_turn_requests: 'stopped because it took too many steps',
  refusal: 'declined to go on with this',
  cancelled: 'stopped before it was done',
}

export type AcpProgram = {
  name: string
  command: string
  args: string[]
  /** The working folder, as the agent sees it. It gets it over the protocol, wherever it was started. */
  cwd: string
  /** Where an agent that does not run in the sandbox is started. */
  start?: string
  env?: NodeJS.ProcessEnv
  /** Runs in this app's sandbox, where everything ends at once and without harm. */
  boxed?: boolean
  /** The user's newest message, for its pictures. */
  asked?: Part[]
  /** There is no known command to sign in, so the ways the agent itself offers are used. */
  offerSignIn?: boolean
}

/** Runs one reply. Only the user's own answer in the app allows a step, unless Settings say that nothing waits. */
export async function acp(run: Run, o: AcpProgram, prompt: string) {
  const child = spawn(o.command, o.args, {
    cwd: o.start,
    env: o.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: true,
  })
  const out = streamer(run),
    plan = planner(run),
    calls = new Map<string, { info: Data; part: ToolPart }>(),
    waiting = new Map<number, { ok: (v: Data) => void; no: (e: Error) => void }>()
  let errors = '',
    seq = 0,
    session = '',
    message = '',
    cost = '',
    done = false,
    gone: Error | undefined
  const write = (m: object) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n')
  const call = (method: string, params: object) =>
    new Promise<Data>((ok, no) => {
      if (gone) return no(gone)
      const id = ++seq
      waiting.set(id, { ok, no })
      write({ id, method, params })
    })
  const stop = () => {
    if (o.boxed || !session) kill(-child.pid!, 'SIGKILL')
    else finish(child, () => write({ method: 'session/cancel', params: { sessionId: session } }))
  }
  run.ctl.signal.addEventListener('abort', stop, { once: true })

  child.stderr.on('data', b => {
    errors = (errors + b).slice(-3000)
  })
  child.stdin.on('error', () => {})
  const failed = (text: string) =>
    !o.boxed && signedOut(text) ? new NotSignedIn(text) : new Error(`${o.name}: ${text}`)

  const tool = (u: Data) => {
    const id = String(u.toolCallId),
      known = calls.get(id),
      info: Data = { ...known?.info }
    for (const [k, v] of Object.entries(u)) if (v !== null && v !== undefined) info[k] = v // left out means unchanged
    const title = String(info.title ?? info.kind ?? 'tool').slice(0, 120),
      // With the exact name of a tool of this app, it would be shown and trusted as that tool.
      name = Object.hasOwn(TOOLS, title) || title === LIMIT ? `${o.name}: ${title}` : title,
      args = asArgs(info.rawInput)
    if (known) {
      known.info = info
      if (known.part.name !== name || u.rawInput) run.patch(known.part, { name, args })
      return known
    }
    out.cut()
    const does = typeof info.kind === 'string' ? { does: info.kind } : {}
    const part = run.add<ToolPart>({ type: 'tool', id: randomUUID(), name, args, state: 'running', ...does })
    calls.set(id, { info, part })
    return calls.get(id)!
  }
  const update = (u: Data) => {
    const kind = u.sessionUpdate
    if (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk') {
      const text = words(u.content as Block)
      if (u.messageId && u.messageId !== message) out.cut()
      message = String(u.messageId ?? '')
      if (text) out.push(kind === 'agent_message_chunk' ? 'text' : 'thinking', text)
    } else if (kind === 'tool_call' || kind === 'tool_call_update') {
      const { info, part } = tool(u),
        raw = info.rawOutput,
        result = contentOf(info) || (typeof raw === 'string' ? raw : raw ? JSON.stringify(raw) : ''),
        state = { completed: 'done', failed: 'failed' }[String(u.status)]
      run.patch(part, {
        ...(result ? { result: cut(result) } : {}),
        ...(state && part.state !== 'declined' ? { state } : {}),
      })
    } else if (kind === 'plan')
      plan(
        (u.entries as { content: string; status: string }[]).map(e => ({
          text: e.content,
          state: e.status === 'completed' ? 'done' : e.status === 'in_progress' ? 'now' : 'todo',
        })),
      )
    else if (kind === 'usage_update' && u.cost) {
      const c = u.cost as { amount: number; currency: string }
      cost = c.currency === 'USD' ? `$${c.amount.toFixed(3)}` : `${c.amount} ${c.currency}`
    }
  }
  const permission = async (p: Data) => {
    const opts = (p.options as { optionId: string; name?: string; kind: string }[]) ?? [],
      { info, part } = tool((p.toolCall as Data) ?? {}),
      plain = opts.filter(x => x.kind === 'allow_once').length === 1 // anything else is a question with choices, which can't be answered with yes or no
    if (!plain)
      run.status(
        `${o.name} stopped at a question with choices, which can't be answered here: ${opts.map(x => x.name).join(', ')}. Say what you want in your next message.`,
      )
    let yes = plain && (o.boxed ? settings().approval : run.mode()) === 'never'
    if (plain && !yes) {
      if (!o.boxed) run.patch(part, { about: facts(info), once: true })
      yes = (await run.ask(part, 'approval')) !== 'no'
    }
    return opts.find(x => x.kind === (yes ? 'allow_once' : 'reject_once'))
  }
  const handle = async (line: string) => {
    let m: {
      id?: number
      method?: string
      params?: Data
      result?: Data
      error?: { message?: string; data?: { details?: string } }
    }
    try {
      m = JSON.parse(line)
    } catch {
      return // some programs print a greeting or a log line first
    }
    if (done || !m || typeof m !== 'object') return
    if (!m.method) {
      const w = waiting.get(m.id!)
      waiting.delete(m.id!)
      if (m.error) w?.no(failed([m.error.message, m.error.data?.details].filter(Boolean).join('. ')))
      else w?.ok(m.result ?? {})
      return
    }
    try {
      if (m.method === 'session/update') update(m.params!.update as Data)
      else if (m.method === 'session/request_permission') {
        const pick = await permission(m.params!)
        write({
          id: m.id,
          result: { outcome: pick ? { outcome: 'selected', optionId: pick.optionId } : { outcome: 'cancelled' } },
        })
      } else if (m.id !== undefined) write({ id: m.id, error: { code: -32601, message: 'Not supported' } })
    } catch (e) {
      // Stopped, or not understood. The agent waits for an answer either way.
      if (m.id !== undefined) write({ id: m.id, result: { outcome: { outcome: 'cancelled' } } })
      if (!run.ctl.signal.aborted) run.status(`${o.name} sent something unreadable: ${(e as Error).message}`)
    }
  }
  createInterface({ input: child.stdout }).on('line', line => void handle(line))

  const over = ended(child)
    .then(
      code => {
        const said = stripVTControlCharacters(errors).slice(-1200).trim()
        if (!o.boxed && signedOut(said)) return new NotSignedIn(said)
        return code === 127
          ? new Error(`${o.name} could not be found. Check its command in Connections.`)
          : new Error(`${o.name} stopped (exit code ${code ?? 'unknown'}).\n${said}`)
      },
      e => new Error(`${o.name} could not be started: ${(e as Error).message}`),
    )
    .then(e => {
      gone = e
      for (const w of waiting.values()) w.no(e)
    })

  const open = () => call('session/new', { cwd: o.cwd, mcpServers: [] })
  try {
    const late = setTimeout(
      () =>
        waiting.get(1)?.no(new Error(`${o.name} does not answer. Check that its command starts it as an ACP agent.`)),
      120_000,
    )
    const agent = (await call('initialize', {
      protocolVersion: 1,
      clientCapabilities: {}, // reading files or running commands for the agent is not offered
      clientInfo: { name: 'alcove', title: 'Alcove', version: VERSION },
    }).finally(() => clearTimeout(late))) as {
      protocolVersion?: number
      agentCapabilities?: { promptCapabilities?: { image?: boolean } }
      authMethods?: Method[]
    }
    if (agent.protocolVersion !== undefined && agent.protocolVersion !== 1)
      throw new Error(`${o.name} speaks another version of the Agent Client Protocol than this app. Update both.`)
    const s = await open().catch(async e => {
      if (!(e instanceof NotSignedIn && o.offerSignIn && (await signIn(run, o.name, agent.authMethods, call)))) throw e
      return open()
    })
    session = String(s.sessionId)
    run.ctl.signal.throwIfAborted()
    const pictures = (o.asked ?? []).flatMap(p => (p.type === 'image' ? [p.file] : [])),
      sees = agent.agentCapabilities?.promptCapabilities?.image === true
    if (!sees) wordsOnly(run, o.asked ?? [])
    const r = await call('session/prompt', {
      sessionId: session,
      prompt: [
        { type: 'text', text: prompt },
        ...(sees ? pictures : []).map(f => {
          const [head, data] = imageDataUrl(f).split(',')
          return { type: 'image', mimeType: head.slice(5, head.indexOf(';')), data }
        }),
      ],
    })
    run.ctl.signal.throwIfAborted()
    for (const p of run.parts) if (p.type === 'tool' && p.state === 'running') run.patch(p, { state: 'done' }) // the end of a step is not always reported
    if (cost) run.status(`${o.name} usage for this reply: about ${cost}`)
    const why = WHY[String(r.stopReason)]
    if (why) run.status(`${o.name} ${why}`)
  } finally {
    done = true
    run.ctl.signal.removeEventListener('abort', stop)
    if (o.boxed) {
      kill(-child.pid!, 'SIGKILL')
      await over
    } else finish(child, () => child.stdin.end())
  }
}

type Method = { id: string; name?: string; description?: string | null; type?: string }
/** Asks which of the agent's own ways to sign in to use. The agent opens it itself, and nothing of it passes through here. */
async function signIn(
  run: Run,
  name: string,
  methods: Method[] | undefined,
  call: (method: string, params: object) => Promise<Data>,
): Promise<boolean> {
  for (const m of (methods ?? []).filter(m => (m.type ?? 'agent') === 'agent')) {
    const part = run.add<ToolPart>({
      type: 'tool',
      id: randomUUID(),
      name: `Sign in to ${name}`,
      args: {},
      state: 'running',
      once: true,
      about: [
        { label: 'With', value: [m.name ?? m.id, m.description].filter(Boolean).join('. ') },
        {
          label: 'Where',
          value: `${name} opens it itself, usually in your browser. This app never sees your sign-in.`,
        },
      ],
    })
    if ((await run.ask(part, 'approval')) === 'no') continue
    run.patch(part, { progress: 'Waiting until you have signed in' })
    await call('authenticate', { methodId: m.id })
    run.patch(part, { state: 'done', progress: undefined })
    return true
  }
  return false
}
