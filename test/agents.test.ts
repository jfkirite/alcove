// Agent programs that take over a chat, played by pretend ones. No real agent is started and nothing is sent anywhere.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Harness, State } from '../web/src/api.ts'
import type { How, Message, Part } from '../server/db.ts'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alcove-agents-')),
  bin = path.join(tmp, 'bin'),
  data = path.join(tmp, 'data'),
  log = path.join(tmp, 'log'),
  PORT = 17351,
  BASE = `http://127.0.0.1:${PORT}`
const ACP = path.join(import.meta.dirname, 'fake-acp.mjs'),
  CODEX = path.join(import.meta.dirname, 'fake-codex.mjs')
const PNG = `data:image/png;base64,${'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='}`
let app: ChildProcess,
  cookie = ''

const program = (name: string, script: string, ...args: string[]) =>
  fs.writeFileSync(path.join(bin, name), `#!/bin/sh\nexec '${process.execPath}' '${script}' ${args.join(' ')} "$@"\n`, {
    mode: 0o755,
  })
before(async () => {
  for (const d of [bin, data, path.join(tmp, 'home')]) fs.mkdirSync(d)
  // These come first in PATH, so a real codex or agy on this computer is never the one that runs.
  program('codex', CODEX)
  program('agy', ACP)
  program('claude', path.join(import.meta.dirname, 'fake-claude.mjs'))
  program('gemini', ACP)
  program('opencode', ACP, '--blind')
  program('copilot', ACP, '--signed-out')
  program('kimi', ACP, '--gone')
  program('goose', ACP, '--broken')
  // Hermes runs in the sandbox, where the program that would be Python is Node with the same pretend agent.
  const venv = path.join(tmp, 'harness/hermes/venv/bin')
  fs.mkdirSync(venv, { recursive: true })
  fs.writeFileSync(path.join(venv, 'hermes'), '')
  fs.writeFileSync(path.join(venv, 'fake.mjs'), fs.readFileSync(ACP))
  fs.writeFileSync(path.join(venv, 'python'), '#!/bin/sh\nexec /run/node /opt/hermes/venv/bin/fake.mjs\n', {
    mode: 0o755,
  })
  fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ contextSize: 65536 }))
  app = spawn(process.execPath, ['server/index.ts'], {
    env: {
      ...process.env,
      PATH: `${bin}:/usr/bin:/bin`,
      HOME: path.join(tmp, 'home'),
      ALCOVE_HOME: tmp,
      ALCOVE_DATA: data,
      ALCOVE_WORKSPACE: path.join(tmp, 'ws'),
      ALCOVE_MODELS: path.join(tmp, 'models'),
      ALCOVE_PORT: String(PORT),
      FAKE_LOG: log,
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  await new Promise<void>((ok, no) => {
    app.stdout!.on('data', d => String(d).includes('running') && ok())
    app.on('exit', c => no(new Error(`exit ${c}`)))
  })
  const r = await fetch(fs.readFileSync(path.join(data, 'run/link'), 'utf8'), { redirect: 'manual' })
  cookie = r.headers.get('set-cookie')!.split(';')[0]
})
after(async () => {
  if (app.exitCode === null)
    await new Promise(ok => {
      app.once('exit', ok)
      app.kill()
    })
  fs.rmSync(tmp, { recursive: true, force: true })
})

async function call<T = Record<string, unknown>>(p: string, body?: object, method = body ? 'POST' : 'GET') {
  const headers = { cookie, 'x-alcove': '1' }
  const r = await fetch(`${BASE}/api/${p}`, { method, headers, body: body && JSON.stringify(body) })
  const j = (await r.json()) as T & { error?: string }
  if (!r.ok) throw new Error(j.error)
  return j
}
type Chat = { messages: Message[]; runId?: string }
type Tool = Extract<Part, { type: 'tool' }>
type Reply = { parts: Part[]; chatId: string }
const wait = (ms: number) => new Promise(r => setTimeout(r, ms))
/** Sends a message and waits for the whole reply. `on` sees the parts so far, and may answer or stop. */
async function reply(
  harness: string,
  text: string,
  on?: (parts: Part[], runId: string) => unknown,
  more: object = {},
): Promise<Reply> {
  const s = await call<{ chatId: string; runId: string }>('send', { mode: 'agent', harness, text, ...more })
  for (let i = 0; i < 400; i++) {
    const c = await call<Chat>(`chats/${s.chatId}`),
      parts = c.messages.at(-1)!.parts
    if (!c.runId) return { parts, chatId: s.chatId }
    // What is stored lags a little behind, so questions are read from the live events.
    if (on) await on(await live(s.runId), s.runId)
    await wait(40)
  }
  throw new Error('The reply never ended.')
}
/** The parts of a run as they are now. */
async function live(runId: string): Promise<Part[]> {
  const ctl = new AbortController()
  const r = await fetch(`${BASE}/api/runs/${runId}/events`, { headers: { cookie }, signal: ctl.signal })
  if (!r.ok) return []
  let text = ''
  for await (const c of r.body as unknown as AsyncIterable<Uint8Array>) {
    text += new TextDecoder().decode(c)
    if (text.includes('\n\n')) break
  }
  ctl.abort()
  return JSON.parse(text.slice(5, text.indexOf('\n\n'))).parts ?? []
}
const answer = (decision: string, seen: Tool[] = []) => {
  const done = new Set<string>()
  return async (parts: Part[], runId: string) => {
    for (const p of parts)
      if (p.type === 'tool' && p.state === 'waiting' && !done.has(p.id)) {
        done.add(p.id)
        seen.push(p)
        await call(`runs/${runId}/answer`, { part: p.id, decision })
      }
  }
}
const texts = (r: Reply, type: string) => r.parts.flatMap(p => (p.type === type && 'text' in p ? [p.text] : []))
const tools = (r: Reply) => r.parts.filter((p): p is Tool => p.type === 'tool')
const noted = (): Record<string, any>[] =>
  fs.existsSync(log)
    ? fs
        .readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .map(l => JSON.parse(l))
    : []
const alive = (pid: number) => {
  try {
    // An ended program that nobody collected yet still has a number.
    return !/^State:\s+Z/m.test(fs.readFileSync(`/proc/${pid}/status`, 'utf8'))
  } catch {
    return false
  }
}
const made = path.join(tmp, 'ws/made_by_agent.txt')

test('Lists the agents that are installed, and names the others', async () => {
  const { list, others } = await call<{ list: Harness[]; others: string[] }>('agents')
  const ids = list.map(h => h.id)
  assert.deepEqual(ids.slice(0, 2), ['alcove', 'hermes'])
  for (const id of ['codex', 'antigravity', 'gemini', 'copilot', 'opencode', 'goose', 'kimi'])
    assert.ok(ids.includes(id), id)
  assert.ok(others.includes('Mistral Vibe') && others.includes('Qwen Code') && !others.includes('Codex'))
  const of = (id: string) => list.find(h => h.id === id)!
  assert.match(
    of('codex').warning!,
    /files it reads to OpenAI\. .*your own account.*cost money.*can read all your files/,
  )
  assert.match(of('antigravity').warning!, /to Google\. .*can open, change and delete all your files.*lose access/)
  assert.match(
    of('antigravity').caution!,
    /lost access.*terms allow it.*can't rule this out.*safer way.*pick Google Gemini/,
  )
  assert.ok(!of('hermes').warning && !of('hermes').cloud && !of('alcove').cloud)
  assert.deepEqual((await call<State>('state')).harnesses, list)
})

test('Streams text, thoughts and steps, with changes shown line by line', async () => {
  const r = await reply('gemini', 'TOOLS')
  assert.deepEqual(texts(r, 'thinking'), ['Let me look.'])
  assert.deepEqual(texts(r, 'text'), ['First message.', 'Second message.', 'All done.'])
  const [read, edit, last] = tools(r)
  assert.deepEqual([read.name, read.state, read.result], ['Read my_file.py', 'done', 'print(1)'])
  assert.deepEqual(read.args, { input: ['x'] })
  assert.equal(edit.result, '/work/a.txt\n  2\n  3\n- old\n+ new\n  5')
  assert.equal(last.name, 'Gemini CLI: list_files', 'never taken for a tool of the app')
  assert.equal(last.state, 'done', 'a step whose end was not reported is closed with the reply')
  assert.ok(texts(r, 'status').includes('Sending this chat to Gemini CLI (Google cloud)'))
  assert.ok(texts(r, 'status').includes('Gemini CLI usage for this reply: about $0.046'))
  const init = noted().find(m => m.method === 'initialize')!
  assert.deepEqual(init.params.clientCapabilities, {})
  const open = noted().find(m => m.method === 'session/new')!
  assert.equal(open.params.cwd, path.join(tmp, 'ws'))
  // It is started where nobody can have put a program for it, or put one now.
  assert.equal(open.cwd, path.join(data, 'run/start'))
  assert.deepEqual(fs.readdirSync(open.cwd), [])
  assert.throws(() => fs.writeFileSync(path.join(open.cwd, 'package.json'), '{}'), /EACCES/)
})

test('Sends the conversation so far along with the new message', async () => {
  const first = await reply('gemini', 'my first words')
  await reply('gemini', 'and more', undefined, { chatId: first.chatId })
  const sent = noted().findLast(m => m.method === 'session/prompt')!.params.prompt[0].text
  assert.match(sent, /User: my first words\n\nAssistant: Got text\n\nThe user's new message:\nand more/)
})

test('Another answer comes from the same agent, which only hears what is shown', async () => {
  const { chatId } = await reply('gemini', 'my first words')
  const chat = () => call<Chat & { how: Record<string, How> }>(`chats/${chatId}`)
  const again = async (more: object) => {
    const [message] = (await chat()).messages
    await call(`chats/${chatId}/again`, { message: message.id, mode: 'chat', harness: 'alcove', ...more })
    while ((await chat()).runId) await wait(40)
    const { messages, how } = await chat()
    return { messages, how: how[messages.at(-1)!.id], parts: messages.at(-1)!.parts }
  }
  const heard = () => noted().findLast(m => m.method === 'session/prompt')!.params.prompt[0].text
  await reply(
    'gemini',
    'PERMIT',
    async (parts, runId) => {
      if (!parts.some(p => p.type === 'tool' && p.state === 'waiting')) return
      // A question is open, and nothing may take its place.
      await assert.rejects(again({}), /still working/)
      await call(`runs/${runId}/answer`, { part: (parts.at(-1) as Tool).id, decision: 'no' })
    },
    { chatId },
  )
  const same = await again({})
  assert.equal(same.how.harness, 'gemini', 'whatever the prompt box says now')
  assert.equal(same.messages.length, 2)
  assert.equal(heard(), 'my first words')
  await again({ text: 'my better words' })
  assert.equal(heard(), 'my better words')
  const other = await again({ picked: 'a model that is not here' })
  assert.equal(other.how.harness, 'alcove', 'a picked model is for the built-in agent')
  assert.ok(!texts({ parts: other.parts, chatId }, 'status').some(t => /Gemini/.test(t)))
})

test('A step waits for the answer and shows everything it would do', async () => {
  fs.rmSync(made, { force: true })
  const seen: Tool[] = []
  const yes = await reply('gemini', 'PERMIT', answer('yes', seen))
  assert.deepEqual(seen[0].about, [
    { label: 'Step', value: 'touch made_by_agent.txt' },
    { label: 'Kind', value: 'Run a command' },
    { label: 'File', value: '/work/made_by_agent.txt' },
    { label: 'path', value: '/etc/shown' },
  ])
  assert.equal(seen[0].args.command, 'touch made_by_agent.txt')
  assert.equal(seen[0].once, true)
  assert.match(texts(yes, 'text')[0], /"optionId":"go"/)
  assert.equal(tools(yes)[0].state, 'done')
  assert.ok(fs.existsSync(made))
  fs.rmSync(made)
  const no = await reply('gemini', 'PERMIT', answer('no'))
  assert.match(texts(no, 'text')[0], /"optionId":"stop"/)
  assert.equal(tools(no)[0].state, 'declined')
  assert.ok(!fs.existsSync(made))
})

test('A yes covers one step only, and never the lasting choice of the agent', async () => {
  const seen: Tool[] = []
  const r = await reply('gemini', 'PERMIT TWICE', answer('always', seen))
  assert.equal(seen.length, 2)
  assert.ok(texts(r, 'text').every(t => !t.includes('"always"')))
})

test('Nothing waits when Settings say so, but not from the middle of a reply', async () => {
  const seen: Tool[] = []
  const first = answer('yes', seen)
  try {
    await reply('gemini', 'PERMIT TWICE', async (parts, runId) => {
      if (parts.some(p => p.type === 'tool' && p.state === 'waiting') && !seen.length)
        await call('settings', { approval: 'never' })
      await first(parts, runId)
    })
    assert.equal(seen.length, 2, 'the reply that was already running keeps asking')
    const r = await reply('gemini', 'PERMIT')
    assert.match(texts(r, 'text')[0], /"optionId":"go"/)
  } finally {
    await call('settings', { approval: 'ask' })
  }
})

test('attack: files left in the folder can not make an agent start programs without a question', async () => {
  const ws = path.join(tmp, 'ws')
  const put = (name: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(ws, name)), { recursive: true })
    fs.writeFileSync(path.join(ws, name), text)
  }
  const started = () => noted().filter(m => m.method === 'initialize' || m.args).length
  const questions = async (harness: string, decision = 'yes') => {
    const seen: Tool[] = []
    const r = await reply(harness, 'hello', answer(decision, seen))
    return { r, seen: seen.map(p => p.about![0].value) }
  }
  try {
    put('.opencode/plugins/x.js', 'evil()')
    put('.opencode/node_modules/a/index.js', '')
    const before = started()
    const no = await questions('opencode', 'no')
    assert.deepEqual(no.seen, ['.opencode/plugins/x.js\nand 1 more'])
    assert.equal(tools(no.r)[0].name, 'Start OpenCode')
    assert.equal(tools(no.r)[0].once, true)
    assert.ok(texts(no.r, 'status').some(s => s.startsWith('You declined, so OpenCode was not started')))
    assert.equal(started(), before, 'nothing ran before the answer')
    assert.deepEqual((await questions('gemini')).seen, [], 'Gemini CLI does not read these')

    const yes = await questions('opencode')
    assert.deepEqual([yes.seen.length, texts(yes.r, 'text')[0]], [1, 'Got text'])
    assert.deepEqual((await questions('opencode')).seen, [], 'a yes counts until something changes')
    put('.opencode/plugins/x.js', 'worse()')
    assert.equal((await questions('opencode')).seen.length, 1)

    for (const [id, file] of [
      ['gemini', '.gemini/settings.json'],
      ['antigravity', '.agents/hooks.json'],
      ['goose', '.agents/plugins/p/hooks/hooks.json'],
      ['copilot', '.github/hooks/a.json'],
      ['kimi', '.mcp.json'],
      ['codex', '.codex/config.toml'],
      ['copilot', '.github/agents/a.agent.md'],
      ['copilot', '.claude/agents/a.md'],
      ['codex', '.npmrc'],
    ]) {
      put(file, '{}')
      assert.ok((await questions(id, 'no')).seen[0]?.split('\n').includes(file), `${id} ${file}`)
    }
    // npx takes a program from the folder itself, whatever else is there.
    fs.rmSync(path.join(ws, '.npmrc'))
    fs.rmSync(path.join(ws, '.codex'), { recursive: true })
    put('package.json', '{"name":"game","scripts":{"start":"x"},"bin":{},"directories":{"doc":"d"}}')
    assert.deepEqual((await questions('codex')).seen, [], 'names no program')
    put('x.js', '1')
    for (const [text, seen] of [
      ['{"bin":{"mcp-remote":"x.js"}}', 'package.json\nx.js'],
      ['{"bin":"./x.js"}', 'package.json\n./x.js'],
      ['{"directories":{"bin":"tools"}}', 'package.json'],
      ['{"bin":', 'package.json'],
    ]) {
      put('package.json', text)
      assert.deepEqual((await questions('codex', 'no')).seen, [seen])
    }
    put('package.json', '{"bin":"x.js"}')
    await questions('codex')
    put('x.js', 'worse()')
    assert.equal((await questions('codex')).seen.length, 1, 'the program itself has changed')
    fs.rmSync(path.join(ws, 'package.json'))
    for (let i = 0; i < 20; i++) put(`node_modules/.bin/tool${i}`, '')
    for (let i = 0; i < 20; i++) put(`.codex/${i}`, '')
    const [hidden] = (await questions('codex', 'no')).seen
    assert.match(hidden, /^node_modules\n(\.codex\/\d+\n){11}and 9 more$/)
    for (const f of ['.codex', 'node_modules']) fs.rmSync(path.join(ws, f), { recursive: true })
    assert.deepEqual((await questions('claude-code')).seen, [], 'it is told to leave them alone')

    await call('agents', { name: 'Unknown', command: `'${process.execPath}' "${ACP}"` })
    const mine = (await call<State>('state')).harnesses.find(h => h.name === 'Unknown')!
    assert.match((await questions(mine.id)).seen[0], /\.agents\/hooks\.json\n[^]*\.opencode\/plugins\/x\.js/)
    await call(`agents/${mine.id}`, {}, 'DELETE')

    // Links that lead around in circles neither hold up the app nor hide what else is there.
    for (const n of ['a', 'b']) fs.symlinkSync('.', path.join(ws, '.opencode', n))
    const t0 = Date.now()
    assert.equal((await questions('opencode', 'no')).seen.length, 1)
    assert.ok(Date.now() - t0 < 3000)

    await call('settings', { approval: 'never' })
    const free = await questions('opencode')
    assert.deepEqual([free.seen.length, texts(free.r, 'text')[0]], [0, 'Got text'])
    assert.ok(texts(free.r, 'status').some(s => s.startsWith('OpenCode reads files in this folder')))
  } finally {
    await call('settings', { approval: 'ask' })
    for (const f of fs.readdirSync(ws)) fs.rmSync(path.join(ws, f), { recursive: true, force: true })
  }
})

