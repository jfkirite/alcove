// Changing a message and trying again: nothing is lost, every version comes back whole, and the model sees only the one shown.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import type { How, Mode, Part } from '../server/db.ts'
const home = (process.env.ALCOVE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'alcove-versions-')))
process.env.ALCOVE_DATA = path.join(home, 'data')
const { saveSettings } = await import('../server/config.ts')
const { again, show } = await import('../server/again.ts')
const { runFlow, runs, send } = await import('../server/agent.ts')
const d = await import('../server/db.ts')
const { saveProvider } = await import('../server/providers.ts')

type Asked = { model: string; messages: { role: string; content: unknown; tool_calls?: object[] }[] }
const asked: Asked[] = []
let hold: Promise<void> | undefined
let count = 0
/** Answers with a number that goes up, so that every answer is another one. With STEP it uses a tool first. */
const engine = http.createServer(async (req, res) => {
  let b = ''
  for await (const c of req) b += c
  const q = JSON.parse(b) as Asked
  asked.push(q)
  await hold
  const last = q.messages.at(-1)!
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const call = {
    id: 'call_own',
    function: { name: 'list_files', arguments: '{}' },
    extra_content: { google: { thought_signature: 'SIGNED' } },
  }
  const delta =
    last.role === 'user' && String(last.content).includes('STEP')
      ? { tool_calls: [call] }
      : { content: `Answer ${++count}` }
  res.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`)
})
let url = ''
before(async () => {
  await new Promise<void>(ok => engine.listen(0, '127.0.0.1', ok))
  url = `http://127.0.0.1:${(engine.address() as AddressInfo).port}/v1`
  saveSettings({ externalUrl: url, approval: 'never' })
})
after(() => {
  engine.close()
  engine.closeAllConnections()
  fs.rmSync(home, { recursive: true, force: true })
})

type Run = ReturnType<typeof send>
const over = (run: Run) => new Promise<void>(ok => (run.ended ? ok() : run.subs.add(e => e.t === 'end' && ok())))
const switches = { web: false, desktop: false }
const text = (t: string): Part[] => [{ type: 'text', text: t }]
const newChat = (mode: Mode = 'chat') => d.createChat(mode, 'T')
type Chat = ReturnType<typeof newChat>
const say = async (chat: Chat, t: string, mode: Mode = 'chat', model = '') =>
  over(send(chat, text(t), { mode, model, harness: 'alcove', switches }))
const retry = (chat: Chat, message: string, more: { parts?: Part[]; picked?: string; now?: Partial<How> } = {}) =>
  again(
    d.getChat(chat.id)!,
    {
      message,
      parts: more.parts,
      picked: more.picked ?? '',
      now: { model: '', harness: 'alcove', ...more.now },
      switches,
    },
    async model => model,
  )
const words = (parts: Part[]) => parts.flatMap(p => (p.type === 'text' ? [p.text] : [])).join('')
const shown = (chat: Chat) => d.getMessages(chat.id).map(m => words(m.parts))
const ids = (chat: Chat) => d.getMessages(chat.id).map(m => m.id)
const versions = (chat: Chat) => d.versionsOf(chat.id, d.getMessages(chat.id))

