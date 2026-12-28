// The spending limit for models of other services: what is counted, when it asks, and that a no sends nothing.
import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alcove-spending-')),
  data = path.join(tmp, 'data')
type Usage = Record<string, unknown> | undefined
let usage: Usage[] = [],
  steps = 0,
  hang = false
const asked: { messages: { role: string; content: string; tool_calls?: { function: { name: string } }[] }[] }[] = []
/** Asks for `steps` more steps, then says that it is done. */
const service = http.createServer(async (req, res) => {
  let b = ''
  for await (const c of req) b += c
  asked.push(JSON.parse(b))
  const send = (o: object) => res.write(`data: ${JSON.stringify(o)}\n\n`)
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const call = { index: 0, id: `c${asked.length}`, function: { name: 'list_files', arguments: '{}' } }
  send({ choices: [{ delta: steps-- > 0 ? { tool_calls: [call] } : { content: 'Done.' } }] })
  if (hang) return
  const u = usage.length > 1 ? usage.shift() : usage[0]
  if (u) send({ choices: [], usage: u })
  res.end('data: [DONE]\n\n')
})
await new Promise<void>(ok => service.listen(0, '127.0.0.1', ok))
const url = `http://127.0.0.1:${(service.address() as AddressInfo).port}`
fs.mkdirSync(data)
// As if the stand-in were on the internet, which a test can't have. The second one is on this computer.
const picked = (id: string) => ({ id, name: `Model ${id}`, vision: false, context: 64000 })
fs.writeFileSync(
  path.join(data, 'providers.json'),
  JSON.stringify([
    { id: 'p', name: 'Acme', url, key: 'k', where: 'cloud', models: ['a', 'b'].map(picked) },
    { id: 'h', name: 'Home', url, key: '', where: 'here', models: [picked('free')] },
  ]),
)
Object.assign(process.env, { ALCOVE_HOME: tmp, ALCOVE_DATA: data })
const { saveSettings } = await import('../server/config.ts')
const { createChat, db } = await import('../server/db.ts')
const { runFlow, send } = await import('../server/agent.ts')
const { usageOf } = await import('../server/cloud.ts')
const { complete } = await import('../server/engine.ts')
const { setLimits, setPrice, spending } = await import('../server/spending.ts')
const { listActivity } = await import('../server/activity.ts')
type Run = ReturnType<typeof send>
type Tool = Extract<Run['parts'][number], { type: 'tool' }>
const A = `${url}/a`

beforeEach(() => {
  db.exec('DELETE FROM spent')
  setLimits({ month: null, reply: null })
  for (const m of ['a', 'b', 'free']) setPrice({ model: `${url}/${m}`, price: null })
  asked.length = steps = 0
  hang = false
  usage = [{ prompt_tokens: 1000, completion_tokens: 100, total_tokens: 1100 }]
  saveSettings({ approval: 'untilWeb' })
})
after(() => {
  service.close()
  service.closeAllConnections()
  fs.rmSync(tmp, { recursive: true, force: true })
})
const wait = (ms: number) => new Promise(r => setTimeout(r, ms))
const finish = async (run: Run, answer: (n: number) => 'yes' | 'no' = () => 'yes') => {
  const questions: Tool[] = []
  while (!run.ended) {
    for (const p of run.parts)
      if (p.type === 'tool' && run.pending.has(p.id)) {
        questions.push(structuredClone(p))
        run.pending.get(p.id)!(answer(questions.length))
      }
    await wait(3)
  }
  const said = (label: string, n = 0) => questions[n]?.about?.find(a => a.label === label)?.value ?? ''
  return { run, questions, said, status: run.parts.flatMap(p => (p.type === 'status' ? [p.text] : [])) }
}
const message = { switches: { web: false }, harness: 'alcove', mode: 'code' as const }
const reply = (id = 'a', rounds = 0, answer?: (n: number) => 'yes' | 'no', chat = createChat('code', 't')) => {
  steps = rounds
  const model = `cloud:${id === 'free' ? 'h' : 'p'}/${id}`
  return finish(send(chat, [{ type: 'text', text: 'go on' }], { ...message, model }), answer)
}
const of = (id: string) => spending().models.find(m => m.model === `${url}/${id}`)