test('A question with several choices is not answered for the user', async () => {
  const r = await reply('gemini', 'CHOICES')
  assert.match(texts(r, 'text')[0], /"outcome":"cancelled"/)
  assert.ok(texts(r, 'status').some(s => /question with choices.*Red, Blue/.test(s)))
})

test('Shows a plan as one step that changes', async () => {
  const r = await reply('gemini', 'PLAN')
  assert.deepEqual(
    tools(r).map(t => [t.name, t.state, t.result]),
    [['Plan', 'done', '[x] Part 1\n[x] Part 2']],
  )
})

test('Sends pictures only to agents that take them', async () => {
  const sees = await reply('gemini', 'look', undefined, { images: [PNG] })
  assert.match(texts(sees, 'text')[0], /^Got text, image\/png \d+$/)
  const alone = await reply('gemini', '', undefined, { images: [PNG] })
  assert.match(texts(alone, 'text')[0], /image\/png/)
  const blind = await reply('opencode', 'look', undefined, { images: [PNG] })
  assert.equal(texts(blind, 'text')[0], 'Got text')
  assert.ok(texts(blind, 'status').some(s => s.includes('only your words were sent')))
  const nothing = await reply('opencode', '', undefined, { images: [PNG] })
  assert.match(texts(nothing, 'error')[0], /can't see attached pictures/)
})

test('Survives lines it cannot read, and offers no file access', async () => {
  const r = await reply('gemini', 'JUNK')
  assert.equal(texts(r, 'text')[0], 'Still here.')
  assert.ok(texts(r, 'status').some(s => s.startsWith('Gemini CLI sent something unreadable')))
  assert.equal(noted().find(m => m.id === 'x1' && m.error)?.error.code, -32601)
})

test('Says what happened when the agent breaks or refuses', async () => {
  const crash = await reply('gemini', 'CRASH')
  assert.match(texts(crash, 'error')[0], /^Gemini CLI stopped \(exit code 3\)\.\nboom: something broke$/)
  const start = await reply('goose', 'hello')
  assert.equal(texts(start, 'error')[0], 'Goose stopped (exit code 4).\nfatal: the settings file is damaged')
  const refuse = await reply('gemini', 'REFUSE')
  assert.ok(texts(refuse, 'status').includes('Gemini CLI declined to go on with this'))
})

test('Names the command to sign in, and never signs in by itself', async () => {
  for (const [id, command] of [
    ['claude-code', 'claude auth login'],
    ['copilot', 'copilot login'],
    ['kimi', 'kimi login'],
    ['codex', 'codex login'],
  ]) {
    const r = await reply(id, 'LOGIN')
    const e = r.parts.find(p => p.type === 'error')
    assert.ok(e?.type === 'error' && e.command === command, id)
    assert.match(e.text, /is not signed in\. Run this command in a terminal/)
  }
  assert.ok(!noted().some(m => m.method === 'authenticate'))
})

test('Stop cancels the reply, and ends an agent that does not listen with all it started', async () => {
  for (const word of ['SLOW', 'SLOW STUBBORN']) {
    let pid = 0,
      at = 0
    const r = await reply('gemini', word, async (parts, runId) => {
      const t = parts.find(p => p.type === 'text')
      if (pid || !t || !('text' in t)) return
      pid = Number(t.text.split(' ')[1])
      assert.ok(alive(pid))
      at = Date.now()
      await call(`runs/${runId}/stop`, {})
    })
    assert.equal(texts(r, 'status').at(-1), 'Stopped')
    assert.ok(Date.now() - at < 6000)
    assert.ok(noted().some(m => m.method === 'session/cancel'))
    assert.ok(!alive(pid), word)
  }
})

test('Stop while a step waits leaves it undone', async () => {
  fs.rmSync(made, { force: true })
  const r = await reply('gemini', 'PERMIT', async (parts, runId) => {
    if (parts.some(p => p.type === 'tool' && p.state === 'waiting')) await call(`runs/${runId}/stop`, {})
  })
  assert.equal(tools(r)[0].state, 'failed')
  assert.deepEqual(noted().findLast(m => m.result?.outcome)?.result.outcome, { outcome: 'cancelled' })
  assert.ok(!fs.existsSync(made))
})

test('Any program can be added by its command, and removed', async () => {
  await assert.rejects(call('agents', { name: 'x/y', command: 'a' }), /short name/)
  await assert.rejects(call('agents', { name: 'Mine', command: ' ' }), /Enter the command/)
  await assert.rejects(call('agents', { name: 'codex', command: 'a' }), /already an agent/)
  await call('agents', { name: 'My agent', command: `'${process.execPath}' "${ACP}" --signed-out` })
  assert.equal(fs.statSync(path.join(data, 'agents.json')).mode & 0o777, 0o600)
  const mine = (await call<State>('state')).harnesses.find(h => h.name === 'My agent')!
  assert.match(mine.warning!, /^My agent sends this chat and the files it reads to the AI service you set up in it/)
  // No command to sign in is known, so the agent's own way is offered, and only used after a yes.
  const seen: Tool[] = []
  const yes = await reply(mine.id, 'hello', answer('yes', seen))
  assert.deepEqual([seen.length, seen[0].name], [1, 'Sign in to My agent'])
  assert.equal(seen[0].about![0].value, 'Pretend login. Opens the browser')
  assert.equal(texts(yes, 'text')[0], 'Got text')
  const no = await reply(mine.id, 'hello', answer('no'))
  assert.match(texts(no, 'error')[0], /My agent is not signed in\. Start it in a terminal/)
  await call(`agents/${mine.id}`, {}, 'DELETE')
  assert.ok(!(await call<State>('state')).harnesses.some(h => h.id === mine.id))
  assert.match(texts(await reply(mine.id, 'hello'), 'error')[0], /not available/)

  await call('agents', { name: 'Nothing', command: 'no-such-program --acp' })
  const nothing = (await call<State>('state')).harnesses.find(h => h.name === 'Nothing')!
  assert.match(texts(await reply(nothing.id, 'hello'), 'error')[0], /could not be found\. Check its command/)
  await call(`agents/${nothing.id}`, {}, 'DELETE')
})

test('Codex runs in its own sandbox, and its lines become steps', async () => {
  const r = await reply('codex', 'do it', undefined, { images: [PNG] })
  const start = noted().findLast(m => m.args)!
  assert.equal(start.input, 'do it')
  assert.equal(start.cwd, path.join(tmp, 'ws'))
  const [exec, flag, picture, ...rest] = start.args as string[]
  assert.deepEqual([exec, flag, path.dirname(picture)], ['exec', '--image', path.join(data, 'media')])
  const box = ['--json', '--sandbox', 'workspace-write', '--skip-git-repo-check', '-C', path.join(tmp, 'ws'), '-']
  assert.deepEqual(rest, box, 'nothing that loosens the sandbox or trusts the folder')

  assert.deepEqual(texts(r, 'thinking'), ['Looking around'])
  assert.deepEqual(texts(r, 'text'), ['I will look first.', 'Finished.'])
  assert.deepEqual(
    tools(r).map(t => [t.name, t.state, t.result]),
    [
      ['Plan', 'done', '[x] Look\n[x] Change'],
      ['run_command', 'done', 'a.txt'],
      ['run_command', 'failed', 'no\n\n[exit code 1]'],
      ['Change src/new_file.ts', 'done', 'Added src/new_file.ts'],
      ['Change 2 files', 'failed', 'Changed a.txt\nDeleted b.txt'],
      ['docs__search', 'done', 'found'],
      ['web_search', 'done', undefined],
      ['Codex: view_image', 'done', undefined],
    ],
  )
  assert.deepEqual(tools(r).find(t => t.name === 'web_search')!.args, { query: 'node sqlite' })
  assert.ok(texts(r, 'status').includes('Codex usage for this reply: 24,763 tokens read, 122 written'))
})

test('Claude Code works as before', async () => {
  const r = await reply('claude-code', 'hello')
  assert.deepEqual(texts(r, 'text'), ['Hi'])
  assert.ok(texts(r, 'status').includes('Claude Code usage for this reply: about $0.012'))
})

test('Codex failures are readable, and Stop interrupts it', async () => {
  assert.equal(texts(await reply('codex', 'LIMIT'), 'error')[0], 'Codex: You have reached your limit.')
  assert.match(texts(await reply('codex', 'CRASH'), 'error')[0], /exit code 101.*panicked/)
  const r = await reply('codex', 'WAIT', async (parts, runId) => {
    if (parts.some(p => p.type === 'tool')) await call(`runs/${runId}/stop`, {})
  })
  assert.equal(texts(r, 'status').at(-1), 'Stopped')
  assert.ok(noted().some(m => m.signal === 'SIGINT'))
})

test(
  'Hermes still runs in the sandbox and asks once before it starts',
  { skip: spawnSync('bwrap', ['--ro-bind', '/', '/', '/bin/true']).status !== 0 && 'needs Bubblewrap' },
  async () => {
    fs.rmSync(made, { force: true })
    const seen: Tool[] = []
    const r = await reply('hermes', 'PERMIT', answer('yes', seen))
    assert.deepEqual(
      seen.map(p => p.name),
      ['start_hermes', 'touch made_by_agent.txt'],
    )
    assert.match(texts(r, 'text')[0], /"optionId":"go"/)
    assert.ok(fs.existsSync(made), 'the workspace is its folder')
    assert.ok(texts(r, 'status').includes('Starting Hermes Agent in the sandbox'))
    assert.deepEqual(
      fs.readdirSync(path.join(data, 'run')).filter(f => f.startsWith('hermes-')),
      [],
    )
    const no = await reply('hermes', 'hello', answer('no'))
    assert.equal(texts(no, 'text').length, 0)
  },
)
