// Other agent programs that can drive a chat instead of the built-in loop.
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { DATA, harnessDir, settings } from './config.ts'
import type { Message, Part } from './db.ts'
import type { Run } from './agent.ts'
import { findGit, sandboxedProgram, tidyGit } from './sandbox.ts'
import { claudePath, hermesReady, sandboxState } from './system.ts'
import { sockets } from './tools.ts'

export type HarnessId = 'alcove' | 'hermes' | 'claude-code'
type ToolPart = Extract<Part, { type: 'tool' }>

export function harnesses(): {
  id: HarnessId
  name: string
  about: string
  ready: boolean
  missing?: string
  cloud: boolean
}[] {
  const hermes = hermesReady(),
    claude = !!claudePath()
  const box = sandboxState()
  const small = settings().contextSize < 64000
  return [
    {
      id: 'alcove',
      name: 'Built-in agent',
      about: 'Runs on this computer with every tool in this app.',
      ready: true,
      cloud: false,
    },
    {
      id: 'hermes',
      name: 'Hermes Agent',
      about:
        "Nous Research's agent with its own memory and skills. Runs here, in the sandbox, on your local model. It asks once before it starts, then runs ordinary commands without asking.",
      ready: hermes && !small && box.ok,
      cloud: false,
      missing: !box.ok
        ? box.reason
        : !hermes
          ? 'Hermes Agent is not installed yet. Open Setup to add it.'
          : small
            ? 'Hermes Agent needs a context size of at least 64,000. Raise it in Settings.'
            : undefined,
    },
    {
      id: 'claude-code',
      name: 'Claude Code',
      about: 'Sends this chat and the workspace files it reads to Anthropic, using your own account and its usage.',
      ready: claude,
      cloud: true,
      missing: claude ? undefined : 'Claude Code is not installed as a command on this computer.',
    },
  ]
}

