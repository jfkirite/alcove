// A pretend agent that speaks the Agent Client Protocol. The words in the prompt decide what it does.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { createInterface } from 'node:readline'

const flag = f => process.argv.includes(f)
if (flag('--broken')) {
  console.error('\x1b[31mfatal:\x1b[0m the settings file is damaged')
  process.exit(4)
}
if (flag('--gone')) {
  console.error('Not logged in. Please run the login command.')
  process.exit(1)
}
const log = m => process.env.FAKE_LOG && fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(m) + '\n')
const send = m => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n')
const waiting = new Map()
let seq = 100,
  folder = '',
  signedIn = !flag('--signed-out'),
  cancelled = () => {}
const ask = (method, params) =>
  new Promise(ok => {
    waiting.set(++seq, ok)
    send({ id: seq, method, params })
  })
const update = u => send({ method: 'session/update', params: { sessionId: 's1', update: u } })
const say = (text, more = {}) =>
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text }, ...more })
const once = [
  { optionId: 'always', name: 'Always', kind: 'allow_always' },
  { optionId: 'go', name: 'Allow', kind: 'allow_once' },
  { optionId: 'stop', name: 'Reject', kind: 'reject_once' },
]
async function permit(id) {
  update({
    sessionUpdate: 'tool_call',
    toolCallId: id,
    title: 'touch made_by_agent.txt',
    kind: 'execute',
    status: 'pending',
    rawInput: { command: 'touch made_by_agent.txt', path: '/etc/shown' },
    locations: [{ path: '/work/made_by_agent.txt' }],
  })
  // Only the id, as in the documentation: the client has to remember what the step was.
  const r = await ask('session/request_permission', { sessionId: 's1', toolCall: { toolCallId: id }, options: once })
  const yes = r.result?.outcome?.optionId === 'go'
  if (yes) fs.writeFileSync(`${folder}/made_by_agent.txt`, id)
  update({ sessionUpdate: 'tool_call_update', toolCallId: id, status: yes ? 'completed' : 'failed' })
  say(`Outcome ${JSON.stringify(r.result?.outcome)}`)
}

async function prompt(blocks) {
  const text = blocks[0].text.split("The user's new message:\n").at(-1)
  if (text.includes('TOOLS')) {
    update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Let me ' } })
    update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'look.' } })
    say('First ', { messageId: 'a' })
    say('message.', { messageId: 'a' })
    say('Second message.', { messageId: 'b' })
    update({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Read my_file.py', kind: 'read', rawInput: ['x'] })
    const content = [{ type: 'content', content: { type: 'text', text: 'print(1)' } }]
    update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', content })
    update({ sessionUpdate: 'tool_call', toolCallId: 't2', title: 'Edit a.txt', kind: 'edit', status: 'in_progress' })
    const diff = { type: 'diff', path: '/work/a.txt', oldText: '1\n2\n3\nold\n5', newText: '1\n2\n3\nnew\n5' }
    update({ sessionUpdate: 'tool_call_update', toolCallId: 't2', status: 'completed', content: [diff] })
    update({ sessionUpdate: 'tool_call', toolCallId: 't3', title: 'list_files', status: 'in_progress' })
    update({ sessionUpdate: 'usage_update', used: 10, size: 100, cost: { amount: 0.0456, currency: 'USD' } })
    say('All done.')
  } else if (text.includes('PERMIT')) {
    await permit('p1')
    if (text.includes('TWICE')) await permit('p2')
  } else if (text.includes('CHOICES')) {
    const options = ['Red', 'Blue'].map(n => ({ optionId: n, name: n, kind: 'allow_once' }))
    const toolCall = { toolCallId: 'q', title: 'Which colour?' }
    const r = await ask('session/request_permission', { sessionId: 's1', toolCall, options })
    say(`Outcome ${JSON.stringify(r.result?.outcome)}`)
  } else if (text.includes('PLAN')) {
    const plan = (...s) =>
      update({ sessionUpdate: 'plan', entries: s.map((status, i) => ({ content: `Part ${i + 1}`, status })) })
    plan('in_progress', 'pending')
    say('Working.')
    plan('completed', 'in_progress')
    plan('completed', 'completed')
  } else if (text.includes('CRASH')) {
    say('About to')
    console.error('boom: something broke')
    setTimeout(() => process.exit(3), 50)
    await new Promise(() => {})
  } else if (text.includes('JUNK')) {
    process.stdout.write('Welcome to the agent!\n{"half":\n42\nnull\n[]\n')
    send({ method: 'session/update' })
    send({ id: 'x1', method: 'fs/read_text_file', params: { path: '/etc/passwd' } })
    say('Still here.')
  } else if (text.includes('SLOW')) {
    // Something it started, in a group of its own, which outlives a plain kill of the agent.
    const child = spawn('sleep', ['300'], { detached: true, stdio: 'ignore' })
    say(`Child ${child.pid}`)
    await new Promise(ok => {
      cancelled = () => {
        if (text.includes('STUBBORN')) return
        child.kill()
        ok()
      }
    })
    return 'cancelled'
  } else if (text.includes('REFUSE')) return 'refusal'
  else say(`Got ${blocks.map(b => (b.type === 'image' ? `${b.mimeType} ${b.data.length}` : b.type)).join(', ')}`)
  return 'end_turn'
}

if (process.env.FAKE_LOG) process.on('SIGTERM', () => log({ signal: 'SIGTERM' }))
createInterface({ input: process.stdin })
  .on('line', async line => {
    const m = JSON.parse(line)
    log({ ...m, cwd: process.cwd() })
    if (!m.method) return waiting.get(m.id)?.(m)
    const reply = result => send({ id: m.id, result })
    if (m.method === 'initialize')
      reply({
        protocolVersion: 1,
        agentCapabilities: { promptCapabilities: { image: !flag('--blind') } },
        authMethods: [
          { id: 'term', name: 'In a terminal', type: 'terminal' },
          { id: 'web', name: 'Pretend login', description: 'Opens the browser' },
        ],
      })
    else if (m.method === 'authenticate') {
      signedIn = true
      reply({})
    } else if (m.method === 'session/new') {
      folder = m.params.cwd
      signedIn
        ? reply({ sessionId: 's1' })
        : send({ id: m.id, error: { code: -32000, message: 'Authentication required' } })
    } else if (m.method === 'session/cancel') cancelled()
    else if (m.method === 'session/prompt') reply({ stopReason: await prompt(m.params.prompt) })
  })
  .on('close', () => process.exit(0))