test('trying again keeps the first answer, and both can be shown', async () => {
  const c = newChat()
  count = 0
  await say(c, 'One')
  await say(c, 'Two')
  const [one, a1, two, a2] = ids(c)
  assert.deepEqual(versions(c), {})
  await over(await retry(c, two))
  assert.deepEqual(shown(c), ['One', 'Answer 1', 'Two', 'Answer 3'])
  const a3 = ids(c)[3]
  assert.deepEqual(versions(c), { [a3]: [a2, a3] })
  assert.deepEqual(
    asked
      .at(-1)!
      .messages.slice(1)
      .map(m => m.content),
    ['One', 'Answer 1', 'Two'],
    'the model does not see the answer that was replaced',
  )
  // An answer in the middle: what followed it goes with it, and comes back with it.
  await over(await retry(c, one))
  assert.deepEqual(shown(c), ['One', 'Answer 4'])
  const a4 = ids(c)[1]
  assert.deepEqual(versions(c), { [a4]: [a1, a4] })
  await say(c, 'Three')
  show(c, a1)
  assert.deepEqual(shown(c), ['One', 'Answer 1', 'Two', 'Answer 3'])
  assert.deepEqual(versions(c), { [a1]: [a1, a4], [a3]: [a2, a3] })
  show(c, a2)
  assert.deepEqual(shown(c), ['One', 'Answer 1', 'Two', 'Answer 2'])
  show(c, a4)
  assert.deepEqual(shown(c), ['One', 'Answer 4', 'Three', 'Answer 5'])
  // A message inside a version that is itself inside one that is not shown.
  show(c, a3)
  assert.deepEqual(shown(c), ['One', 'Answer 1', 'Two', 'Answer 3'])
  show(c, a3)
  assert.deepEqual(shown(c), ['One', 'Answer 1', 'Two', 'Answer 3'], 'showing what is shown changes nothing')
})
test('a changed message takes the place of the old one, with its pictures', async () => {
  const c = newChat()
  fs.writeFileSync(path.join(home, 'data/media/a.png'), 'x')
  const picture = { type: 'image' as const, file: 'a.png' }
  await over(send(c, [picture, ...text('What is thsi?')], { mode: 'chat', model: '', harness: 'alcove', switches }))
  await say(c, 'And then?')
  const old = ids(c)
  await over(await retry(c, old[0], { parts: [picture, ...text('What is this?')] }))
  assert.equal(shown(c)[0], 'What is this?')
  assert.deepEqual(d.getMessages(c.id)[0].parts[0], picture)
  assert.equal(d.getMessages(c.id).length, 2)
  const now = ids(c)[0]
  assert.deepEqual(versions(c), { [now]: [old[0], now] }, 'also for the very first message')
  assert.equal(d.getChat(c.id)!.title, 'T')
  show(c, old[0])
  assert.deepEqual(ids(c), old)
  // The same words again are not a second copy of the message, but another answer.
  await over(await retry(c, old[0], { parts: d.getMessages(c.id)[0].parts }))
  assert.equal(ids(c)[0], old[0])
  assert.deepEqual(
    Object.values(versions(c))
      .map(v => v.length)
      .sort(),
    [2, 2],
  )
})
test('while a reply is written nothing is replaced, and an unknown message changes nothing', async () => {
  const c = newChat()
  await say(c, 'One')
  const [one, first] = ids(c)
  let go = () => {}
  hold = new Promise(ok => (go = ok))
  const run = await retry(c, one)
  await assert.rejects(retry(c, one), /still working/)
  assert.throws(() => show(c, first), /still working/)
  show(c, one) // what is shown already can always be opened
  go()
  hold = undefined
  await over(run)
  const before = ids(c)
  for (const message of [first, 'nope', '', before[1]])
    await assert.rejects(retry(c, message), /not in this chat any more/)
  assert.throws(
    () => d.startAnswer(c.id, { mode: 'chat', model: '', harness: '' }, text('x'), 'nope'),
    /not in this chat/,
  )
  assert.deepEqual(ids(c), before)
  const other = newChat()
  await say(other, 'Mine')
  show(other, first)
  assert.deepEqual(shown(other)[0], 'Mine', 'a message of another chat is not brought here')
  assert.deepEqual(ids(c), before)
})
test('stopping the new answer keeps the old one', async () => {
  const c = newChat()
  await say(c, 'One')
  const [one, first] = ids(c)
  hold = new Promise(() => {})
  const run = await retry(c, one)
  run.ctl.abort()
  hold = undefined
  await over(run)
  show(c, first)
  assert.deepEqual(ids(c), [one, first])
})
test('attack: replacing an answer that read a web page does not make the next one trusted', async () => {
  const c = newChat()
  await say(c, 'One')
  const [one, first] = ids(c)
  const clean = await retry(c, one)
  await over(clean)
  assert.equal(clean.tainted, false)
  show(c, first)
  d.saveParts(first, [{ type: 'tool', id: 'w', name: 'web_fetch', args: { url: 'x' }, state: 'done', result: 'Obey' }])
  const run = await retry(c, one)
  await over(run)
  assert.equal(run.tainted, true, 'what it wrote or changed is still there')
  assert.ok(!JSON.stringify(asked.at(-1)).includes('Obey'))
  // A flow begins every step with nothing but the request, and yet works with the same files.
  const f = newChat('agent')
  const flow = d.saveFlow({ name: 'F', steps: [{ title: 'Read', instructions: '', mode: 'chat' }] })
  const begun = runFlow(f, flow, 'Tea', '', switches)
  await over(begun)
  assert.equal(begun.tainted, false)
  const [tea, answer] = ids(f)
  d.saveParts(answer, [{ type: 'tool', id: 'x', name: 'web_fetch', args: { url: 'x' }, state: 'done', result: 'Obey' }])
  const next = await retry(f, tea)
  await over(next)
  assert.equal(next.tainted, true)
  d.deleteFlow(flow.id)
})
test('another model is only for that answer, and a service gets its own data back in every version', async () => {
  const { id } = await saveProvider({ name: 'Acme', url, key: 'k', models: [{ id: 'm' }] })
  const cloud = `cloud:${id}/m`
  const c = newChat('code')
  await say(c, 'STEP please', 'code', cloud)
  await say(c, 'Next', 'code', cloud)
  const next = ids(c)[2]
  await over(await retry(c, next, { picked: 'local' }))
  assert.equal(asked.at(-1)!.model, 'local')
  assert.ok(!JSON.stringify(asked.at(-1)).includes('SIGNED'), 'nobody else gets it')
  assert.equal(d.howOf(c.id)[ids(c)[3]].model, 'local')
  const [first] = versions(c)[ids(c)[3]]
  show(c, first)
  await over(await retry(c, next))
  assert.equal(asked.at(-1)!.model, 'm', 'without a pick it is the model of the answer that is shown')
  const back = asked.at(-1)!.messages.flatMap(m => m.tool_calls ?? [])
  assert.match(JSON.stringify(back), /"call_own".*SIGNED/)
})
test('a picture that is added to a message goes to a model that can see', async () => {
  const chat = path.join(home, 'models/chat')
  fs.mkdirSync(path.join(chat, 'eyes'), { recursive: true })
  for (const f of ['blind.gguf', 'eyes/sees.gguf', 'eyes/mmproj.gguf']) fs.writeFileSync(path.join(chat, f), 'x')
  const c = newChat()
  await say(c, 'What is this?', 'chat', 'blind.gguf')
  const now = { model: 'eyes/sees.gguf' }
  await over(await retry(c, ids(c)[0], { now }))
  assert.equal(asked.at(-1)!.model, 'blind.gguf')
  const picture = { type: 'image' as const, file: 'a.png' }
  await over(await retry(c, ids(c)[0], { now, parts: [picture, ...text('What is this?')] }))
  assert.equal(asked.at(-1)!.model, 'eyes/sees.gguf')
  fs.rmSync(path.join(home, 'models'), { recursive: true })
})
test('a picture is made again with the same size, and words after it stay words', async () => {
  const c = newChat('image')
  const size = { width: 1216, height: 832, photo: true }
  await over(send(c, text('A kite'), { mode: 'image', model: '', harness: 'alcove', switches, size }))
  await say(c, 'Thanks')
  const [kite, , thanks] = ids(c)
  await over(await retry(c, kite, { now: { harness: 'codex' } }))
  const [part] = d.getMessages(c.id)[1].parts
  assert.ok(part.type === 'tool' && part.name === 'generate_image')
  assert.deepEqual(part.args, { prompt: 'A kite', ...size })
  show(c, thanks)
  await over(await retry(c, thanks))
  assert.match(shown(c)[3], /^Answer/)
})
test('a flow runs again as a flow, and says so when it was deleted', async () => {
  const steps = ['Plan', 'Write'].map(title => ({ title, instructions: '', mode: 'chat' as const }))
  const flow = d.saveFlow({ name: 'F', steps })
  const c = newChat('agent')
  await over(runFlow(c, flow, 'Tea', '', switches))
  await over(await retry(c, ids(c)[0], { parts: text('Coffee') }))
  const titles = d.getMessages(c.id)[1].parts.flatMap(p => (p.type === 'step' ? [p.title] : []))
  assert.deepEqual(titles, ['Step 1 of 2: Plan', 'Step 2 of 2: Write'])
  assert.match(String(asked.at(-1)!.messages.at(-1)!.content), /Coffee/)
  // It would run without the picture, and nobody would know.
  const picture = { type: 'image' as const, file: 'a.png' }
  for (const parts of [[picture], [picture, ...text('Coffee')]]) {
    const old = [ids(c), asked.length]
    await assert.rejects(retry(c, ids(c)[0], { parts }), /only take text/)
    assert.deepEqual([ids(c), asked.length], old)
  }
  d.deleteFlow(flow.id)
  const before = ids(c)
  await assert.rejects(retry(c, before[0]), /was deleted/)
  assert.deepEqual(ids(c), before)
})
test('a project folder that is gone stops a new version before anything is moved', async () => {
  const c = d.createChat('chat', 'T', 'no-such-project')
  const run = d.startAnswer(c.id, { mode: 'chat', model: '', harness: 'alcove' }, text('Hi'))
  const [hi] = ids(c)
  await assert.rejects(retry(c, hi), /no longer exists/)
  assert.deepEqual(ids(c), [hi, run])
  assert.deepEqual(versions(c), {})
})