const transcript = (h: Message[]) => {
  const say = (m: Message) =>
    m.parts
      .map(p => (p.type === 'text' ? p.text : ''))
      .filter(Boolean)
      .join('\n')
  const last = say(h.at(-1)!),
    before = h
      .slice(0, -1)
      .map(m => `${m.role === 'user' ? 'User' : 'Assistant'}: ${say(m)}`)
      .join('\n\n')
      .slice(-12_000)
  return before ? `Earlier in this conversation:\n${before}\n\nThe user's new message:\n${last}` : last
}
export async function runHarness(id: HarnessId, run: Run, history: Message[], model: string) {
  run.tainted = true
  const asked = history.at(-1)!.parts
  if (asked.some(p => p.type === 'image')) {
    if (!asked.some(p => p.type === 'text'))
      throw new Error(
        "This agent can't see attached pictures. Use the built-in agent, or describe the picture in words.",
      )
    run.status("This agent can't see attached pictures, so only your words were sent")
  }
  if (id === 'hermes' && settings().approval !== 'never') {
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
  return id === 'hermes' ? hermes(run, transcript(history), model) : claudeCode(run, transcript(history))
}

function streamer(run: Run) {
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
const ended = (c: ChildProcess) =>
  new Promise<number | null>((ok, no) => {
    c.once('error', no)
    c.once('close', code => ok(code))
  })

/** Hermes speaks the Agent Client Protocol over stdin and stdout. */
async function hermes(run: Run, prompt: string, model: string) {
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
  const child = spawn(p.command, p.args, { stdio: ['pipe', 'pipe', 'pipe'], detached: true })
  const kill = () => {
    try {
      process.kill(-child.pid!, 'SIGKILL')
    } catch {
      /* gone */
    }
  }
  run.ctl.signal.addEventListener('abort', kill, { once: true })
  let errors = ''
  child.stderr.on('data', b => {
    errors = (errors + b).slice(-3000)
  })
  child.stdin.on('error', () => {})
  const out = streamer(run),
    calls = new Map<string, ToolPart>(),
    waiting = new Map<number, { ok: (v: Record<string, unknown>) => void; no: (e: Error) => void }>()
  let seq = 0
  const write = (m: object) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n')
  const call = (method: string, params: object) =>
    new Promise<Record<string, unknown>>((ok, no) => {
      const id = ++seq
      waiting.set(id, { ok, no })
      write({ id, method, params })
    })
  const words = (c: unknown): string =>
    (Array.isArray(c) ? c : [])
      .map(x => x?.content?.text ?? (x?.type === 'diff' ? `${x.path}\n${x.newText}` : ''))
      .join('\n')
  const tool = (u: Record<string, unknown>): ToolPart => {
    const id = String(u.toolCallId)
    let t = calls.get(id)
    if (!t) {
      out.cut()
      t = run.add<ToolPart>({
        type: 'tool',
        id: randomUUID(),
        name: String(u.title ?? u.kind ?? 'tool').slice(0, 120),
        args: (u.rawInput as Record<string, unknown>) ?? {},
        state: 'running',
      })
      calls.set(id, t)
    }
    return t
  }
  createInterface({ input: child.stdout }).on(
    'line',
    line =>
      void handle(line).catch(e => {
        if (!run.ctl.signal.aborted) run.status(`Hermes Agent sent something unreadable: ${(e as Error).message}`)
      }),
  )
  const handle = async (line: string) => {
    let m: {
      id?: number
      method?: string
      params?: Record<string, unknown>
      result?: Record<string, unknown>
      error?: { message: string }
    }
    try {
      m = JSON.parse(line)
    } catch {
      return
    }
    if (!m || typeof m !== 'object') return
    if (!m.method) {
      const w = waiting.get(m.id!)
      waiting.delete(m.id!)
      if (m.error) w?.no(new Error(`Hermes Agent: ${m.error.message}`))
      else w?.ok(m.result ?? {})
      return
    }
    if (m.method === 'session/update') {
      const u = m.params!.update as Record<string, unknown>,
        kind = u.sessionUpdate
      if (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk')
        out.push(
          kind === 'agent_message_chunk' ? 'text' : 'thinking',
          String((u.content as { text?: string })?.text ?? ''),
        )
      else if (kind === 'tool_call' || kind === 'tool_call_update') {
        const t = tool(u),
          s = words(u.content) || (u.rawOutput ? JSON.stringify(u.rawOutput) : '')
        run.patch(t, {
          ...(s ? { result: s.slice(0, 9000) } : {}),
          ...(u.status === 'completed' ? { state: 'done' } : u.status === 'failed' ? { state: 'failed' } : {}),
        })
      }
    } else if (m.method === 'session/request_permission') {
      const opts = (m.params!.options as { optionId: string; kind: string }[]) ?? [],
        t = tool((m.params!.toolCall as Record<string, unknown>) ?? {})
      const plain = opts.filter(x => x.kind === 'allow_once').length === 1 // anything else is a question with choices, which can't be answered with yes or no
      const yes = (plain && settings().approval === 'never') || (plain && (await run.ask(t, 'approval')) !== 'no')
      const o = opts.find(x => x.kind === (yes ? 'allow_once' : 'reject_once'))
      write({
        id: m.id,
        result: { outcome: o ? { outcome: 'selected', optionId: o.optionId } : { outcome: 'cancelled' } },
      })
    } else if (m.id !== undefined) write({ id: m.id, error: { code: -32601, message: 'Not supported' } })
  }
  const over = ended(child).then(
    code => {
      for (const w of waiting.values())
        w.no(new Error(`Hermes Agent stopped (exit code ${code}).\n${errors.slice(-1200)}`))
    },
    e => {
      for (const w of waiting.values()) w.no(e)
    },
  )
  try {
    await call('initialize', { protocolVersion: 1, clientCapabilities: {} })
    const s = await call('session/new', { cwd: '/workspace', mcpServers: [] })
    await call('session/prompt', { sessionId: s.sessionId, prompt: [{ type: 'text', text: prompt }] })
    for (const t of calls.values()) if (t.state === 'running') run.patch(t, { state: 'done' }) // Hermes does not always report the end of a step
  } finally {
    kill()
    await over
    run.ctl.signal.removeEventListener('abort', kill)
    fs.rmSync(config, { force: true })
    const note = await tidyGit(run.place.folder, before, sockets.proxy)
    if (note) run.status(note.trim())
  }
}

/** Claude Code in print mode. It may edit files in the workspace; anything else it would ask about is refused. */
async function claudeCode(run: Run, prompt: string) {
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
  const kill = () => {
    try {
      process.kill(-child.pid!, 'SIGTERM')
    } catch {
      /* gone */
    }
  }
  run.ctl.signal.addEventListener('abort', kill, { once: true })
  let errors = ''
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
      if (m.is_error) run.add({ type: 'error', text: m.result ?? 'Claude Code reported a failure.' })
      if (m.total_cost_usd) run.status(`Claude Code usage for this reply: about $${m.total_cost_usd.toFixed(3)}`)
    }
  })
  const code = await ended(child)
  run.ctl.signal.throwIfAborted()
  if (code && !run.parts.some(p => p.type === 'error'))
    throw new Error(`Claude Code stopped (exit code ${code}). ${errors}`)
}
