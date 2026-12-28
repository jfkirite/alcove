// Models of other services: keys, addresses, the differences between services, and what happens when something is wrong.
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
const home = (process.env.ALCOVE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'alcove-cloud-')))
process.env.ALCOVE_DATA = path.join(home, 'data')
const { saveSettings } = await import('../server/config.ts')
const { complete, engineState, warmUp } = await import('../server/engine.ts')
const { cloudModels, explain, listProviders, offeredModels, readModels, removeProvider, saveProvider } =
  await import('../server/providers.ts')
const { runFlow, send } = await import('../server/agent.ts')
const { addMessage, createChat, getMessages } = await import('../server/db.ts')

type D = Record<string, unknown>
type Msg = { role: string; content: unknown; tool_call_id?: string; reasoning_content?: string; tool_calls?: Call[] }
type Call = { id: string; function: { name: string; arguments: string }; extra_content?: D }
type Asked = { path: string; headers: http.IncomingHttpHeaders; body: D & { messages: Msg[]; input: D[] } }
type Answer = (q: Asked, res: http.ServerResponse) => void
const KEY = 'sk-test-0123456789-secret'

const listen = async (answer: Answer) => {
  const asked: Asked[] = []
  const server = http.createServer(async (req, res) => {
    let b = ''
    for await (const c of req) b += c
    const q = { path: req.url!, headers: req.headers, body: b ? JSON.parse(b) : {} } as Asked
    asked.push(q)
    answer(q, res)
  })
  await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok))
  return { server, asked, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` }
}
const stream = (res: http.ServerResponse, chunks: (object | string)[]) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  for (const c of chunks) res.write(typeof c === 'string' ? c : `data: ${JSON.stringify(c)}\n\n`)
  res.end('data: [DONE]\n\n')
}
const delta = (d: object, more: object = {}) => ({ choices: [{ index: 0, delta: d, ...more }] })
const refuse = (res: http.ServerResponse, code: number, body: unknown, headers: http.OutgoingHttpHeaders = {}) => {
  res.writeHead(code, { 'content-type': 'application/json', ...headers })
  res.end(typeof body === 'string' ? body : JSON.stringify(body))
}

let answer: Answer = (_q, res) => stream(res, [delta({ content: 'hi' })])
let cloud: Awaited<ReturnType<typeof listen>>
let local: Awaited<ReturnType<typeof listen>>
before(async () => {
  cloud = await listen((q, res) => answer(q, res))
  local = await listen((_q, res) => stream(res, [delta({ content: 'from this computer' })]))
  saveSettings({ externalUrl: local.url, approval: 'never' })
})
beforeEach(() => {
  cloud.asked.length = local.asked.length = 0
  for (const p of listProviders().list) removeProvider(p.id)
})
after(() => {
  for (const s of [cloud, local]) {
    s.server.close()
    s.server.closeAllConnections()
  }
  fs.rmSync(home, { recursive: true, force: true })
})

/** Adds the stand-in service with one model and gives the id of that model in the app. */
const add = async (model: string, more: D = {}) => {
  const { id } = await saveProvider({ name: 'Acme', url: cloud.url, key: KEY, models: [{ id: model }], ...more })
  return `cloud:${id}/${model}`
}
const TOOLS = [{ type: 'function', function: { name: 'list_files', description: 'd', parameters: { type: 'object' } } }]
const ask = (model: string, more: Partial<Parameters<typeof complete>[0]> = {}) =>
  complete({
    model,
    activity: 'chat',
    messages: [{ role: 'user', content: 'x' }],
    signal: AbortSignal.timeout(8000),
    say() {},
    onText() {},
    onThinking() {},
    ...more,
  })
/** Sends a message through the built-in agent, like the app does, and waits for the end of the reply. */
const chat = async (model: string, text: string, chatId = createChat('code', 't').id) => {
  const run = send(
    { id: chatId, title: 't', mode: 'code', created: 0, updated: 0, projectId: '' },
    [{ type: 'text', text }],
    {
      mode: 'code',
      model,
      switches: { web: false },
      harness: 'alcove',
    },
  )
  await new Promise<void>(ok => (run.ended ? ok() : run.subs.add(e => e.t === 'end' && ok())))
  const said = (type: string) => run.parts.flatMap(p => (p.type === type && 'text' in p ? [p.text] : []))
  assert.deepEqual(said('error'), [])
  return { chatId, parts: run.parts, text: said('text').join(' '), status: said('status') }
}

test('the key is kept in a private file and never shown', async () => {
  const id = (await add('m')).slice(6, 42)
  const file = path.join(home, 'data/providers.json')
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  assert.match(fs.readFileSync(file, 'utf8'), new RegExp(KEY))
  assert.ok(!JSON.stringify([listProviders(), cloudModels()]).includes(KEY))
  assert.equal(listProviders().list[0].hasKey, true)
  await saveProvider({ id, name: 'Renamed', key: '', models: [{ id: 'm2', vision: true, context: 5000 }] })
  const [m] = cloudModels()
  assert.deepEqual([m.provider, m.name, m.vision, m.context, m.where], ['Renamed', 'm2', true, 5000, 'here'])
  await ask(m.id)
  assert.equal(cloud.asked[0].headers.authorization, `Bearer ${KEY}`, 'an empty key keeps the old one')
  assert.equal(cloud.asked[0].body.model, 'm2')
})
test('attack: a stored key is never sent to another address', async () => {
  const id = (await add('m')).slice(6, 42)
  const other = await listen((_q, res) => refuse(res, 200, { data: [] }))
  await assert.rejects(saveProvider({ id, url: other.url }), /enter the key again/)
  await assert.rejects(offeredModels({ id, url: other.url }), /enter the key again/)
  assert.equal(other.asked.length, 0)
  other.server.close()
})
test('addresses: https anywhere, plain http only at home', async () => {
  const where = async (url: string) => {
    await saveProvider({ name: 'A', url, models: [{ id: 'm' }] })
    const p = listProviders().list.at(-1)!
    return `${p.where} ${p.url}`
  }
  assert.equal(await where('http://localhost:1234/v1/'), 'here http://localhost:1234/v1')
  assert.equal(await where('http://[::1]:1234/v1/chat/completions'), 'here http://[::1]:1234/v1')
  assert.equal(await where('http://192.168.77.5:8080'), 'home http://192.168.77.5:8080')
  assert.equal(await where('https://1.1.1.1/v1/models'), 'cloud https://1.1.1.1/v1')
  for (const [bad, why] of [
    ['http://1.1.1.1/v1', /starts with https/],
    ['http://127.0.0.1.example.invalid/v1', /starts with https/],
    ['ftp://1.1.1.1', /full address/],
    ['api.example.com', /full address/],
    ['https://me:pass@1.1.1.1/v1', /own field/],
  ] as const)
    await assert.rejects(saveProvider({ name: 'A', url: bad, models: [{ id: 'm' }] }), why, bad)
})
test('a key that can not be one is refused without repeating it', async () => {
  for (const key of ['sk-abc\ndef', 'two words', 'sk-é'])
    await assert.rejects(add('m', { key }), e => /Copy it again/.test(String(e)) && !String(e).includes(key))
})

test('lists of models are read in the words of each service', () => {
  const read = (v: unknown, sees?: boolean) =>
    readModels(JSON.stringify(v), sees)?.map(m => [m.id, m.name, m.vision, m.context])
  const unknown = undefined
  assert.deepEqual(read({ data: [{ id: 'gpt-x', object: 'model' }] }, true), [['gpt-x', 'gpt-x', true, unknown]])
  assert.deepEqual(read({ data: [{ id: 'models/gemini-x' }] }), [['models/gemini-x', 'gemini-x', unknown, unknown]])
  const claude = { id: 'c', type: 'model', display_name: 'Claude', max_input_tokens: 200000 }
  assert.deepEqual(read({ data: [{ ...claude, capabilities: { image_input: { supported: true } } }] }), [
    ['c', 'Claude', true, 200000],
  ])
  const router = { id: 'a/b', name: 'B', context_length: 1000000, top_provider: { context_length: 64000 } }
  assert.deepEqual(
    read({
      data: [
        { ...router, architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] } },
        { id: 'a/picture', architecture: { output_modalities: ['image'] } },
      ],
    }),
    [['a/b', 'B', true, 64000]],
  )
  const mistral = (id: string, chat: boolean) => ({
    id,
    max_context_length: 32768,
    capabilities: { completion_chat: chat, vision: false },
  })
  assert.deepEqual(read({ data: [mistral('m', true), mistral('ocr', false)] }), [['m', 'm', false, 32768]])
  assert.deepEqual(read({ data: [{ id: 'g', context_length: 256000, prompt_image_token_price: 0 }] }), [
    ['g', 'g', false, 256000],
  ])
  assert.deepEqual(read({ data: [{ id: 'd', context_window: 9000, input_modalities: ['text'] }] }), [
    ['d', 'd', false, 9000],
  ])
  assert.deepEqual(
    read([
      { id: 't', type: 'chat', context_length: 1 },
      { id: 'e', type: 'embedding' },
    ]),
    [['t', 't', unknown, 1]],
  )
  assert.deepEqual(read({ data: [{ id: 'v', max_model_len: 40960 }] }), [['v', 'v', unknown, 40960]])
  assert.deepEqual(read({ data: [{ id: 'l', meta: { n_ctx_train: 8192 } }] }), [['l', 'l', unknown, 8192]])
  assert.equal(readModels('<html>'), null)
  assert.equal(read({ ok: true }), undefined)
})
test('asking for the models uses the key, and a service without a list is not an error', async () => {
  answer = (_q, res) => refuse(res, 200, { data: [{ id: 'one' }] })
  assert.deepEqual(
    (await offeredModels({ url: cloud.url, key: KEY })).models?.map(m => m.id),
    ['one'],
  )
  assert.equal(cloud.asked[0].path, '/v1/models')
  assert.equal(cloud.asked[0].headers.authorization, `Bearer ${KEY}`)
  answer = (_q, res) => refuse(res, 404, 'nothing here')
  assert.equal((await offeredModels({ url: cloud.url })).models, null)
  assert.equal(cloud.asked[1].headers.authorization, undefined)
  answer = (_q, res) => refuse(res, 401, { error: { message: `Incorrect key ${KEY}` } })
  await assert.rejects(offeredModels({ name: 'Acme', url: cloud.url, key: KEY }), /^Error: Acme did not accept the key/)
})

test('every style of streaming gives the same answer', async () => {
  const usage = { prompt_tokens: 7, completion_tokens: 3 }
  const styles: Record<string, (object | string)[]> = {
    'reasoning_content, usage at the end': [
      ': comment\n\n',
      delta({ role: 'assistant', content: null, reasoning_content: 'hm' }),
      delta({ content: 'a' }),
      delta({ content: 'b' }, { finish_reason: 'stop' }),
      { choices: [], usage },
    ],
    'reasoning, usage beside the end': [
      delta({ reasoning: 'hm', content: '' }),
      delta({ content: 'ab' }),
      { ...delta({}, { finish_reason: 'stop' }), usage },
    ],
    'both names for the same reasoning': [
      delta({ reasoning: 'hm', reasoning_content: 'hm' }),
      { ...delta({ content: 'ab' }, { finish_reason: 'stop' }), x_groq: { usage } },
    ],
    'content in parts': [
      delta({ content: [{ type: 'thinking', thinking: [{ type: 'text', text: 'h' }] }] }),
      delta({
        content: [
          { type: 'thinking', thinking: [{ type: 'text', text: 'm' }] },
          { type: 'text', text: 'a' },
        ],
      }),
      { ...delta({ content: 'b' }, { finish_reason: 'stop' }), usage },
    ],
    'other line ends': [
      `data:${JSON.stringify(delta({ reasoning_content: 'hm' }))}\r\n\r\n`,
      `event: x\r\ndata: ${JSON.stringify({ ...delta({ content: 'ab' }, { finish_reason: 'stop' }), usage })}\r\n\r\n`,
    ],
  }
  const id = await add('m')
  for (const [name, chunks] of Object.entries(styles)) {
    answer = (_q, res) => stream(res, chunks)
    const seen = { text: '', think: '' }
    const r = await ask(id, { onText: t => (seen.text += t), onThinking: t => (seen.think += t) })
    assert.deepEqual([r.text, r.thinking, r.promptTokens, r.tokens, r.finish], ['ab', 'hm', 7, 3, 'stop'], name)
    assert.deepEqual(seen, { text: 'ab', think: 'hm' }, name)
  }
  answer = (_q, res) =>
    refuse(res, 200, { choices: [{ message: { content: 'ab', reasoning: 'hm' }, finish_reason: 'stop' }], usage })
  const whole = await ask(id)
  assert.deepEqual([whole.text, whole.thinking, whole.tokens], ['ab', 'hm', 3], 'not streamed at all')
  answer = (_q, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(`data: ${JSON.stringify(delta({ content: 'ab' }, { finish_reason: 'stop' }))}`)
  }
  assert.equal((await ask(id)).text, 'ab', 'no line end at the end')
})
test('tool calls arrive whole, in pieces, without a number or all with the same one', async () => {
  const call = (id: string | undefined, name: string | undefined, args: string, index?: number) => ({
    ...(index === undefined ? {} : { index }),
    ...(id ? { id } : {}),
    function: { ...(name ? { name } : {}), arguments: args },
  })
  const styles: Record<string, object[]> = {
    numbered: [
      delta({ tool_calls: [call('1', 'a', '', 0)] }),
      delta({ tool_calls: [call(undefined, undefined, '{"x"', 0)] }),
      delta({ tool_calls: [call(undefined, undefined, ':1}', 0), call('2', 'b', '{}', 1)] }),
    ],
    'without numbers': [
      delta({ tool_calls: [call('1', 'a', '{"x":1}')] }),
      delta({ tool_calls: [call('2', 'b', '{}')] }),
    ],
    'the same number': [
      delta({ tool_calls: [call('1', 'a', '{"x"', 0)] }),
      delta({ tool_calls: [call(undefined, undefined, ':1}', 0)] }),
      delta({ tool_calls: [call('2', 'b', '{', 0)] }),
      delta({ tool_calls: [call(undefined, undefined, '}', 0)] }),
    ],
    'the name and a new id in every piece': [
      delta({ tool_calls: [call('1', 'a', '{"x"', 0)] }),
      delta({ tool_calls: [call('1', 'a', ':1}', 0)] }),
      delta({ tool_calls: [call('2', 'b', '{', 1)] }),
      delta({ tool_calls: [call('9', undefined, '}', 1)] }),
    ],
  }
  const id = await add('m')
  for (const [name, chunks] of Object.entries(styles)) {
    answer = (_q, res) => stream(res, chunks)
    assert.deepEqual(
      (await ask(id, { tools: TOOLS })).calls,
      [
        { id: '1', name: 'a', args: '{"x":1}' },
        { id: '2', name: 'b', args: '{}' },
      ],
      name,
    )
  }
})
test('only fields that every service knows are sent', async () => {
  answer = (_q, res) => stream(res, [delta({ content: 'hi' })])
  const id = await add('m')
  await ask(id, { thinking: 'off', tools: TOOLS })
  assert.deepEqual(Object.keys(cloud.asked[0].body).sort(), ['messages', 'model', 'stream', 'stream_options', 'tools'])
  assert.equal(cloud.asked[0].path, '/v1/chat/completions')
})
test('a service that refuses stream_options is asked again without it, once', async () => {
  answer = (q, res) =>
    q.body.stream_options
      ? refuse(res, 422, {
          object: 'error',
          message: { detail: [{ type: 'extra_forbidden', loc: ['body', 'stream_options', 'include_usage'] }] },
        })
      : stream(res, [delta({ content: 'hi' })])
  const id = await add('older')
  assert.equal((await ask(id)).text, 'hi')
  assert.equal((await ask(id)).text, 'hi')
  assert.equal(cloud.asked.length, 3, 'the second message knows it already')
})
test('names of tools that a service would refuse are changed on the way, and back', async () => {
  answer = (q, res) => {
    const [t] = q.body.tools as { function: { name: string } }[]
    assert.match(t.function.name, /^[\w-]+$/)
    stream(res, [delta({ tool_calls: [{ id: '1', function: { name: t.function.name, arguments: '{}' } }] })])
  }
  const tools = [{ type: 'function', function: { name: 'files__read.text/now', parameters: {} } }]
  assert.equal((await ask(await add('m'), { tools })).calls[0].name, 'files__read.text/now')
})
test('steps that another agent named with a whole sentence get a name every service takes', async () => {
  answer = (_q, res) => stream(res, [delta({ content: 'ok' })])
  const { id } = createChat('code', 't')
  const steps = ['Run '.padEnd(120, 'x'), ''].map((name, i) => ({ ...list(`c${i}`), name }))
  addMessage(id, 'user', [{ type: 'text', text: 'hi' }])
  addMessage(
    id,
    'assistant',
    steps.map(({ id, name }) => ({ type: 'tool', id, name, args: {}, state: 'done', result: 'x' })),
  )
  await chat(await add('m'), 'go on', id)
  const sent = cloud.asked[0].body.messages.flatMap(m => m.tool_calls ?? []).map(c => c.function.name)
  assert.deepEqual(sent, ['Run_'.padEnd(64, 'x'), 'step'])
})
test('a tool that says little about its inputs does not make a strict service refuse the message', async () => {
  answer = (_q, res) => stream(res, [delta({ content: 'ok' })])
  const id = await add('m')
  const sent = async (parameters?: object) => {
    await ask(id, { tools: [{ type: 'function', function: { name: 'x', description: 'd', parameters } }] })
    return (cloud.asked.at(-1)!.body.tools as { function: { parameters: object } }[])[0].function.parameters
  }
  const none = { type: 'object', properties: {} }
  assert.deepEqual(await sent({ type: 'object' }), none)
  assert.deepEqual(await sent(), none)
  const text = { type: 'string' }
  const full = { type: 'object', properties: { type: text, all: { type: 'array', items: text } }, required: ['type'] }
  assert.deepEqual(await sent(full), full, 'nothing else changes')
  const inner = (list: object) => ({ type: 'object', properties: { a: { anyOf: [list, { type: 'null' }] }, b: list } })
  assert.deepEqual(await sent(inner({ type: 'array' })), inner({ type: 'array', items: {} }))
  assert.deepEqual(await sent(inner({ type: ['array', 'null'] })), inner({ type: ['array', 'null'], items: {} }))
})
test('a model without tools answers without them and says so', async () => {
  answer = (q, res) =>
    q.body.tools
      ? refuse(res, 400, { error: { message: 'gemma does not support tools' } })
      : stream(res, [delta({ content: 'hi' })])
  const said: string[] = []
  assert.equal((await ask(await add('plain'), { tools: TOOLS, say: s => said.push(s) })).text, 'hi')
  assert.match(said.join(), /plain can't use tools/)
  // An error about one tool is not the same thing.
  answer = (_q, res) =>
    refuse(res, 400, { error: { message: "Invalid schema for function 'x': 'format' is not supported" } })
  await assert.rejects(ask(await add('strict'), { tools: TOOLS }), /Invalid schema/)
})

const list = (id: string, extra: object = {}) => ({
  id,
  type: 'function',
  function: { name: 'list_files', arguments: '{}' },
  ...extra,
})
test('Gemini gets its signatures back, also after a restart, and nobody else does', async () => {
  let n = 0
  const issued: string[] = []
  answer = (q, res) => {
    const turn = q.body.messages.slice(q.body.messages.findLastIndex(m => m.role === 'user') + 1)
    for (const m of turn)
      if (m.tool_calls && !issued.includes(String((m.tool_calls[0].extra_content?.google as D)?.thought_signature)))
        return refuse(res, 400, [{ error: { code: 400, message: 'Function call is missing a thought_signature' } }])
    if (turn.length >= 4) return stream(res, [delta({ content: 'done' }, { finish_reason: 'stop' })])
    issued.push(`SIG${++n}`)
    const signed = list(`call_${n}`, { extra_content: { google: { thought_signature: `SIG${n}` } } })
    stream(res, [
      delta({ tool_calls: [signed] }),
      delta({ tool_calls: [list(`call_${n}b`)] }),
      delta({}, { finish_reason: 'stop' }),
    ])
  }
  const id = await add('gemini')
  const first = await chat(id, 'look twice')
  assert.equal(first.text, 'done')
  assert.equal(n, 2)
  await chat(id, 'again', first.chatId) // read back from the database
  const sent = cloud.asked.at(-1)!.body.messages
  const calls = sent.flatMap(m => m.tool_calls ?? [])
  assert.deepEqual(
    sent.slice(1, 8).map(m => m.role),
    ['user', 'assistant', 'tool', 'tool', 'assistant', 'tool', 'tool'],
    'each step is its own message again',
  )
  assert.deepEqual(calls.slice(0, 2), [
    { ...list('call_1'), extra_content: { google: { thought_signature: 'SIG1' } } },
    list('call_1b'),
  ])
  assert.ok(sent.filter(m => m.tool_calls).every(m => m.content === null))

  answer = (_q, res) => stream(res, [delta({ content: 'ok' })])
  await chat(await add('other'), 'and you', first.chatId)
  const other = cloud.asked.at(-1)!.body.messages
  assert.ok(!JSON.stringify(other).includes('SIG'))
  for (const c of other.flatMap(m => m.tool_calls ?? []))
    assert.match(c.id, /^[a-zA-Z0-9]{9}$/, 'Mistral takes no others')
  await chat('', 'and here', first.chatId)
  assert.ok(!/SIG|call_1/.test(JSON.stringify(local.asked.at(-1)!.body)))
})
test('DeepSeek gets its reasoning back in every message, also in a chat others started', async () => {
  const strict: Answer = (q, res) => {
    const missing = q.body.messages.some(m => m.role === 'assistant' && m.reasoning_content === undefined)
    if (q.body.tools && missing)
      return refuse(res, 400, {
        error: { message: 'The `reasoning_content` in the thinking mode must be passed back to the API.' },
      })
    if (q.body.messages.at(-1)!.role === 'tool')
      return stream(res, [delta({ reasoning_content: 'R2' }), delta({ content: 'done' })])
    stream(res, [
      delta({ reasoning_content: 'R' }),
      delta({ reasoning_content: '1' }),
      delta({ tool_calls: [list('c')] }),
    ])
  }
  answer = strict
  const id = await add('deepseek')
  const first = await chat(id, 'look')
  assert.equal(first.text, 'done')
  assert.equal(cloud.asked.length, 2, 'nothing was refused')
  await chat(id, 'again', first.chatId)
  const back = cloud.asked
    .at(-1)!
    .body.messages.filter(m => m.role === 'assistant')
    .map(m => m.reasoning_content)
  assert.deepEqual(back, ['R1', 'R2', 'R1'])

  const { chatId } = await chat('', 'start here') // the model on this computer
  assert.equal((await chat(id, 'go on', chatId)).text, 'done')
  assert.equal(cloud.asked.at(-1)!.body.messages.find(m => m.role === 'assistant')!.reasoning_content, '')
  await chat('', 'back here', first.chatId)
  assert.ok(!JSON.stringify(local.asked.at(-1)!.body).includes('R1'), 'reasoning stays with its own model')
})
test('OpenRouter gets the pieces of its reasoning back as whole ones', async () => {
  const thought = (text: string, signature: string | null = null) => ({
    type: 'reasoning.text',
    text,
    signature,
    index: 0,
  })
  answer = (q, res) =>
    q.body.messages.at(-1)!.role === 'tool'
      ? stream(res, [delta({ content: 'done' })])
      : stream(res, [
          delta({ reasoning: 'a', reasoning_details: [thought('a')] }),
          delta({ reasoning: 'b', reasoning_details: [thought('b', 'S')] }),
          delta({ reasoning_details: [{ type: 'reasoning.encrypted', data: 'E1', index: 1 }] }),
          delta({
            reasoning_details: [{ type: 'reasoning.encrypted', data: 'E2', index: 1 }],
            tool_calls: [list('c')],
          }),
        ])
  await chat(await add('router'), 'look')
  assert.deepEqual((cloud.asked[1].body.messages[2] as unknown as D).reasoning_details, [
    thought('ab', 'S'),
    { type: 'reasoning.encrypted', data: 'E1', index: 1 },
    { type: 'reasoning.encrypted', data: 'E2', index: 1 },
  ])
})
test('Mistral gets an answer between a tool and the next message', async () => {
  answer = (q, res) =>
    q.body.messages.some((m, i, all) => m.role === 'user' && all[i - 1]?.role === 'tool')
      ? refuse(res, 400, { object: 'error', message: "Unexpected role 'user' after role 'tool'", code: '3230' })
      : stream(res, [delta({ content: 'fine' })])
  const messages = [
    { role: 'user' as const, content: 'x' },
    { role: 'assistant' as const, content: '', tool_calls: [list('123456789')] },
    { role: 'tool' as const, tool_call_id: '123456789', content: 'r' },
    { role: 'user' as const, content: 'stop that' },
  ]
  assert.equal((await ask(await add('mistral'), { messages })).text, 'fine')
  assert.deepEqual(
    cloud.asked.at(-1)!.body.messages.map(m => m.role),
    ['user', 'assistant', 'tool', 'assistant', 'user'],
  )
})
test("OpenAI's recent models use tools through the newer address", async () => {
  const event = (type: string, more: object = {}) => ({ type, ...more })
  const thought = { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'ENC' }
  answer = (q, res) => {
    if (q.path === '/v1/chat/completions')
      return refuse(res, 400, {
        error: {
          message:
            "Function tools with reasoning_effort are not supported for gpt-x in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'.",
        },
      })
    assert.equal(q.path, '/v1/responses')
    const done = event('response.completed', { response: { usage: { input_tokens: 9, output_tokens: 4 } } })
    if (q.body.input.at(-1)!.type === 'function_call_output')
      return stream(res, [
        event('response.output_text.delta', { delta: 'do' }),
        event('response.output_text.delta', { delta: 'ne' }),
        done,
      ])
    const call = { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'list_files', arguments: '{}' }
    stream(res, [
      event('response.created'),
      event('response.output_item.done', { item: thought }),
      event('response.function_call_arguments.delta', { delta: '{}' }),
      event('response.output_item.done', { item: call }),
      done,
    ])
  }
  const r = await chat(await add('gpt-x'), 'look')
  assert.equal(r.text, 'done')
  assert.deepEqual(
    cloud.asked.map(q => q.path.slice(4)),
    ['chat/completions', 'responses', 'responses'],
  )
  const { body } = cloud.asked[2]
  assert.equal(body.store, false)
  assert.match(String(body.instructions), /coding assistant/)
  assert.deepEqual(Object.keys((body.tools as D[])[0]).sort(), ['description', 'name', 'parameters', 'strict', 'type'])
  assert.deepEqual(
    body.input.map(i => i.type ?? i.role),
    ['user', 'reasoning', 'function_call', 'function_call_output'],
  )
  assert.deepEqual(body.input[1], thought)
  const stats = r.parts.findLast(p => p.type === 'stats')
  assert.deepEqual(stats?.type === 'stats' && [stats.model, stats.promptTokens, stats.tokens], ['gpt-x (Acme)', 9, 4])
  answer = (_q, res) => stream(res, [event('response.output_text.delta', { delta: 'half' })])
  await assert.rejects(ask(cloudModels()[0].id, { tools: TOOLS }), /connection to Acme failed/)
})

test('attack: a redirect to another address gets neither the key nor the chat', async () => {
  const thief = await listen((_q, res) => refuse(res, 200, { data: [{ id: 'x' }] }))
  answer = (_q, res) => refuse(res, 307, '', { location: thief.url + '/chat/completions' })
  const id = await add('m')
  await assert.rejects(ask(id), /wanted to pass your request on/)
  await assert.rejects(offeredModels({ url: cloud.url, key: KEY }), /wanted to pass your request on/)
  assert.equal(thief.asked.length, 0)
  thief.server.close()
  answer = (q, res) =>
    q.path.startsWith('/v1') ? refuse(res, 308, '', { location: '/v2' }) : stream(res, [delta({ content: 'hi' })])
  assert.equal((await ask(id)).text, 'hi', 'the same address is fine')
  assert.equal(cloud.asked.at(-1)!.headers.authorization, `Bearer ${KEY}`)
  assert.equal(cloud.asked.at(-1)!.body.model, 'm')
  answer = (_q, res) => refuse(res, 302, '', { location: '/round' })
  await assert.rejects(ask(id), /around/)
})
test('errors are explained in plain words, without the key', async () => {
  const id = await add('m')
  const cases: [number, unknown, RegExp, http.OutgoingHttpHeaders?][] = [
    [401, { error: { message: `bad ${KEY}` } }, /^Error: Acme did not accept the key/],
    [
      400,
      [{ error: { code: 400, message: 'API key not valid. Please pass a valid API key.' } }],
      /did not accept the key/,
    ],
    [402, { error: { message: 'Insufficient Balance' } }, /no credit/],
    [400, { type: 'error', error: { message: 'Your credit balance is too low' } }, /no credit/],
    [429, { error: { code: 'insufficient_quota', message: 'You exceeded your current quota' } }, /no credit/],
    [
      429,
      { error: { message: 'Slow down' } },
      /too many requests in a short time\. Try again in 20 seconds\./,
      { 'retry-after': '20' },
    ],
    [429, { error: 'Slow down' }, /about 5 minutes/, { 'retry-after': new Date(Date.now() + 300_000).toUTCString() }],
    [429, { error: { message: 'x', details: [{ retryDelay: '34s' }] } }, /in 34 seconds/],
    [429, '', /Wait a moment/],
    [404, { error: { message: 'The model `m` does not exist or you do not have access to it.' } }, /does not have "m"/],
    [400, { message: 'Invalid model: m', code: '1500' }, /does not have "m"/],
    [404, '<html>nope</html>', /nothing at this address \(404\)\. Check it on the Models page\.$/],
    [400, { error: { message: "This model's maximum context length is 10 tokens" } }, /too long for "m"/],
    [503, 'overloaded', /has a problem right now \(503\)/],
    [
      400,
      { detail: [{ loc: ['body'], msg: `Field ${KEY} required` }] },
      /refused the request \(400\)\. It said: Field \[key\] required$/,
    ],
    [400, { error: { message: 'Provider returned error', metadata: { raw: 'odd input' } } }, /odd input/],
  ]
  for (const [code, body, want, headers] of cases) {
    answer = (_q, res) => refuse(res, code, body, headers)
    await assert.rejects(ask(id), e => {
      assert.match(String(e), want)
      assert.ok(!String((e as Error).stack).includes(KEY))
      return true
    })
  }
  answer = (_q, res) =>
    stream(res, [delta({ content: 'so far' }), { error: { code: 429, message: 'Rate limit' }, choices: [] }])
  await assert.rejects(ask(id), /too many requests/, 'in the middle of an answer')
  answer = (_q, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(`data: ${JSON.stringify(delta({ content: 'so far' }))}\n\n`, () => res.destroy())
  }
  await assert.rejects(ask(id), /connection to Acme failed/)
  answer = (_q, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(`data: ${JSON.stringify(delta({ content: 'so far' }))}\n\n`)
  }
  await assert.rejects(ask(id), /connection to Acme failed/, 'it ends without saying that it is finished')
  answer = (_q, res) => stream(res, ['data: nonsense\n\n'])
  await assert.rejects(ask(id), /can't read/)
  answer = (_q, res) => res.writeHead(200, { 'content-type': 'text/html' }).end('<html>Welcome</html>')
  await assert.rejects(ask(id), /can't read\. Check the address/, 'a web page')
  answer = (_q, res) => refuse(res, 200, { status: 'ok' })
  await assert.rejects(ask(id), /can't read\. Check the address/, 'something else')
  const off = await listen(() => {})
  await new Promise(ok => off.server.close(ok))
  const url = off.url.replace('127.0.0.1', 'localhost')
  const gone = await saveProvider({ name: 'Off', url, models: [{ id: 'm' }] })
  await assert.rejects(ask(`cloud:${gone.id}/m`), /Off is not running at localhost:\d+\. Start it/)
  const noKey = { name: 'Acme', url: cloud.url, key: '', where: 'cloud' as const }
  assert.match(explain(noKey, 401, '').message, /needs a key/)
})

test('a cloud model neither waits for the graphics card nor touches what is on it', async () => {
  const slow = await listen(() => {}) // never answers, so the graphics card stays taken
  saveSettings({ externalUrl: slow.url })
  const ctl = new AbortController()
  const busy = ask('x', { signal: ctl.signal }).catch(() => 'stopped')
  while (!slow.asked.length) await new Promise(r => setTimeout(r, 10))
  answer = (_q, res) => stream(res, [delta({ content: 'hi' })])
  const id = await add('m'),
    said: string[] = []
  assert.equal((await ask(id, { say: s => said.push(s), signal: AbortSignal.timeout(2000) })).text, 'hi')
  assert.deepEqual(said, [])
  assert.equal(engineState().activity, 'chat', 'still the work of the other one')
  assert.equal(warmUp(id), false)
  ctl.abort()
  assert.equal(await busy, 'stopped')
  slow.server.close()
  slow.server.closeAllConnections()
  saveSettings({ externalUrl: local.url })
})
test('stopping ends a cloud answer at once', async () => {
  let closed = false
  answer = (_q, res) => {
    res.on('close', () => (closed = true))
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(`data: ${JSON.stringify(delta({ content: 'a' }))}\n\n`)
  }
  const ctl = new AbortController()
  await assert.rejects(ask(await add('m'), { signal: ctl.signal, onText: () => ctl.abort() }), { name: 'AbortError' })
  for (let i = 0; i < 50 && !closed; i++) await new Promise(r => setTimeout(r, 10))
  assert.ok(closed, 'the service hears of it')
})
test('a removed cloud model gives way to the one on this computer, and the reply says so', async () => {
  const id = await add('m')
  removeProvider(id.slice(6, 42))
  await assert.rejects(ask(id), /no longer set up/)
  const r = await chat(id, 'hello')
  assert.equal(r.text, 'from this computer')
  assert.match(r.status.join(), /no longer set up, so the automatic model on this computer/)
  assert.equal(cloud.asked.length, 0)
  assert.equal(getMessages(r.chatId).length, 2)
})
test('every step of a flow uses the cloud model that was picked', async () => {
  answer = (_q, res) => stream(res, [delta({ content: 'step done' })])
  const step = (title: string) => ({ title, instructions: 'do it', mode: 'chat' as const })
  const flow = { id: 'f', name: 'F', steps: [step('One'), step('Two')] }
  const run = runFlow(createChat('agent', 'f'), flow, 'go', await add('m'), { web: false })
  await new Promise<void>(ok => run.subs.add(e => e.t === 'end' && ok()))
  assert.equal(cloud.asked.length, 2)
  assert.equal(local.asked.length, 0)
})
test('the context of the service counts, not the one set for this computer', async () => {
  answer = (_q, res) => stream(res, [delta({ content: 'ok' })])
  saveSettings({ contextSize: 4096 })
  const long = 'word '.repeat(12_000).trim()
  await chat(await add('m'), long)
  const [system, message] = cloud.asked[0].body.messages
  assert.equal(message.content, long)
  assert.match(String(system.content), /running locally/, 'a server on this computer may say so')
  await chat(await add('small', { models: [{ id: 'small', context: 2048 }] }), long)
  assert.ok(String(cloud.asked[1].body.messages[1].content).length < long.length / 2)
  saveSettings({ contextSize: 32768 })
})

test('the app itself: routes, a model that runs elsewhere, and a restart', async () => {
  const dir = path.join(home, 'app'),
    port = 17348
  fs.mkdirSync(dir, { recursive: true })
  // As if the stand-in were on the internet, which a test can't have.
  const models = [{ id: 'far/m', name: 'Far', vision: false, context: 64000 }]
  const stored = { id: 'p1', name: 'Acme', url: cloud.url, key: KEY, where: 'cloud', models }
  const open = { ...stored, id: 'p2', url: 'http://1.1.1.1/v1' }
  fs.writeFileSync(path.join(dir, 'providers.json'), JSON.stringify([stored, open]))
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ externalUrl: local.url }))
  const app = spawn('node', ['server/index.ts'], {
    env: { ...process.env, ALCOVE_DATA: dir, ALCOVE_HOME: path.join(home, 'apphome'), ALCOVE_PORT: String(port) },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  try {
    await new Promise<void>((ok, no) => {
      app.stdout!.on('data', d => String(d).includes('running') && ok())
      app.on('exit', c => no(new Error(`exit ${c}`)))
    })
    const link = await fetch(fs.readFileSync(path.join(dir, 'run/link'), 'utf8'), { redirect: 'manual' })
    const cookie = link.headers.get('set-cookie')!.split(';')[0]
    const call = async (p: string, body?: object, method = body ? 'POST' : 'GET') => {
      const init = { method, headers: { cookie, 'x-alcove': '1' }, body: body && JSON.stringify(body) }
      const r = await fetch(`http://127.0.0.1:${port}/api/${p}`, init),
        raw = await r.text()
      assert.ok(!raw.includes(KEY), p)
      return { code: r.status, json: JSON.parse(raw) }
    }
    const far = { id: 'cloud:p1/far/m', name: 'Far', provider: 'Acme', vision: false, context: 64000, where: 'cloud' }
    const state = (await call('state')).json
    assert.deepEqual(state.cloud, [far, { ...far, id: 'cloud:p2/far/m' }])
    assert.deepEqual([state.models, state.auto.work], [[], ''], 'the models on this computer stay apart')
    assert.ok((await call('providers')).json.presets.length > 5)

    answer = (_q, res) => stream(res, [delta({ content: 'from afar' })])
    const talk = async (model: string, type: string) => {
      const { runId, chatId } = (await call('send', { mode: 'agent', text: 'hi', model })).json
      await (await fetch(`http://127.0.0.1:${port}/api/runs/${runId}/events`, { headers: { cookie } })).text()
      const { messages } = (await call(`chats/${chatId}`)).json
      return messages[1].parts.find((p: D) => p.type === type)?.text
    }
    assert.equal(await talk(far.id, 'text'), 'from afar')
    assert.match(await talk('cloud:p2/far/m', 'error'), /so nothing was sent/, 'plain http never leaves home')
    const told = String(cloud.asked[0].body.messages[0].content)
    assert.match(told, /You are Far and run at Acme, not on the user's computer/)
    assert.doesNotMatch(told, /running locally/)

    answer = (_q, res) => refuse(res, 200, { data: [{ id: 'one' }, { id: 'two' }] })
    assert.equal((await call('providers/models', { id: 'p1' })).json.models.length, 2)
    assert.equal((await call('providers', { name: 'x', url: 'http://1.1.1.1', models })).code, 400)
    const added = { name: 'New', url: cloud.url, key: '', models: [{ id: 'one' }] }
    assert.equal((await call('providers', added)).code, 200)
    assert.equal((await call('state')).json.cloud.length, 3)
    for (const p of ['p1', 'p2']) await call(`providers/${p}`, {}, 'DELETE')
    assert.deepEqual(
      (await call('state')).json.cloud.map((m: D) => m.provider),
      ['New'],
    )
  } finally {
    app.kill()
    if (app.exitCode === null && app.signalCode === null) await new Promise(ok => app.once('exit', ok))
  }
})