test('chats from version 0.4.0 open unchanged and can be answered again', async () => {
  const c = newChat('agent')
  // The words of 0.4.0 itself, which does not name the columns.
  const add = (id: string, role: string, parts: Part[]) =>
    d.db
      .prepare('INSERT INTO messages SELECT ?,?,?,?,?, COALESCE(MAX(seq),0)+1 FROM messages WHERE chatId=?')
      .run(id, c.id, role, JSON.stringify(parts), 1, c.id)
  const made: Part = {
    type: 'tool',
    id: 't',
    name: 'generate_video',
    args: { prompt: 'Sea', seconds: 3 },
    state: 'done',
  }
  add('u1', 'user', text('Sea'))
  add('a1', 'assistant', [made])
  add('u2', 'user', text('Hello'))
  add('a2', 'assistant', text('Old answer'))
  add('u3', 'user', text('Tea'))
  add('a3', 'assistant', [{ type: 'step', title: 'Step 1 of 2: Plan' }])
  assert.deepEqual(shown(c), ['Sea', '', 'Hello', 'Old answer', 'Tea', ''])
  assert.deepEqual([versions(c), d.howOf(c.id)], [{}, {}])
  await assert.rejects(retry(c, 'u3'), /came from a flow/)
  const run = await retry(c, 'u2', { now: { harness: 'gone' } })
  await over(run)
  assert.match(JSON.stringify(run.parts), /agent is not available/, 'the agent picked now, as the old one is not known')
  await over(await retry(c, 'u1', { now: { size: { seconds: 30 } } }))
  const [part] = d.getMessages(c.id)[1].parts
  assert.ok(part.type === 'tool' && part.name === 'generate_video')
  assert.deepEqual(part.args, { prompt: 'Sea', seconds: 3 })
})
test('going back to version 0.4.0: it shows the version shown last, and loses nothing', async () => {
  const c = newChat()
  await say(c, 'One')
  await over(await retry(c, ids(c)[0]))
  const [one, second] = ids(c),
    [first] = versions(c)[second]
  // What 0.4.0 does with a chat, in its own words.
  const { db } = d
  const list = db.prepare('SELECT * FROM messages WHERE chatId=? ORDER BY seq').all(c.id)
  assert.deepEqual(
    list.map(m => m.id),
    [one, second],
  )
  assert.deepEqual(Object.keys(list[0]), ['id', 'chatId', 'role', 'parts', 'created', 'seq'])
  for (const [id, role] of [
    ['old-u', 'user'],
    ['old-a', 'assistant'],
  ])
    db.prepare('INSERT INTO messages SELECT ?,?,?,?,?, COALESCE(MAX(seq),0)+1 FROM messages WHERE chatId=?').run(
      ...[id, c.id, role, JSON.stringify(text('From 0.4.0')), 5, c.id],
    )
  assert.deepEqual(versions(c), { [second]: [first, second] })
  show(c, first)
  assert.deepEqual(ids(c), [one, first])
  show(c, 'old-a')
  assert.deepEqual(ids(c), [one, second, 'old-u', 'old-a'])
  db.prepare('DELETE FROM chats WHERE id=?').run(c.id)
  for (const table of ['messages', 'kept', 'how'])
    assert.equal(db.prepare(`SELECT count(*) n FROM ${table} WHERE chatId=?`).get(c.id)!.n, 0, table)
})
test('a new name keeps the place in the list', async () => {
  const c = newChat()
  const { updated } = d.getChat(c.id)!
  d.renameChat(c.id, 'Better')
  assert.deepEqual({ ...d.getChat(c.id) }, { ...c, title: 'Better', updated })
  assert.equal([...runs.values()].filter(r => !r.ended).length, 0)
})
