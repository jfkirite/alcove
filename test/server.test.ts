// The local server: signing in, chats, approvals, connections and quitting.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { AddressInfo } from 'node:net'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { LOOKS } from '../server/looks.ts'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alcove-srv-')),
  PORT = 17345,
  BASE = `http://127.0.0.1:${PORT}`
let app: ChildProcess,
  engine: http.Server,
  cookie = ''
const asked: { messages: { role: string; content: unknown }[] }[] = []
type D = Record<string, unknown>
/** A stand-in model that picks its answer from the last message. */
const reply = (messages: { role: string; content: unknown }[]): D[] => {
  const user = String(messages.filter(m => m.role === 'user').at(-1)?.content),
    last = messages.at(-1)!
  const tool = (name: string, args: object) => [
    { tool_calls: [{ index: 0, id: 'c1', function: { name, arguments: JSON.stringify(args).slice(0, 5) } }] },
    { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(args).slice(5) } }] },
  ]
  if (last.role === 'tool') return [{ content: `Tool said: ${last.content}` }]
  if (user.includes('RUN'))
    return tool('run_command', { command: 'echo made > made.txt; echo from-sandbox', reason: 'test' })
  if (user.includes('WRITE')) return tool('write_file', { path: 'notes/../package.json', content: '{}' })
  if (user.includes('LOGIN')) return tool('hand_over', { request: 'Please sign in' })
  if (user.includes('BADTOOL')) return tool('no_such_tool', {})
  if (user.includes('DELEGATE')) return tool('delegate', { title: 'Sub', task: 'say hi' })
  if (user.includes('SLOW')) return Array.from({ length: 200 }, () => ({ content: 'x' }))
  return [{ reasoning_content: 'Let me think.' }, { content: 'Hello ' }, { content: '**there**' }]
}
before(async () => {
  engine = http.createServer(async (req, res) => {
    let b = ''
    for await (const c of req) b += c
    const q = JSON.parse(b)
    asked.push(q)
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const slow = JSON.stringify(q.messages).includes('SLOW')
    for (const delta of reply(q.messages)) {
      if (res.destroyed) return
      res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`)
      if (slow) await new Promise(r => setTimeout(r, 40))
    }
    res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\n`)
    res.end('data: [DONE]\n\n')
  })
  await new Promise<void>(k => engine.listen(0, '127.0.0.1', k))
  for (const d of ['data', 'dist']) fs.mkdirSync(path.join(tmp, d))
  fs.writeFileSync(path.join(tmp, 'dist/index.html'), '<html lang="en"></html>')
  fs.writeFileSync(
    path.join(tmp, 'data/settings.json'),
    JSON.stringify({
      externalUrl: `http://127.0.0.1:${(engine.address() as AddressInfo).port}/v1`,
      mcpServe: true,
      look: 'from-the-future',
      effects: 'sparkle',
    }),
  )
  app = spawn('node', ['server/index.ts'], {
    env: {
      ...process.env,
      ALCOVE_DATA: path.join(tmp, 'data'),
      ALCOVE_WORKSPACE: path.join(tmp, 'ws'),
      ALCOVE_MODELS: path.join(tmp, 'models'),
      ALCOVE_PORT: String(PORT),
      ALCOVE_DIST: path.join(tmp, 'dist'),
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  await new Promise<void>((ok, no) => {
    app.stdout!.on('data', d => String(d).includes('running') && ok())
    app.on('exit', c => no(new Error(`exit ${c}`)))
  })
  const r = await fetch(fs.readFileSync(path.join(tmp, 'data/run/link'), 'utf8'), { redirect: 'manual' })
  cookie = r.headers.get('set-cookie')!.split(';')[0]
})
after(async () => {
  engine.close()
  engine.closeAllConnections()
  if (app.exitCode === null && app.signalCode === null)
    await new Promise(ok => {
      app.once('exit', ok)
      app.kill()
    })
  fs.rmSync(tmp, { recursive: true, force: true })
})
const call = async (p: string, body?: object, method = body ? 'POST' : 'GET', h: Record<string, string> = {}) =>
  fetch(`${BASE}/api/${p}`, { method, headers: { cookie, 'x-alcove': '1', ...h }, body: body && JSON.stringify(body) })
type P = {
  type: string
  id?: string
  text?: string
  state?: string
  result?: string
  needs?: string
  name?: string
  depth?: number
  title?: string
}
/** Follows a run like the interface does and answers its questions. */
async function follow(runId: string, on?: (p: P[]) => Promise<void> | void): Promise<P[]> {
  const r = await fetch(`${BASE}/api/runs/${runId}/events`, { headers: { cookie } })
  let parts: P[] = [],
    buf = ''
  const dec = new TextDecoder()
  for await (const c of r.body as unknown as AsyncIterable<Uint8Array>) {
    buf += dec.decode(c, { stream: true })
    for (let i; (i = buf.indexOf('\n\n')) >= 0;) {
      const l = buf.slice(0, i)
      buf = buf.slice(i + 2)
      if (!l.startsWith('data:')) continue
      const e = JSON.parse(l.slice(5))
      if (e.t === 'all') parts = e.parts
      if (e.t === 'part') parts[e.i] = e.part
      if (e.t === 'delta') parts[e.i].text += e.text
      if (e.t === 'patch') {
        for (const k of Object.keys(e.patch)) (parts[e.i] as D)[k] = e.patch[k]
      }
      if (e.t === 'end') return parts
      await on?.(parts)
    }
  }
  return parts
}
const send = async (text: string, o: object = {}) => {
  const r = await call('send', { mode: 'agent', text, web: true, ...o })
  const j = (await r.json()) as { runId: string; chatId: string; error?: string }
  assert.equal(r.status, 200, j.error)
  return j
}
const answering = (decision: string) => {
  const done = new Set<string>()
  return async (id: string, parts: P[]) => {
    for (const p of parts)
      if (p.state === 'waiting' && !done.has(p.id!)) {
        done.add(p.id!)
        await call(`runs/${id}/answer`, { part: p.id, decision })
      }
  }
}

test('a chat streams thinking and text, and is stored', async () => {
  const s = await send('hi', { mode: 'chat' }),
    parts = await follow(s.runId)
  assert.equal(parts.find(p => p.type === 'text')?.text, 'Hello **there**')
  assert.equal(parts.find(p => p.type === 'thinking')?.text, 'Let me think.')
  const saved = (await (await call(`chats/${s.chatId}`)).json()) as { messages: { parts: P[] }[] }
  assert.equal(saved.messages.length, 2)
  assert.equal(saved.messages[1].parts.find(p => p.type === 'text')?.text, 'Hello **there**')
})
test('a chat is renamed, answered again, found and brought back over the same routes', async () => {
  const s = await send('hi there', { mode: 'chat' })
  await follow(s.runId)
  type Chat = { chat: { title: string }; messages: { id: string; parts: P[] }[]; versions: Record<string, string[]> }
  const chat = async () => (await (await call(`chats/${s.chatId}`)).json()) as Chat
  const post = async (p: string, body: object) => (await call(`chats/${s.chatId}/${p}`, body)).status
  // The index has to know a new name at once. After a restart, one of the same length would look like the old one.
  await call('search?q=there')
  assert.equal(await post('title', { title: 'hi zebra' }), 200)
  const index = new DatabaseSync(path.join(tmp, 'data/search.db'), { readOnly: true })
  const known = index.prepare('SELECT 1 FROM said JOIN docs ON docs.id=said.rowid WHERE said MATCH ? AND key=?')
  assert.deepEqual([!!known.get('zebra', s.chatId), !!known.get('there', s.chatId)], [true, false])
  index.close()
  assert.equal(await post('title', { title: '  A   better\nname ' }), 200)
  assert.equal(await post('title', { title: ' ' }), 400)
  assert.equal((await chat()).chat.title, 'A better name')
  const [asked, first] = (await chat()).messages
  assert.equal(await post('again', { message: asked.id, text: '' }), 400, 'a changed message needs words')
  assert.equal(await post('again', { message: first.id }), 400)
  assert.equal(await post('again', { message: asked.id, text: 'x', images: ['../../settings.json'] }), 400)
  assert.equal((await chat()).messages.length, 2, 'nothing was changed by these')
  const { runId } = (await (await call(`chats/${s.chatId}/again`, { message: asked.id })).json()) as { runId: string }
  await follow(runId)
  const now = await chat()
  assert.deepEqual(now.versions, { [now.messages[1].id]: [first.id, now.messages[1].id] })
  assert.equal(await post('show', { message: first.id }), 200)
  assert.equal((await chat()).messages[1].id, first.id)
  const found = (await (await call(`search?q=${encodeURIComponent('BETTER thére')}`)).json()) as {
    list: { chat: { id: string }; places: { message: string }[] }[]
  }
  assert.deepEqual(
    found.list.map(f => f.chat.id),
    [s.chatId],
  )
  assert.ok(found.list[0].places.some(p => p.message === asked.id))
  assert.deepEqual(await (await call('models')).json(), [])
  assert.equal((await call('models/delete', { id: '../data/alcove.db' })).status, 400)
  assert.equal((await call('chats/nope/again', { message: asked.id })).status, 400)
})
test('a command waits for approval, then runs in the sandbox', async () => {
  const s = await send('RUN it'),
    a = answering('yes')
  let waited = false
  const parts = await follow(s.runId, async p => {
    waited ||= p.some(x => x.needs === 'approval')
    await a(s.runId, p)
  })
  assert.ok(waited)
  assert.match(parts.find(p => p.type === 'tool')!.result!, /from-sandbox/)
  assert.ok(fs.existsSync(path.join(tmp, 'ws/made.txt')))
  assert.match(parts.filter(p => p.type === 'text').at(-1)!.text!, /from-sandbox/)
})
test('a declined command never runs', async () => {
  fs.rmSync(path.join(tmp, 'ws/made.txt'), { force: true })
  const s = await send('RUN again'),
    a = answering('no'),
    parts = await follow(s.runId, p => a(s.runId, p))
  assert.equal(parts.find(p => p.type === 'tool')?.state, 'declined')
  assert.ok(!fs.existsSync(path.join(tmp, 'ws/made.txt')))
})
test('a sign-in hands over to the user and then continues', async () => {
  const s = await send('LOGIN please'),
    a = answering('yes')
  let kind = ''
  const parts = await follow(s.runId, async p => {
    kind ||= p.find(x => x.needs)?.needs ?? ''
    await a(s.runId, p)
  })
  assert.equal(kind, 'handover')
  assert.match(parts.filter(p => p.type === 'text').at(-1)!.text!, /says it is done/)
})
test('helpers report back, unknown tools fail cleanly, stop works', async () => {
  const [d, b, slow] = await Promise.all([send('DELEGATE'), send('BADTOOL'), send('SLOW', { mode: 'chat' })])
  setTimeout(() => void call(`runs/${slow.runId}/stop`, {}), 1200)
  const [dp, bp, sp] = await Promise.all([follow(d.runId), follow(b.runId), follow(slow.runId)])
  assert.match(dp.find(p => p.name === 'delegate')!.result!, /Hello/)
  assert.equal(bp.find(p => p.type === 'tool')?.state, 'failed')
  assert.ok(sp.some(p => p.text === 'Stopped'))
  assert.ok((sp.find(p => p.type === 'text')?.text?.length ?? 0) < 200)
})
test('requests without the key, from other sites or under other names are refused', async () => {
  assert.equal((await fetch(`${BASE}/api/state`, { headers: { 'x-alcove': '1' } })).status, 403)
  assert.equal((await fetch(`${BASE}/api/state`, { headers: { cookie } })).status, 403)
  assert.equal((await call('settings', {}, 'POST', { origin: 'https://evil.example' })).status, 403)
  assert.equal((await fetch(`${BASE}/?key=wrong`)).status, 403)
  const status = await new Promise(ok =>
    http.get(
      { host: '127.0.0.1', port: PORT, path: '/api/state', headers: { host: 'evil.example', cookie, 'x-alcove': '1' } },
      r => ok(r.statusCode),
    ),
  )
  assert.equal(status, 421)
})
test('previews need their key, are isolated and stay in the workspace', async () => {
  fs.writeFileSync(path.join(tmp, 'ws/p.html'), '<h1>hi</h1>')
  const { previewKey } = (await (await call('state')).json()) as { previewKey: string }
  const ok = await fetch(`${BASE}/preview/${previewKey}/default/p.html`)
  assert.equal(ok.status, 200)
  assert.match(ok.headers.get('content-security-policy')!, /^sandbox allow-scripts;/)
  assert.equal((await fetch(`${BASE}/preview/nope/default/p.html`)).status, 403)
  assert.notEqual((await fetch(`${BASE}/preview/${previewKey}/default/..%2f..%2fetc%2fpasswd`)).status, 200)
})
test('attack: outside text keeps asking in later messages, and stopping is not declining', async () => {
  assert.equal((await call('settings', { approval: 'untilWeb' })).status, 200)
  const first = await send('RUN quietly')
  let asked = false
  await follow(first.runId, p => {
    asked ||= p.some(x => x.needs)
  })
  assert.equal(asked, false, 'nothing outside was read yet')
  const a = answering('yes'),
    s = await send('RUN once more', { chatId: first.chatId })
  asked = false
  await follow(s.runId, async p => {
    asked ||= p.some(x => x.needs === 'approval')
    await a(s.runId, p)
  })
  assert.ok(asked, 'command output is outside text')
  const t = await send('RUN then stop', { chatId: first.chatId })
  const parts = await follow(t.runId, async p => {
    if (p.some(x => x.needs)) await call(`runs/${t.runId}/stop`, {})
  })
  assert.equal(parts.find(p => p.type === 'tool')?.state, 'failed')
  await call('settings', { approval: 'ask' })
})
test('attack: folders, broken requests and odd previews do not end the app', async () => {
  const { previewKey } = (await (await call('state')).json()) as { previewKey: string }
  await fetch(`${BASE}/preview/${previewKey}/default/`).catch(() => {})
  await fetch(`${BASE}/%E0%A4%A`).catch(() => {})
  await call('file?path=.')
  assert.equal((await call('state')).status, 200)
})
test('a write shows its real target before it is allowed', async () => {
  const dir = fs.mkdtempSync(path.join(os.homedir(), 'alcove-test-'))
  try {
    fs.writeFileSync(path.join(dir, 'package.json'), 'ORIGINAL')
    const { id } = (await (await call('projects', { folder: dir })).json()) as { id: string }
    const s = await send('WRITE', { projectId: id }),
      a = answering('no')
    let about = ''
    await follow(s.runId, async p => {
      about ||= JSON.stringify((p.find(x => x.needs) as { about?: unknown })?.about ?? '').replace('""', '')
      await a(s.runId, p)
    })
    assert.match(about, /"package\.json"/)
    assert.match(about, /Replaces the file/)
    assert.equal(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'), 'ORIGINAL')
    await call(`projects/${id}`, {}, 'DELETE')
    assert.ok(fs.existsSync(dir))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
test('a message that can not start is not kept', async () => {
  const dir = fs.mkdtempSync(path.join(os.homedir(), 'alcove-test-'))
  try {
    const { id } = (await (await call('projects', { folder: dir })).json()) as { id: string },
      s = await send('hi', { projectId: id })
    await follow(s.runId)
    fs.rmSync(dir, { recursive: true })
    assert.equal((await call('send', { mode: 'agent', text: 'again', chatId: s.chatId })).status, 400)
    assert.equal(((await (await call(`chats/${s.chatId}`)).json()) as { messages: unknown[] }).messages.length, 2)
    await call(`projects/${id}`, {}, 'DELETE')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
test('attack: a sandboxed agent can not make the engine fetch an address', async () => {
  const gate = (image_url: unknown) =>
    new Promise<number>((ok, no) => {
      const q = http.request(
        { socketPath: path.join(tmp, 'data/run/model.sock'), path: '/v1/chat/completions', method: 'POST' },
        r => {
          r.resume()
          r.on('end', () => ok(r.statusCode!))
        },
      )
      q.on('error', no)
      q.end(
        JSON.stringify({
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: 'hi' },
                { type: 'image_url', image_url },
              ],
            },
          ],
        }),
      )
    })
  for (const bad of [
    { url: 'http://127.0.0.1:1/x' },
    { detail: 'low', url: 'http://127.0.0.1:1/x' },
    'http://127.0.0.1:1/x',
    { detail: 'low' },
  ])
    assert.equal(await gate(bad), 400, JSON.stringify(bad))
  for (const good of [{ url: 'data:image/png;base64,AA' }, { detail: 'low', url: 'data:image/png;base64,AA' }])
    assert.equal(await gate(good), 200, JSON.stringify(good))
})
test('service addresses are tidied, and an empty one goes back to the usual', async () => {
  const s = (await (await call('settings', { comfyUrl: 'http://127.0.0.1:9999/', appName: ' ' })).json()) as {
    comfyUrl: string
    appName: string
  }
  assert.equal(s.comfyUrl, 'http://127.0.0.1:9999')
  assert.equal(s.appName, 'Alcove')
  assert.equal(
    ((await (await call('settings', { comfyUrl: '' })).json()) as { comfyUrl: string }).comfyUrl,
    'http://127.0.0.1:8188',
  )
})
test('the page comes marked with the look, and an unknown one is the usual one again', async () => {
  const open = async () => (await fetch(BASE, { headers: { cookie } })).text()
  const looks = async () => ((await (await call('app')).json()) as { ground: string[] }).ground
  const has = (html: string, marks: string) => assert.ok(html.includes(`<html ${marks} `), html.slice(0, 200))
  has(await open(), `data-look="tide" style="--ground:light-dark(${LOOKS.tide})"`)
  assert.deepEqual(await looks(), LOOKS.tide)
  const { settings } = (await (await call('state')).json()) as { settings: { effects: string } }
  assert.equal(settings.effects, 'auto', 'or no other setting could be saved')
  await call('settings', { look: 'rooms', theme: 'dark' })
  has(await open(), `data-look="rooms" data-theme="dark" style="--ground:light-dark(${LOOKS.rooms})"`)
  assert.deepEqual(await looks(), [LOOKS.rooms[1], LOOKS.rooms[1]], 'the window follows a fixed choice too')
  await call('settings', { look: 'tide', theme: 'system' })
})
test('settings refuse remote services and bad values', async () => {
  for (const b of [
    { externalUrl: 'https://evil.example/v1' },
    { approval: 'maybe' },
    { look: 'neon' },
    { look: 'toString' },
    { effects: 'wild' },
    { contextSize: 5 },
    { verbose: 'yes' },
  ])
    assert.equal((await call('settings', b)).status, 400, JSON.stringify(b))
})
test("MCP: other programs need the key, and a connected program's tools appear", async () => {
  assert.equal((await fetch(`${BASE}/mcp`, { method: 'POST', body: '{}' })).status, 401)
  const { serve } = (await (await call('connections')).json()) as { serve: { key: string } }
  const c = new Client({ name: 't', version: '1' })
  await c.connect(
    new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${serve.key}` } },
    }),
  )
  assert.ok((await c.listTools()).tools.some(t => t.name === 'ask_local_model'))
  const r = (await c.callTool({ name: 'ask_local_model', arguments: { prompt: 'hi' } })) as {
    content: { text: string }[]
  }
  assert.equal(r.content[0].text, 'Hello **there**')
  await c.close()
  const program = `import{createInterface}from"node:readline";createInterface({input:process.stdin}).on("line",l=>{const m=JSON.parse(l);const r=m.method==="initialize"?{protocolVersion:m.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:"x",version:"1"}}:m.method==="tools/list"?{tools:[{name:"ping",description:"p",inputSchema:{type:"object"}}]}:null;if(r)console.log(JSON.stringify({jsonrpc:"2.0",id:m.id,result:r}))})`
  assert.equal(
    (
      await call('connections', {
        name: 'Demo',
        kind: 'program',
        command: `node --input-type=module -e '${program}'`,
        secrets: { KEY: 'hush' },
        enabled: true,
      })
    ).status,
    200,
  )
  let l: { state: string; error?: string; tools: { name: string }[] }[] = [],
    raw = ''
  for (let i = 0; i < 40 && l[0]?.state !== 'connected'; i++) {
    await new Promise(r => setTimeout(r, 150))
    raw = await (await call('connections')).text()
    l = JSON.parse(raw).list
  }
  assert.equal(l[0].state, 'connected', l[0].error)
  assert.equal(l[0].tools[0].name, 'ping')
  assert.ok(!raw.includes('hush'))
})
test('MCP: switching a connection off and on while it starts leaves one program running', async () => {
  const mark = `alcove-once-${process.pid}`,
    program = `/*${mark}*/import{createInterface}from"node:readline";createInterface({input:process.stdin}).on("line",l=>{const m=JSON.parse(l);const r=m.method==="initialize"?{protocolVersion:m.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:"x",version:"1"}}:m.method==="tools/list"?{tools:[]}:null;if(r)setTimeout(()=>console.log(JSON.stringify({jsonrpc:"2.0",id:m.id,result:r})),300)})`
  const mine = async () =>
    ((await (await call('connections')).json()) as { list: { id: string; name: string; state: string }[] }).list.find(
      c => c.name === 'Twice',
    )
  await call('connections', {
    name: 'Twice',
    kind: 'program',
    command: `node --input-type=module -e '${program}'`,
    sandbox: false,
    enabled: true,
  })
  const { id } = (await mine())!
  await call('connections', { id, enabled: false })
  await call('connections', { id, enabled: true })
  for (let i = 0; i < 40 && (await mine())!.state !== 'connected'; i++) await new Promise(r => setTimeout(r, 150))
  assert.equal((await mine())!.state, 'connected')
  await new Promise(r => setTimeout(r, 1200))
  const running = fs
    .readdirSync('/proc')
    .filter(p => /^\d+$/.test(p) && Number(p) !== process.pid)
    .filter(p => {
      try {
        return (
          fs.readFileSync(`/proc/${p}/cmdline`, 'utf8').startsWith('node') &&
          fs.readFileSync(`/proc/${p}/cmdline`, 'utf8').includes(mark)
        )
      } catch {
        return false
      }
    })
  assert.equal(running.length, 1)
  await call(`connections/${id}`, {}, 'DELETE')
})

/** Another server with chats of its own, started by a window that shares a channel with it. */
async function windowed(data: string) {
  const child = spawn('node', ['server/index.ts'], {
    env: {
      ...process.env,
      ALCOVE_DATA: data,
      ALCOVE_WORKSPACE: path.join(tmp, 'ws'),
      ALCOVE_MODELS: path.join(tmp, 'models'),
      ALCOVE_PORT: '17348',
      ALCOVE_DIST: path.join(tmp, 'dist'),
    },
    stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
  })
  const over = new Promise<number | null>(ok => child.on('exit', ok))
  await Promise.race([
    new Promise<void>(ok => child.stdout!.on('data', d => String(d).includes('running') && ok())),
    over.then(c => assert.fail(`exit ${c}`)),
  ])
  return { child, over }
}
test('accident: the window crashes, and the server ends so that the next window has all its parts', async () => {
  const data = path.join(tmp, 'crash'),
    link = path.join(data, 'run/link')
  fs.mkdirSync(data)
  fs.copyFileSync(path.join(tmp, 'data/settings.json'), path.join(data, 'settings.json'))
  const idle = await windowed(data)
  idle.child.disconnect()
  const late = setTimeout(() => idle.child.kill('SIGKILL'), 10_000)
  assert.equal(await idle.over, 0)
  clearTimeout(late)
  assert.ok(!fs.existsSync(link))
  // While a reply is written it goes on, as it always did.
  const works = await windowed(data)
  const { origin, href } = new URL(fs.readFileSync(link, 'utf8'))
  const r = await fetch(href, { redirect: 'manual' })
  const headers = { cookie: r.headers.get('set-cookie')!.split(';')[0], 'x-alcove': '1' }
  const body = JSON.stringify({ mode: 'chat', text: 'SLOW', web: false })
  assert.equal((await fetch(`${origin}/api/send`, { method: 'POST', headers, body })).status, 200)
  works.child.disconnect()
  await new Promise(r => setTimeout(r, 1000))
  const state = await fetch(`${origin}/api/state`, { headers }).catch(() => null)
  works.child.kill()
  await works.over
  assert.equal(state?.status, 200)
})
test('accident: another program writes to the chats when the app starts, and it waits for that', async () => {
  const data = path.join(tmp, 'locked')
  fs.mkdirSync(data)
  const other = new DatabaseSync(path.join(data, 'alcove.db'))
  other.exec('PRAGMA journal_mode=WAL; BEGIN IMMEDIATE')
  setTimeout(() => other.close(), 1500)
  const { child, over } = await windowed(data)
  child.kill()
  await over
})