test('what each service says about an answer is understood', () => {
  const is = (u: Parameters<typeof usageOf>[0], ...want: (number | undefined)[]) => {
    const { input, output, cost } = usageOf(u)
    assert.deepEqual([input, output, cost && Number(cost.toFixed(9))], want)
  }
  is({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }, 10, 5, undefined)
  is({ input_tokens: 10, output_tokens: 5 }, 10, 5, undefined)
  is({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 40 }, 10, 30, undefined) // reasoning left out
  is({ prompt_tokens: 10, completion_tokens: 5, cost: 0.25 }, 10, 5, 0.25)
  is({ prompt_tokens: 1, cost: 0.01, is_byok: true, cost_details: { upstream_inference_cost: 0.2 } }, 1, 0, 0.21)
  is({ prompt_tokens: 1, cost: 0.2, cost_details: { upstream_inference_cost: 0.2 } }, 1, 0, 0.2)
  is({ prompt_tokens: 1, completion_tokens: 1, cost_in_usd_ticks: 37756000 }, 1, 1, 0.0037756)
  is({ prompt_tokens: 1, cost: { total_cost: 0.3 } }, 1, 0, 0.3)
  is({ prompt_tokens: 1, cost: 0 }, 1, 0, 0)
  // Nonsense can lower nothing.
  is({ prompt_tokens: -5, completion_tokens: NaN, cost: -1 }, 0, 0, 0)
  is({ prompt_tokens: '7' as never, cost: '1' as never }, 0, 0, undefined)
})
test('tokens are counted, and money only when it is known', async () => {
  await reply('a', 1)
  assert.deepEqual([of('a')!.input, of('a')!.output, of('a')!.money, of('a')!.unpriced], [2000, 200, 0, 2200])
  assert.deepEqual(spending().used, { tokens: 2200, money: 0, unpriced: 2200, silent: 0 })
  setPrice({ model: A, price: { input: 3, output: 15 } })
  assert.ok(Math.abs(of('a')!.money - 0.009) < 1e-9, 'a price counts for this month from its start')
  setPrice({ model: A, price: { input: 30, output: 150 } })
  assert.ok(Math.abs(of('a')!.money - 0.009) < 1e-9, 'a new price changes nothing that was counted')
  usage = [{ prompt_tokens: 1000, completion_tokens: 100, cost: 0.5 }]
  await reply('a')
  assert.ok(Math.abs(of('a')!.money - 0.509) < 1e-9, 'what the service says itself comes first')
  await reply('free')
  assert.equal(of('free')!.money, 0.5, 'also a model on this computer, when it says that it costs something')
  db.exec('DELETE FROM spent')
  usage = [{ prompt_tokens: 1000, completion_tokens: 100 }]
  await reply('free')
  assert.equal(of('free'), undefined, 'which it usually does not')
  assert.equal(of('b')!.input, 0, 'one that was not used yet is listed, so its price can be entered')
})
test('a limit for the month asks before it is passed, and a no sends nothing', async () => {
  usage = [{ prompt_tokens: 1000, completion_tokens: 100, cost: 0.4 }]
  setLimits({ month: { amount: 1, unit: 'money' } })
  const one = await reply('a', 1)
  assert.equal(one.questions.length, 0)
  const two = await reply('a', 0, () => 'no')
  assert.equal(asked.length, 2, 'nothing more was sent')
  assert.match(two.said('Used'), /^\$0\.80 in \w+ \d+$/)
  assert.equal(two.said('Your limit'), '$1.00 for each month')
  assert.match(two.said('Next step'), /^About \$0\.\d\d more, at Acme$/)
  assert.ok(two.status.some(s => /^Stopped, because this would go over your spending limit/.test(s)))
  assert.ok(!two.run.parts.some(p => p.type === 'error'))
  const three = await reply('a', 0, () => 'yes')
  assert.deepEqual([three.questions.length, asked.length], [1, 3])
  assert.equal(three.questions[0].once, true, 'a yes never covers the rest of the reply')
  // The next month starts from nothing, and with the limit itself.
  db.exec("UPDATE spent SET month='2020-01'")
  assert.equal((await reply('a')).questions.length, 0)
})
test('a yes is good for a part of the limit, and then it asks again', async () => {
  setLimits({ month: { amount: 20_000, unit: 'tokens' } })
  usage = [{ prompt_tokens: 3000, completion_tokens: 100 }]
  const r = await reply('a', 14)
  assert.ok(asked.length === 15 && r.questions.length >= 6 && r.questions.length < 15, String(r.questions.length))
  assert.match(r.said('Used'), /^1[5-9],\d{3} tokens in /)
})
test('a long run is held by the limit for one reply, also in a helper and in a flow', async () => {
  setLimits({ reply: { amount: 5000, unit: 'tokens' } })
  const r = await reply('a', 30, n => (n < 2 ? 'yes' : 'no'))
  assert.equal(r.questions.length, 2)
  assert.match(r.said('Your limit'), /^5,000 tokens for each reply$/)
  assert.ok(asked.length >= 5 && asked.length <= 10, String(asked.length))
  asked.length = 0
  assert.equal((await reply('a')).questions.length, 0, 'the next reply starts from nothing')
  asked.length = 0
  steps = 30
  const flow = {
    id: 'f',
    name: 'f',
    steps: [1, 2, 3].map(n => ({ title: `s${n}`, instructions: '', mode: 'code' as const })),
  }
  const f = await finish(runFlow(createChat('agent', 't'), flow, 'x', 'cloud:p/a', { web: false }), () => 'no')
  assert.equal(f.questions.length, 1, 'a no ends the whole flow')
  assert.ok(asked.length < 6)
})
test('a limit in money says so when nobody knows the price, once a month for each model', async () => {
  setLimits({ month: { amount: 5, unit: 'money' } })
  assert.equal((await reply('a')).questions.length, 0, 'the first answer shows what the service says')
  const r = await reply('a', 2)
  assert.equal(r.questions.length, 1)
  assert.match(r.said('Not known'), /^What Model a costs\. Acme does not say it/)
  assert.equal((await reply('a', 2)).questions.length, 0)
  await reply('b')
  assert.equal((await reply('b', 0, () => 'no')).questions.length, 1, 'the other model is asked about on its own')
  setPrice({ model: `${url}/b`, price: { input: 1, output: 1 } })
  assert.equal((await reply('b')).questions.length, 0, 'with a price there is nothing to ask')
  // A service that never says anything can't be held by any limit.
  usage = [undefined]
  db.exec('DELETE FROM spent')
  setLimits({ month: { amount: 100_000, unit: 'tokens' } })
  await reply('a')
  assert.match((await reply('a')).said('Not known'), /^How much Model a uses/)
  assert.equal(of('a')!.silent, 2)
})
test('an answer that was stopped is counted as one without numbers', async () => {
  hang = true
  steps = 0
  const run = send(createChat('code', 't'), [{ type: 'text', text: 'x' }], { ...message, model: 'cloud:p/a' })
  while (!run.parts.some(p => p.type === 'text')) await wait(5)
  run.ctl.abort()
  await finish(run)
  assert.deepEqual([of('a')!.silent, of('a')!.input], [1, 0])
  hang = false
  setLimits({ month: { amount: 1e6, unit: 'tokens' } })
  assert.equal((await reply('a')).questions.length, 0, 'which does not mean that the service never says it')
})
test('attack: without anyone to ask nothing is sent over the limit', async () => {
  setLimits({ month: { amount: 10, unit: 'tokens' } })
  const go = complete({
    ...{ model: 'cloud:p/a', activity: 'chat', messages: [{ role: 'user', content: 'x' }] },
    ...{ signal: AbortSignal.timeout(3000), say() {}, onText() {}, onThinking() {} },
  })
  await assert.rejects(go, /spending limit/)
  assert.equal(asked.length, 0)
})
test('the question is one of the app: no model hears of it, and it does not make other steps ask', async () => {
  setLimits({ reply: { amount: 1200, unit: 'tokens' } })
  const chat = createChat('code', 't')
  await reply('a', 1, undefined, chat)
  const next = await reply('a', 0, undefined, chat)
  assert.ok(!JSON.stringify(asked).includes('Spending limit'))
  assert.equal(next.run.tainted, false)
  assert.ok(!listActivity({}).list.some(a => /limit/i.test(a.title)))
})
test('limits and prices are checked and kept', () => {
  for (const bad of [
    { amount: 0, unit: 'money' },
    { amount: -1, unit: 'money' },
    { amount: '5', unit: 'money' },
    { amount: 5, unit: 'x' },
    { amount: Infinity, unit: 'tokens' },
  ])
    assert.throws(() => setLimits({ month: bad }), JSON.stringify(bad))
  for (const price of [{ input: -1, output: 1 }, { input: 1 }, 'x', { input: '1', output: 1 }])
    assert.throws(() => setPrice({ model: A, price }), JSON.stringify(price))
  setLimits({ month: { amount: 5, unit: 'money' } })
  setLimits({ reply: { amount: 7, unit: 'tokens' } })
  const file = path.join(data, 'spending.json')
  const { month, reply: one } = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.deepEqual(
    [month, one],
    [
      { amount: 5, unit: 'money' },
      { amount: 7, unit: 'tokens' },
    ],
  )
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
})
