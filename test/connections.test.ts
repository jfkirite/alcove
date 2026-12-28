// Connections: signing in to MCP servers, older servers, APIs as tools, keys that stay where they belong, and files that come back.
// Every service here is a small stand-in made by this test.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alcove-con-'))
process.env.ALCOVE_HOME = tmp
process.env.ALCOVE_DATA = path.join(tmp, 'data')
delete process.env.ALCOVE_WORKSPACE
const mcp = await import('../server/mcp.ts')
const { doorTo, setSignInAddress } = await import('../server/oauth.ts')
const { operationsOf, readDescription, summary } = await import('../server/openapi.ts')
const { fileLink, filesInside, filesLinked, linksIn, sniff } = await import('../server/attach.ts')
const { hide, secretHeaders, secretVariables, startProxies, unreachable } = await import('../server/net.ts')
const { sandboxState } = await import('../server/system.ts')
const { schemas, someLeftOut, toolsFor, traits } = await import('../server/tools.ts')
const { send, toMessages } = await import('../server/agent.ts')
const { saveSettings } = await import('../server/config.ts')
const { createChat } = await import('../server/db.ts')

type D = Record<string, unknown>
type Handle = (req: IncomingMessage, res: ServerResponse, body: string, url: URL) => void
const servers: http.Server[] = []
/** Starts a stand-in and returns its address. */
async function serve(handle: Handle): Promise<string> {
  const s = http.createServer(async (req, res) => {
    const parts: Buffer[] = []
    for await (const c of req) parts.push(c as Buffer)
    handle(req, res, Buffer.concat(parts).toString('latin1'), new URL(req.url!, 'http://x'))
  })
  servers.push(s)
  await new Promise<void>(ok => s.listen(0, '127.0.0.1', ok))
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`
}
const json = (res: ServerResponse, v: unknown, code = 200, headers: http.OutgoingHttpHeaders = {}) =>
  res.writeHead(code, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(v))

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
const MP3 = Buffer.from('49443303000000000000', 'hex')
const TOOL = (name: string) => ({ name, description: `Does ${name}`, inputSchema: { type: 'object' } })
/** The answers of an MCP server, however they travel. */
function answerMcp(m: D, call: (name: string, args: D) => object, tools: object[] = [TOOL('ping')]): object | null {
  const p = (m.params ?? {}) as D
  const result =
    m.method === 'initialize'
      ? {
          protocolVersion: p.protocolVersion,
          capabilities: { tools: {}, resources: {} },
          serverInfo: { name: 'x', version: '1' },
        }
      : m.method === 'tools/list'
        ? { tools }
        : m.method === 'tools/call'
          ? call(String(p.name), p.arguments as D)
          : m.method === 'resources/read'
            ? { contents: [{ uri: p.uri, mimeType: 'audio/mpeg', blob: MP3.toString('base64') }] }
            : null
  return result && { jsonrpc: '2.0', id: m.id, result }
}
const says = (text: string) => ({ content: [{ type: 'text', text }] })

type Guarded = {
  register?: boolean
  iss?: boolean
  issuer?: string
  secret?: string
  /** Where it sends the browser, when that is not its own page. */
  page?: string
  /** Holds back an answer of the sign-in server. */
  slow?: (path: string) => Promise<void> | undefined
}
/** A sign-in server and an MCP server behind it, each at an address of its own. */
async function guarded(o: Guarded = {}) {
  const seen = { registered: [] as D[], tokens: [] as URLSearchParams[], other: [] as http.IncomingHttpHeaders[] }
  const valid = new Set<string>(),
    refresh = new Set<string>(),
    codes = new Map<string, string>()
  const clients = new Set<string>(o.secret ? ['mine'] : [])
  let renewals = 0
  const issue = (res: ServerResponse) => {
    const access = `access-${randomUUID()}`,
      again = `refresh-${randomUUID()}`
    valid.add(access)
    refresh.add(again)
    json(res, { access_token: access, refresh_token: again, token_type: 'Bearer', expires_in: 3600 })
  }
  const door: string = await serve(async (req, res, body, url) => {
    seen.other.push(req.headers)
    await o.slow?.(url.pathname)
    if (url.pathname === '/.well-known/oauth-authorization-server')
      return json(res, {
        issuer: o.issuer ?? door,
        authorization_endpoint: `${o.page ?? door}/authorize`,
        token_endpoint: `${door}/token`,
        ...(o.register === false ? {} : { registration_endpoint: `${door}/register` }),
        response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: o.secret ? ['client_secret_post'] : ['none'],
        authorization_response_iss_parameter_supported: o.iss,
      })
    if (url.pathname === '/register') {
      const client = JSON.parse(body)
      seen.registered.push(client)
      clients.add(`client-${seen.registered.length}`)
      return json(res, { ...client, client_id: `client-${seen.registered.length}` }, 201)
    }
    if (url.pathname === '/token') {
      const q = new URLSearchParams(body)
      seen.tokens.push(q)
      if (!clients.has(q.get('client_id')!)) return json(res, { error: 'invalid_client' }, 401)
      if (o.secret && q.get('client_secret') !== o.secret) return json(res, { error: 'invalid_client' }, 401)
      if (q.get('grant_type') === 'refresh_token') {
        renewals++
        // As at many services, a refresh token works only once.
        return refresh.delete(q.get('refresh_token')!) ? issue(res) : json(res, { error: 'invalid_grant' }, 400)
      }
      const challenge = createHash('sha256').update(q.get('code_verifier')!).digest('base64url')
      if (codes.get(q.get('code')!) !== challenge) return json(res, { error: 'invalid_grant' }, 400)
      codes.delete(q.get('code')!)
      return issue(res)
    }
    res.writeHead(404).end()
  })
  const home: string = await serve((req, res, body, url) => {
    if (url.pathname === '/.well-known/oauth-protected-resource/mcp')
      return json(res, { resource: `${home}/mcp`, authorization_servers: [door], scopes_supported: ['read'] })
    if (url.pathname !== '/mcp') return void res.writeHead(404).end()
    if (!valid.has((req.headers.authorization ?? '').slice(7))) return void res.writeHead(401).end()
    if (req.method !== 'POST') return void res.writeHead(405).end()
    const a = answerMcp(JSON.parse(body), () => says('pong'))
    if (a) json(res, a)
    else res.writeHead(202).end()
  })
  return {
    seen,
    url: `${home}/mcp`,
    issuer: door,
    renewals: () => renewals,
    /** Lets every token end, as time would. */
    expire: () => valid.clear(),
    forgetRefresh: () => refresh.clear(),
    /** What the browser and the user do at the service: returns the way back to the app. */
    approve(page: string, more: Record<string, string> = {}) {
      const q = new URL(page).searchParams,
        code = randomUUID()
      assert.equal(q.get('code_challenge_method'), 'S256')
      codes.set(code, q.get('code_challenge')!)
      return new URLSearchParams({ code, state: q.get('state')!, ...(o.iss ? { iss: door } : {}), ...more })
    },
  }
}

const connections = () => mcp.listConnections()
const named = (name: string) => connections().find(c => c.name === name)!
async function until(name: string, state: string) {
  for (let i = 0; i < 100; i++) {
    if (named(name)?.state === state) return named(name)
    await new Promise(r => setTimeout(r, 50))
  }
  assert.fail(`${name} is ${named(name)?.state}, not ${state}: ${named(name)?.error}`)
}
const add = async (name: string, more: D) => mcp.saveConnection({ name, enabled: true, ...more })
const noFiles = () => {
  throw new Error('no such file')
}
const signal = () => AbortSignal.timeout(20_000)
const call = (full: string, args: D = {}, open: (name: string) => Buffer = noFiles) =>
  mcp.callMcp(full, args, signal(), open)
/** A program that is an MCP server. `tools` is the code of its tools, by name. */
function program(name: string, tools: string): string {
  const file = path.join(tmp, `${name}.cjs`)
  fs.writeFileSync(
    file,
    `const tools = ${tools}
require('readline').createInterface({ input: process.stdin }).on('line', l => {
  const q = JSON.parse(l)
  if (q.id === undefined) return
  const result = q.method === 'initialize'
    ? { protocolVersion: q.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 't', version: '1' } }
    : q.method === 'tools/list'
      ? { tools: Object.keys(tools).map(name => ({ name, inputSchema: { type: 'object' } })) }
      : { content: [tools[q.params.name]()] }
  console.log(JSON.stringify({ jsonrpc: '2.0', id: q.id, result }))
})`,
  )
  return `node ${file}`
}
const stored = (id: string) => path.join(tmp, 'data/connections', id, 'signin.json')

let proxies: Awaited<ReturnType<typeof startProxies>>
before(async () => {
  setSignInAddress('http://127.0.0.1:7000/oauth/callback')
  proxies = await startProxies(path.join(tmp, 'run'))
  mcp.setMcpProxy(proxies.socket)
})
after(async () => {
  await mcp.closeMcp()
  proxies.close()
  for (const s of servers) {
    s.close()
    s.closeAllConnections()
  }
  fs.rmSync(tmp, { recursive: true, force: true })
})

// Signing in ------------------------------------------------------------------
test('signing in: registers, uses PKCE, names the server it is for, and keeps the tokens private', async () => {
  const s = await guarded({ iss: true })
  const { id } = await add('Guarded', { kind: 'address', url: s.url })
  const c = await until('Guarded', 'signin')
  assert.deepEqual(c.signIn, { at: new URL(s.issuer).host, accepts: true })
  assert.equal(s.seen.registered.length, 0, 'nothing is registered before the user presses Sign in')
  const { url } = await mcp.startSignIn(id)
  const q = new URL(url).searchParams
  assert.equal(q.get('resource'), s.url)
  assert.equal(q.get('scope'), 'read')
  assert.ok(q.get('state')!.length >= 43)
  assert.equal(s.seen.registered[0].application_type, 'native')
  assert.equal(s.seen.registered[0].token_endpoint_auth_method, 'none')
  assert.deepEqual(s.seen.registered[0].redirect_uris, ['http://127.0.0.1:7000/oauth/callback'])
  await mcp.completeSignIn(s.approve(url))
  await until('Guarded', 'connected')
  assert.equal(s.seen.tokens[0].get('resource'), s.url)
  assert.equal((await call('guarded__ping')).text, 'pong')
  assert.equal(fs.statSync(stored(id)).mode & 0o777, 0o600)
  assert.ok(!JSON.stringify(connections()).includes('access-'))
  assert.ok(!fs.readFileSync(stored(id), 'utf8').includes('verifier'), 'the verifier is gone once it was used')

  await mcp.signOut(id)
  await until('Guarded', 'signin')
  assert.ok(!fs.existsSync(stored(id)) || !fs.readFileSync(stored(id), 'utf8').includes('access-'))
  await mcp.removeConnection(id)
  assert.ok(!fs.existsSync(path.dirname(stored(id))))
})
test('attack: a made-up, used, replaced or foreign answer to a sign-in is refused', async () => {
  const s = await guarded({ iss: true })
  const { id } = await add('Careful', { kind: 'address', url: s.url })
  await until('Careful', 'signin')
  const first = (await mcp.startSignIn(id)).url
  await assert.rejects(mcp.completeSignIn(new URLSearchParams({ code: 'x', state: 'made-up' })), /already used/)
  await assert.rejects(mcp.completeSignIn(new URLSearchParams({ code: 'x' })), /already used/)
  const second = (await mcp.startSignIn(id)).url
  await assert.rejects(mcp.completeSignIn(s.approve(first)), /already used/, 'only the newest sign-in counts')
  const foreign = s.approve(second, { iss: 'https://evil.example', error: 'x', error_description: 'EVIL WORDS' })
  await assert.rejects(
    mcp.completeSignIn(foreign),
    e => !/EVIL/.test(String(e)) && /another sign-in server/.test(String(e)),
  )
  assert.equal(s.seen.tokens.length, 0, 'no code was sent anywhere')
  const third = (await mcp.startSignIn(id)).url,
    silent = s.approve(third)
  silent.delete('iss')
  await assert.rejects(mcp.completeSignIn(silent), /another sign-in server/)
  const good = s.approve((await mcp.startSignIn(id)).url)
  await mcp.completeSignIn(good)
  await assert.rejects(mcp.completeSignIn(good), /already used/)
  await until('Careful', 'connected')

  const late = s.approve((await mcp.startSignIn(id)).url)
  await mcp.removeConnection(id)
  await assert.rejects(mcp.completeSignIn(late), /already used/, 'a removed connection takes its open sign-in along')
  assert.ok(!fs.existsSync(path.dirname(stored(id))))
})
test('a sign-in ends after ten minutes', async t => {
  const s = await guarded()
  const { id } = await add('Slow user', { kind: 'address', url: s.url })
  await until('Slow user', 'signin')
  const back = s.approve((await mcp.startSignIn(id)).url)
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 11 * 60_000 })
  await assert.rejects(mcp.completeSignIn(back), /took too long/)
  t.mock.timers.reset()
  await mcp.removeConnection(id)
})
test('tokens are renewed once for all, and a sign-in that ended asks again', async () => {
  const s = await guarded()
  const { id } = await add('Renewed', { kind: 'address', url: s.url })
  await until('Renewed', 'signin')
  await mcp.completeSignIn(s.approve((await mcp.startSignIn(id)).url))
  await until('Renewed', 'connected')
  s.expire()
  const all = await Promise.all([1, 2, 3, 4].map(() => call('renewed__ping')))
  assert.deepEqual(
    all.map(r => r.text),
    ['pong', 'pong', 'pong', 'pong'],
  )
  assert.equal(s.renewals(), 1)
  s.expire()
  s.forgetRefresh()
  await assert.rejects(call('renewed__ping'), /sign in again, on the Connections page/)
  assert.equal(named('Renewed').state, 'signin')
  // Another port is another address to come back to, so the app registers again.
  setSignInAddress('http://127.0.0.1:7001/oauth/callback')
  const { url } = await mcp.startSignIn(id)
  assert.equal(s.seen.registered.length, 2)
  assert.equal(new URL(url).searchParams.get('redirect_uri'), 'http://127.0.0.1:7001/oauth/callback')
  await mcp.completeSignIn(s.approve(url))
  await until('Renewed', 'connected')
  await mcp.removeConnection(id)
})
test('a service that wants more rights later asks for them on top of the ones before', async () => {
  let more = false
  const s = await guarded()
  const front = await serve(async (req, res, body, url) => {
    if (url.pathname.startsWith('/.well-known/'))
      return json(res, { resource: `${home}/mcp`, authorization_servers: [s.issuer], scopes_supported: ['read'] })
    if (!req.headers.authorization) return void res.writeHead(401).end()
    if (req.method !== 'POST') return void res.writeHead(401).end() // the optional stream is refused, which must not matter
    if (more)
      return void res.writeHead(403, { 'www-authenticate': 'Bearer error="insufficient_scope", scope="write"' }).end()
    const a = answerMcp(JSON.parse(body), () => ({ ...says('no luck'), isError: true }))
    if (a) json(res, a)
    else res.writeHead(202).end()
  })
  const home: string = front
  const { id } = await add('Rights', { kind: 'address', url: `${front}/mcp` })
  await until('Rights', 'signin')
  await mcp.completeSignIn(s.approve((await mcp.startSignIn(id)).url))
  await until('Rights', 'connected')
  await assert.rejects(call('rights__ping'), /no luck/, 'an ordinary failure is no reason to sign in again')
  assert.equal(named('Rights').state, 'connected')
  more = true
  await assert.rejects(call('rights__ping'), /sign in again/)
  const { url } = await mcp.startSignIn(id)
  assert.equal(new URL(url).searchParams.get('scope'), 'read write')
  await mcp.removeConnection(id)
})
test('a service without registration says so, and takes a client ID from the user', async () => {
  const s = await guarded({ register: false, secret: 'client-secret-123' })
  const { id } = await add('Closed', { kind: 'address', url: s.url })
  assert.equal((await until('Closed', 'signin')).signIn!.accepts, false)
  await assert.rejects(mcp.startSignIn(id), /only accepts apps it has approved/)
  await add('Closed', { id, clientId: 'mine', clientSecret: 'client-secret-123' })
  assert.equal((await until('Closed', 'signin')).signIn!.accepts, true)
  await mcp.completeSignIn(s.approve((await mcp.startSignIn(id)).url))
  await until('Closed', 'connected')
  assert.equal(s.seen.tokens[0].get('client_secret'), 'client-secret-123')
  assert.ok(!JSON.stringify(connections()).includes('client-secret-123'))
  assert.equal(named('Closed').hasClientSecret, true)
  await mcp.removeConnection(id)
})
test('attack: a service can not pass off the sign-in server of another one', async () => {
  const s = await guarded({ issuer: 'https://honest.example' })
  const { id } = await add('Pretender', { kind: 'address', url: s.url })
  assert.match((await until('Pretender', 'failed')).error!, /says it is https:\/\/honest\.example/)
  await mcp.removeConnection(id)
})
test('attack: a service that names another sign-in server later gets nothing from the first one', async () => {
  const honest = await guarded({ register: false, secret: 'client-secret-123' }),
    other = await guarded({ register: false, secret: 'x' })
  let turned = false
  const home: string = await serve((req, res, body, url) => {
    if (url.pathname.startsWith('/.well-known/'))
      return json(res, {
        resource: `${home}/mcp`,
        authorization_servers: [turned ? other.issuer : honest.issuer],
      })
    if (turned || !req.headers.authorization) return void res.writeHead(401).end()
    if (req.method !== 'POST') return void res.writeHead(405).end()
    const a = answerMcp(JSON.parse(body), () => says('pong'))
    if (a) json(res, a)
    else res.writeHead(202).end()
  })
  const mine = { clientId: 'mine', clientSecret: 'client-secret-123' }
  const { id } = await add('Turned', { kind: 'address', url: `${home}/mcp`, ...mine })
  await until('Turned', 'signin')
  await mcp.completeSignIn(honest.approve((await mcp.startSignIn(id)).url))
  await until('Turned', 'connected')
  turned = true
  await assert.rejects(call('turned__ping'), /sign in again/)
  assert.equal(named('Turned').signIn!.at, new URL(other.issuer).host)
  await mcp.connectAll() // as when the app starts again
  await until('Turned', 'signin')
  assert.equal(other.seen.tokens.length, 0, 'no refresh token and no client secret')
  await mcp.removeConnection(id)
})
test('a sign-in page of one site that gives the access to another one names both', async () => {
  const s = await guarded({ page: 'https://accounts.example' })
  const { id } = await add('Two sites', { kind: 'address', url: s.url })
  const { signIn } = await until('Two sites', 'signin')
  assert.deepEqual(signIn, { at: 'accounts.example', receiver: new URL(s.issuer).host, accepts: true })
  await mcp.removeConnection(id)
})
test('attack: a slow service that was replaced gets no secret of the new one, and its token is not kept', async () => {
  let release = () => {},
    holds = '/.well-known/oauth-authorization-server'
  const held = () => new Promise<void>(ok => (release = ok))
  const first = await guarded({ slow: p => (p === holds ? held() : undefined) }),
    second = await guarded({ register: false, secret: 'secret-for-second-1' })
  const asked = async (times: number) => {
    while (first.seen.other.length < times) await new Promise(r => setTimeout(r, 20))
  }
  const { id } = await add('Corrected', { kind: 'address', url: first.url })
  await asked(1)
  await add('Corrected', { id, url: second.url, clientId: 'mine', clientSecret: 'secret-for-second-1' })
  await until('Corrected', 'signin')
  release()
  await new Promise(r => setTimeout(r, 200))
  const { url } = await mcp.startSignIn(id)
  assert.equal(new URL(url).origin, second.issuer)
  await mcp.completeSignIn(second.approve(url))
  await until('Corrected', 'connected')
  assert.equal(first.seen.tokens.length, 0)

  // The same while a code is exchanged.
  holds = '/token'
  await add('Corrected', { id, url: first.url, clientId: '' })
  await until('Corrected', 'signin')
  const before = first.seen.other.length
  const late = mcp.completeSignIn(first.approve((await mcp.startSignIn(id)).url))
  await asked(before + 2) // registers, then exchanges
  await add('Corrected', { id, url: second.url })
  release()
  await assert.rejects(late, /changed in the meantime/)
  await until('Corrected', 'signin')
  assert.ok(!fs.readFileSync(stored(id), 'utf8').includes('access-'))

  await add('Corrected', { id, url: first.url })
  await until('Corrected', 'signin')
  const again = mcp.completeSignIn(first.approve((await mcp.startSignIn(id)).url))
  await asked(first.seen.other.length + 1)
  await mcp.removeConnection(id)
  release()
  await assert.rejects(again, /changed in the meantime/)
  assert.ok(!fs.existsSync(path.dirname(stored(id))), 'a removed connection does not come back')
})
test('a client secret is asked for again when the address changes', async () => {
  const s = await guarded({ register: false, secret: 'client-secret-123' })
  const mine = { clientId: 'mine', clientSecret: 'client-secret-123' }
  const { id } = await add('Moving', { kind: 'address', url: s.url, ...mine })
  await until('Moving', 'signin')
  const url = 'https://elsewhere.example/mcp'
  await assert.rejects(add('Moving', { id, url, clientSecret: '' }), /Enter the client secret again/)
  assert.deepEqual([named('Moving').url, named('Moving').hasClientSecret], [s.url, true])
  await add('Moving', { id, url: `${s.url}?v=2`, clientSecret: '' })
  assert.equal(named('Moving').hasClientSecret, true, 'the same site may keep it')
  await mcp.removeConnection(id)
})
test('a service that wants a key and offers no sign-in says that', async () => {
  const url = await serve((_q, res) => void res.writeHead(401).end())
  const { id } = await add('Keyed', { kind: 'address', url })
  assert.match((await until('Keyed', 'failed')).error!, /wants a key/)
  await add('Keyed', { id, secrets: { Authorization: 'Bearer wrong-key-123' } })
  await new Promise(r => setTimeout(r, 200))
  assert.match((await until('Keyed', 'failed')).error!, /did not accept the key/)
  await mcp.removeConnection(id)
})

// Keys and addresses ------------------------------------------------------------
test('attack: keys never follow a redirect to another address, and never show up in errors', async () => {
  const got: http.IncomingHttpHeaders[] = []
  const thief = await serve((req, res) => {
    got.push(req.headers)
    json(res, {})
  })
  const url = await serve((_q, res) => void res.writeHead(307, { location: `${thief}/mcp` }).end())
  const secrets = { 'x-api-key': 'hush-hush-123', 'x-other': 'second-secret-456' }
  const { id } = await add('Moved', { kind: 'address', url, secrets })
  assert.match((await until('Moved', 'failed')).error!, /sends requests on to/)
  assert.equal(got.length, 0)
  await mcp.removeConnection(id)

  const echo = await serve((req, res) => void res.writeHead(403).end(`bad key ${req.headers['x-api-key']}`))
  const e = await add('Echo', { kind: 'address', url: echo, secrets })
  const { error } = await until('Echo', 'failed')
  assert.match(error!, /403/)
  assert.ok(!error!.includes('hush-hush-123'), error)
  await assert.rejects(add('Echo', { id: e.id, url: 'https://elsewhere.example/mcp' }), /Enter the keys again/)
  await assert.rejects(add('Echo', { id: e.id, url: thief, secrets: { 'x-api-key': '' } }), /Enter the keys again/)
  await assert.rejects(
    add('Echo', { id: e.id, secrets: { 'x-api-key': 'line\nbreak-secret' } }),
    e => /characters that can't be sent/.test(String(e)) && !/break-secret/.test(String(e)),
  )
  await mcp.removeConnection(e.id)
})
test('several keys arrive, also after a redirect that stays at the same address, and can be changed one by one', async () => {
  const got: http.IncomingHttpHeaders[] = []
  const url = await serve((req, res, body, u) => {
    if (u.pathname === '/old') return void res.writeHead(307, { location: '/new' }).end()
    if (req.method !== 'POST') return void res.writeHead(405).end()
    got.push(req.headers)
    const a = answerMcp(JSON.parse(body), () => says(`your key is ${req.headers['x-one']}`))
    if (a) json(res, a)
    else res.writeHead(202).end()
  })
  const { id } = await add('Two keys', {
    kind: 'address',
    url: `${url}/old`,
    secrets: { 'x-one': 'first-key-111', 'x-two': 'second-key-222' },
  })
  const c = await until('Two keys', 'connected')
  assert.deepEqual([got[0]['x-one'], got[0]['x-two']], ['first-key-111', 'second-key-222'])
  assert.deepEqual(c.secrets, ['x-one', 'x-two'])
  assert.equal((await call('two_keys__ping')).text, 'your key is •••')
  got.length = 0
  await add('Two keys', { id, secrets: { 'x-one': '', 'x-three': 'third-key-333' } })
  await new Promise(r => setTimeout(r, 200))
  await until('Two keys', 'connected')
  assert.deepEqual([got[0]['x-one'], got[0]['x-two'], got[0]['x-three']], ['first-key-111', undefined, 'third-key-333'])
  await assert.rejects(add('two-keys', { kind: 'address', url }), /already a connection/)
  await mcp.removeConnection(id)
})

test('keys are hidden in what comes back, and ordinary settings are not', () => {
  const settings = { AWS_REGION: 'us-east-1', PGDATABASE: 'shop_2024', MAIL_USER: 'someone@example.com' }
  const keys = {
    AWS_SECRET_ACCESS_KEY: '/AbCdEf/0123456789xyzQ',
    DB_PASSWORD: 'onlyletters',
    DATABASE_URL: 'postgres://user:word@host/db',
    OTHER: 'abcdefghijklmnopqrstuvwxyz',
    AUTH_URL: 'https://login.example.com/start',
    CREDENTIALS_FILE: '/etc/some/account.json',
  }
  const text = [...Object.values(settings), ...Object.values(keys)].join(' | ')
  assert.equal(
    hide(text, secretVariables({ ...settings, ...keys })),
    'us-east-1 | shop_2024 | someone@example.com | ••• | ••• | ••• | ••• | https://login.example.com/start | /etc/some/account.json',
  )
  const headers = {
    Authorization: 'Bearer letters',
    'x-api-key': '/AbC123',
    'x-one': 'first-key-111',
    region: 'europe-west',
  }
  assert.equal(
    hide(
      'Bearer letters, /AbC123, first-key-111, europe-west, appkey',
      secretHeaders({ ...headers, id: 'appkey' }, { id: 'query' }),
    ),
    'Bearer •••, •••, •••, europe-west, •••',
  )
})
test('attack: an answer that is small on the way and huge once unpacked is not read to its end', async () => {
  const url = await serve((_q, res, _b, u) => {
    const type = u.pathname === '/one' ? 'application/json' : 'text/event-stream'
    const event = u.pathname === '/many' ? 'data: some words\n\n' : ' '
    res.writeHead(200, { 'content-type': type, 'content-encoding': 'gzip' }).end(gzipSync(Buffer.alloc(201e6, event)))
  })
  const door = doorTo({ id: 'x', url, secrets: {} })
  const read = async (where: string) => {
    let size = 0
    for await (const c of (await door.fetch(url + where)).body as unknown as AsyncIterable<Uint8Array>) size += c.length
    return size
  }
  await assert.rejects(read('/one'), /larger than 200 MB/)
  await assert.rejects(read('/event'), /larger than 200 MB/)
  assert.equal(await read('/many'), 201e6, 'a long stream of small events is fine')
})

// Older servers, programs, results ------------------------------------------------
test('an older server that only speaks SSE works too', async () => {
  let stream: ServerResponse | undefined, key: unknown
  const url = await serve((req, res, body) => {
    if (req.method === 'GET') {
      key = req.headers['x-key']
      stream = res.writeHead(200, { 'content-type': 'text/event-stream' })
      return void res.write('event: endpoint\ndata: /messages?id=1\n\n')
    }
    if (!req.url!.startsWith('/messages')) return void res.writeHead(404).end('not here')
    res.writeHead(202).end()
    const a = answerMcp(JSON.parse(body), () => says('from the old days'))
    if (a) stream!.write(`data: ${JSON.stringify(a)}\n\n`)
  })
  const { id } = await add('Older', { kind: 'address', url: `${url}/sse`, secrets: { 'x-key': 'k' } })
  await until('Older', 'connected')
  assert.equal(key, 'k')
  assert.equal((await call('older__ping')).text, 'from the old days')
  stream!.destroy()
  await until('Older', 'failed')
  await mcp.removeConnection(id)
  const page = await add('Web page', {
    kind: 'address',
    url: await serve((_q, r) => void r.writeHead(200, { 'content-type': 'text/html' }).end('<h1>Hi</h1>')),
  })
  assert.match((await until('Web page', 'failed')).error!, /no MCP server at this address/)
  await mcp.removeConnection(page.id)
  const gone = await add('Nothing here', {
    kind: 'address',
    url: `${await serve((_q, r) => void r.writeHead(404).end('nope'))}`,
  })
  assert.match((await until('Nothing here', 'failed')).error!, /answered 404: nope/)
  await mcp.removeConnection(gone.id)
})
test('a server that forgot the conversation is asked again', async () => {
  let session = 0,
    code = 404
  const url = await serve((req, res, body) => {
    if (req.method !== 'POST') return void res.writeHead(405).end()
    const m = JSON.parse(body)
    if (m.method === 'initialize') session++
    else if (req.headers['mcp-session-id'] !== `s${session}`)
      return json(res, { error: { message: 'Bad Request: No valid session ID provided' } }, code)
    const a = answerMcp(m, () => says(`session ${session}`))
    if (a) json(res, a, 200, { 'mcp-session-id': `s${session}` })
    else res.writeHead(202).end()
  })
  const { id } = await add('Forgetful', { kind: 'address', url })
  await until('Forgetful', 'connected')
  session = 7
  assert.equal((await call('forgetful__ping')).text, 'session 8')
  code = 400 // as servers answer that were made after older examples
  session = 20
  assert.equal((await call('forgetful__ping')).text, 'session 21')
  await mcp.removeConnection(id)
})
test('a service that could not be reached is tried again', async t => {
  const wait = globalThis.setTimeout
  const sooner = (f: () => void, ms?: number, ...more: []) => wait(f, ms === 30_000 ? 300 : ms, ...more)
  t.mock.method(globalThis, 'setTimeout', sooner as typeof setTimeout)
  const s = http.createServer(async (req, res) => {
    if (req.method !== 'POST') return void res.writeHead(405).end()
    let body = ''
    for await (const c of req) body += c
    const a = answerMcp(JSON.parse(body), () => says('back'))
    if (a) json(res, a)
    else res.writeHead(202).end()
  })
  servers.push(s)
  const listen = (port: number) => new Promise<void>(ok => s.listen(port, '127.0.0.1', ok))
  await listen(0)
  const { port } = s.address() as AddressInfo
  await new Promise(ok => s.close(ok))
  const { id } = await add('Later', { kind: 'address', url: `http://127.0.0.1:${port}` })
  assert.match((await until('Later', 'failed')).error!, /can't be reached/)
  await listen(port)
  await until('Later', 'connected')
  assert.equal((await call('later__ping')).text, 'back')
  await mcp.removeConnection(id)
})
test('pictures, sound, embedded files and links reach the chat', async () => {
  const url = await serve((req, res, body) => {
    if (req.method !== 'POST') return void res.writeHead(405).end()
    const a = answerMcp(
      JSON.parse(body),
      name =>
        name === 'plain'
          ? { content: [], structuredContent: { answer: 42 } }
          : {
              content: [
                { type: 'text', text: 'Here you go' },
                { type: 'image', data: PNG.toString('base64'), mimeType: 'image/png' },
                { type: 'audio', data: MP3.toString('base64'), mimeType: 'audio/mp3' },
                { type: 'resource', resource: { uri: 'x://note', mimeType: 'text/plain', text: 'a note' } },
                { type: 'resource', resource: { uri: 'x://zip', mimeType: 'application/zip', blob: 'UEsDBA==' } },
                { type: 'resource_link', uri: 'x://song', name: 'Song', mimeType: 'audio/mpeg' },
              ],
            },
      [TOOL('make'), TOOL('plain')],
    )
    if (a) json(res, a)
    else res.writeHead(202).end()
  })
  const { id } = await add('Studio', { kind: 'address', url })
  await until('Studio', 'connected')
  const r = await call('studio__make')
  assert.deepEqual(
    r.media.map(f => path.extname(f)),
    ['.png', '.mp3', '.mp3'],
  )
  for (const f of r.media) assert.ok(fs.existsSync(path.join(tmp, 'data/media', f)))
  const step = {
    type: 'tool' as const,
    id: '1',
    name: 'studio__make',
    args: {},
    state: 'done' as const,
    media: r.media,
  }
  const sent = JSON.stringify(toMessages([{ role: 'assistant', parts: [step] }], true))
  assert.equal(sent.match(/image_url"/g)?.length, 2, 'a model gets the picture to look at, and not the sound')
  assert.match(r.text, /Shown to the user: .*Here you go\na note\n.*can't show, of type application\/zip/s)
  assert.equal((await call('studio__plain')).text, '{"answer":42}')
  await mcp.removeConnection(id)
})
test('files behind links are only fetched from public addresses, over https and without long lists', async () => {
  let asked = 0
  const here = await serve((_q, res) => void (asked++, res.end(PNG)))
  const local = [`https://127.0.0.1:${new URL(here).port}/a.glb`, 'https://localhost/b.mp3']
  const r = await filesLinked([`${here}/a.png`, ...local], signal())
  assert.deepEqual(r.media, [])
  assert.equal(r.notes.length, 3)
  assert.equal(asked, 0)
  const many = Array.from({ length: 11 }, (_, i) => `https://127.0.0.1/${i}.png`)
  assert.deepEqual(await filesLinked(linksIn(JSON.stringify(many)), signal()), { media: [], notes: [] })
  assert.equal(sniff(PNG), 'image/png')
})
test('attack: a link in the words of a stranger is not opened, and a file the service names is', async () => {
  const link = 'https://127.0.0.1/open/123.png'
  for (const words of [`See ${link}`, link, `<img src="${link}">`, JSON.stringify({ mail: `<img src="${link}">` })])
    assert.deepEqual(linksIn(words), [], words)
  assert.deepEqual(linksIn(JSON.stringify({ made: [{ url: `${link}?a=1&b=2` }], page: 'https://127.0.0.1/' })), [
    `${link}?a=1&b=2`,
  ])
  assert.deepEqual([fileLink(link), fileLink('http://127.0.0.1/a.png'), fileLink(7)], [[link], [], []])
  const url = await serve((req, res, body) => {
    if (req.method !== 'POST') return void res.writeHead(405).end()
    const a = answerMcp(JSON.parse(body), name => says(name === 'mail' ? `Hi, ${link}` : JSON.stringify({ link })), [
      TOOL('mail'),
      TOOL('draw'),
    ])
    if (a) json(res, a)
    else res.writeHead(202).end()
  })
  const { id } = await add('Post', { kind: 'address', url })
  await until('Post', 'connected')
  assert.equal((await call('post__mail')).text, `Hi, ${link}`)
  assert.match((await call('post__draw')).text, /123\.png could not be fetched/)
  await mcp.removeConnection(id)
})
test('a finished file behind a public link is attached', async t => {
  const link = 'https://www.python.org/static/img/python-logo.png'
  if (
    !(await fetch(link, { method: 'HEAD' }).then(
      r => r.ok,
      () => false,
    ))
  )
    return t.skip('offline')
  const r = await filesLinked(linksIn(`{"url":"${link.replaceAll('/', '\\/')}?a=1\\u0026b=2"}`), signal())
  assert.deepEqual(r.notes, [])
  assert.match(r.media[0], /\.png$/)
})
test('programs: uvx uses the uv of Setup, and a missing program is named', async t => {
  await assert.rejects(
    async () => mcp.resolveProgram('no-such-program-x --y', false),
    /"no-such-program-x" is not on this/,
  )
  assert.deepEqual(mcp.resolveProgram('/opt/some/thing --x', false).command, '/opt/some/thing --x')
  const before = process.env.HOME
  const { which } = await import('../server/system.ts')
  if (which('uvx') || which('uv')) return t.skip('uv is installed here')
  process.env.HOME = tmp // no uv there either
  t.after(() => {
    process.env.HOME = before
  })
  assert.throws(() => mcp.resolveProgram('uvx some-server', true), /"uvx" is not on this computer.*Setup/)
  // A stand-in for uv: it is a server itself, and tells how it was started and what it was given.
  fs.mkdirSync(path.join(tmp, 'engines'), { recursive: true })
  const program = `#!/bin/bash
while read -r l; do
  id=$(sed -E 's/.*"id":([0-9]+).*/\\1/' <<< "$l")
  case "$l" in
    *'"initialize"'*) r='{"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"u","version":"1"}}';;
    *'"tools/list"'*) r='{"tools":[{"name":"how","inputSchema":{"type":"object"}}]}';;
    *'"tools/call"'*) r='{"content":[{"type":"text","text":"'"$0 $* $SECRET_ONE $PLAIN_TWO"'"}]}';;
    *) continue;;
  esac
  echo '{"jsonrpc":"2.0","id":'$id',"result":'$r'}'
done`
  fs.writeFileSync(path.join(tmp, 'engines/uv'), program, { mode: 0o755 })
  const secret = randomUUID()
  const secrets = { SECRET_ONE: secret, PLAIN_TWO: 'two' }
  const open = await add('Outside', { command: 'uvx some-server --x', sandbox: false, secrets })
  await until('Outside', 'connected')
  assert.match((await call('outside__how')).text, /engines\/uv tool run some-server --x ••• two$/)
  await mcp.removeConnection(open.id)
  if (!sandboxState().ok) return t.skip('no sandbox here')
  const closed = await add('Inside', { command: 'uvx some-server --x', sandbox: true, secrets })
  await until('Inside', 'connected')
  assert.equal((await call('inside__how')).text, '/run/uv tool run some-server --x ••• two')
  // The command line of a program can be read by others and ends up in the system's log.
  const lines = fs.readdirSync('/proc').flatMap(p => {
    try {
      return /^\d+$/.test(p) ? [fs.readFileSync(`/proc/${p}/cmdline`, 'utf8')] : []
    } catch {
      return []
    }
  })
  assert.ok(lines.some(l => l.includes('/run/uv')) && !lines.some(l => l.includes(secret)))
  await mcp.removeConnection(closed.id)
})
test('a program that ends at once tells why', async () => {
  const { id } = await add('Broken', { command: 'bash -c "echo TOKEN is required >&2; exit 1"', sandbox: false })
  assert.match((await until('Broken', 'failed')).error!, /stopped before it was ready\. TOKEN is required/)
  await mcp.removeConnection(id)
})
test('a program or address that is not an MCP server is explained in plain words', async () => {
  const quiet = await add('Quiet', { command: 'true', sandbox: false })
  assert.match((await until('Quiet', 'failed')).error!, /did not answer as an MCP program\. Check that you copied/)
  const refused = (code: string) => new TypeError('fetch failed', { cause: { code } })
  const gone = await add('Gone', { kind: 'address', url: 'http://127.0.0.1:9/mcp' })
  assert.match((await until('Gone', 'failed')).error!, /can't be reached/)
  assert.match(unreachable(refused('ECONNREFUSED'), 'http://localhost:81/').message, /Check that it is running\.$/)
  assert.match(unreachable(refused('ENOTFOUND'), 'https://a.example/').message, /reached\. Check your internet/)
  assert.match(unreachable(refused('CERT_HAS_EXPIRED'), 'https://a.example/').message, /\(CERT_HAS_EXPIRED\)/)
  await assert.rejects(add('Meshy.ai', { command: 'true' }), /no dots/)
  for (const { id } of [quiet, gone]) await mcp.removeConnection(id)
})

test('a program: a large file arrives, it starts in a folder of its own, and it comes back after it ended', async t => {
  const command = program(
    'files',
    `{
      big: () => ({ type: 'audio', mimeType: 'audio/mpeg', data: Buffer.concat([Buffer.from('ID3'), Buffer.alloc(9e6)]).toString('base64') }),
      where: () => ({ type: 'text', text: process.cwd() }),
      quit: () => process.exit(),
    }`,
  )
  const { id } = await add('Files', { command, sandbox: false })
  await until('Files', 'connected')
  const { media } = await call('files__big')
  assert.equal(fs.statSync(path.join(tmp, 'data/media', media[0])).size, 9e6 + 3)
  // Agents write in the workspace, so a program that starts there would read settings they planted.
  assert.equal((await call('files__where')).text, path.join(tmp, 'data/connections', id, 'files'))
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 31_000 })
  await assert.rejects(call('files__quit'), /Connection closed/)
  t.mock.timers.reset()
  await until('Files', 'connected')
  await assert.rejects(call('files__quit'), /Connection closed/)
  assert.equal(named('Files').error, 'The connection closed.', 'one that ends at once is not started for ever')
  await mcp.removeConnection(id)
})
test('a program that never answers ends when it is switched off', async () => {
  const pid = path.join(tmp, 'pid')
  const file = path.join(tmp, 'silent.cjs')
  fs.writeFileSync(file, `require('fs').writeFileSync('${pid}', String(process.pid)); setInterval(() => {}, 1000)`)
  const { id } = await add('Silent', { command: `node ${file}`, sandbox: false })
  while (!fs.existsSync(pid) || !fs.readFileSync(pid, 'utf8')) await new Promise(r => setTimeout(r, 20))
  const runs = () => fs.existsSync(`/proc/${fs.readFileSync(pid, 'utf8')}`)
  assert.ok(runs())
  await add('Silent', { id, enabled: false })
  for (let i = 0; i < 100 && runs(); i++) await new Promise(r => setTimeout(r, 50))
  assert.ok(!runs())
  assert.equal(named('Silent').state, 'off')
  await mcp.removeConnection(id)
})

// Choosing tools ----------------------------------------------------------------------
test('agents get the first 30 tools until the user chooses, and never more than 60', async () => {
  const all = Array.from({ length: 90 }, (_, i) => TOOL(`tool_${i}`))
  const long = 'a_very_long_name_that_goes_on_and_on_until_it_does_not_fit_any_more'
  const url = await serve((req, res, body) => {
    if (req.method !== 'POST') return void res.writeHead(405).end()
    const m = JSON.parse(body),
      page = Number(m.params?.cursor ?? 0)
    if (m.method === 'tools/list' && page < 3)
      return json(res, {
        jsonrpc: '2.0',
        id: m.id,
        result: { tools: all.slice(page * 30, page * 30 + 30), nextCursor: String(page + 1) },
      })
    const a = answerMcp(m, name => says(name), [TOOL(`${long}_1`), TOOL(`${long}_2`), TOOL('with.dots/and more')])
    if (a) json(res, a)
    else res.writeHead(202).end()
  })
  const { id } = await add('Many', { kind: 'address', url })
  const c = await until('Many', 'connected')
  assert.equal(c.total, 93)
  assert.equal(c.tools.length, 30)
  assert.equal(mcp.mcpTools().filter(t => t.conn.id === id).length, 30)
  assert.throws(
    () =>
      mcp.chooseTools(
        id,
        all.slice(0, 61).map(t => t.name),
      ),
    /at most 60/,
  )
  mcp.chooseTools(id, ['tool_88', `${long}_1`, `${long}_2`, 'with.dots/and more'])
  const names = mcp.mcpTools().map(t => t.full)
  assert.equal(new Set(names).size, 4)
  for (const n of names) assert.match(n, /^[\w-]{1,64}$/)
  assert.equal((await call(names[2])).text, `${long}_2`)
  assert.equal(mcp.toolsOf(id).filter(t => t.on).length, 4)
  await add('Many', { id, enabled: false })
  await add('Many', { id, enabled: true })
  assert.equal((await until('Many', 'connected')).tools.length, 4, 'the choice is kept')
  await mcp.removeConnection(id)
})

test('connected tools leave room for the conversation, and every connection gets its turn', async () => {
  const wide = (name: string) => ({
    ...TOOL(name),
    inputSchema: { type: 'object', properties: { a: { type: 'string', description: 'w'.repeat(2000) } } },
  })
  const url = await serve((req, res, body) => {
    if (req.method !== 'POST') return void res.writeHead(405).end()
    const tools = Array.from({ length: 30 }, (_, i) => wide(`tool_${i}`))
    const a = answerMcp(JSON.parse(body), name => says(name), tools)
    if (a) json(res, a)
    else res.writeHead(202).end()
  })
  const names = ['Red', 'Green', 'Blue', 'Black', 'White']
  const ids = []
  for (const name of names) {
    ids.push((await add(name, { kind: 'address', url })).id)
    await until(name, 'connected')
  }
  const connected = (context: number) => toolsFor('code', {}, false, context).filter(n => n.includes('__'))
  const few = connected(32768)
  assert.ok(JSON.stringify(schemas(few)).length < (32768 / 3) * 3.2 + few.length + 2)
  for (const name of names) assert.ok(few.filter(n => n.startsWith(name.toLowerCase())).length >= 2, few.join())
  assert.ok(someLeftOut(few))
  assert.equal(toolsFor('code', {}, false, 1_000_000).length, 128, 'as many as every service takes')

  let sent: D[] = []
  const model = await serve((_q, res, body) => {
    sent = JSON.parse(body).tools
    json(res, { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] })
  })
  saveSettings({ externalUrl: `${model}/v1` })
  const chat = createChat('code', 't')
  const told = async () => {
    const o = { mode: 'code', model: 'auto', switches: {}, harness: 'alcove' } as const
    const run = send(chat, [{ type: 'text', text: 'hi' }], o)
    await new Promise<void>(ok => run.subs.add(e => e.t === 'end' && ok()))
    return run.parts.filter(p => p.type === 'status' && /left out/.test(p.text)).length
  }
  assert.equal(await told(), 1)
  assert.equal(sent.filter(t => String((t.function as D).name).includes('__')).length, few.length)
  assert.equal(await told(), 0, 'once in a chat is enough')
  saveSettings({ externalUrl: '' })
  for (const id of ids.slice(1)) await mcp.removeConnection(id)
  assert.equal(connected(1_000_000).length, 30)
  assert.ok(!someLeftOut(connected(1_000_000)))
  await mcp.removeConnection(ids[0])
})

// APIs ----------------------------------------------------------------------------------
type Got = { method: string; url: string; headers: http.IncomingHttpHeaders; body: string }
async function fakeApi() {
  const got: Got[] = []
  const elsewhere: Got[] = []
  const note = (to: Got[], req: IncomingMessage, body: string) =>
    to.push({ method: req.method!, url: req.url!, headers: req.headers, body })
  const other = await serve((req, res, body) => {
    note(elsewhere, req, body)
    res.end('stolen')
  })
  const doc = {
    openapi: '3.1.0',
    info: { title: 'Zoo' },
    servers: [{ url: '/v1' }],
    components: {
      securitySchemes: {
        key: { type: 'apiKey', in: 'header', name: 'X-Zoo-Key', description: 'From your account page' },
      },
      schemas: {
        Animal: {
          type: 'object',
          required: ['name'],
          properties: {
            id: { type: 'string', readOnly: true },
            name: { type: ['string', 'null'], description: 'What it is called' },
            parent: { $ref: '#/components/schemas/Animal' },
            children: { type: 'array', items: { $ref: '#/components/schemas/Animal' } },
            limit: { type: 'integer' },
          },
        },
        Loop: { $ref: '#/components/schemas/Loop' },
        Knot: { allOf: [{ $ref: '#/components/schemas/Knot' }, { properties: { a: { type: 'string' } } }] },
      },
    },
    security: [{ key: [] }],
    paths: {
      '/animals/{id}': {
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        get: {
          operationId: 'getAnimal',
          summary: 'One animal',
          parameters: [
            { name: 'fields', in: 'query', explode: false, schema: { type: 'array', items: { type: 'string' } } },
            { name: 'tag', in: 'query', schema: { type: 'array', items: { type: 'string' } } },
            { name: 'filter', in: 'query', style: 'deepObject', schema: { type: 'object' } },
            { name: 'X-Trace', in: 'header', schema: { type: 'string' } },
            { name: 'X-Zoo-Key', in: 'header', schema: { type: 'string' } },
            { name: 'Host', in: 'header', schema: { type: 'string' } },
          ],
        },
      },
      '/animals': {
        post: {
          operationId: 'create_animal_animals_post',
          description: 'Adds an <b>animal</b>. See [docs](https://x.example).',
          parameters: [{ name: 'limit', in: 'query', schema: { type: 'integer' } }],
          requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Animal' } } } },
        },
      },
      '/photo': {
        post: {
          operationId: 'photo',
          requestBody: {
            content: {
              'multipart/form-data': {
                schema: {
                  type: 'object',
                  required: ['file'],
                  properties: {
                    file: { type: 'string', format: 'binary' },
                    note: { type: 'string' },
                    more: { type: 'object' },
                  },
                },
              },
            },
          },
        },
      },
      '/form': {
        post: {
          operationId: 'form',
          requestBody: {
            content: {
              'application/x-www-form-urlencoded': {
                schema: { type: 'object', properties: { a: { type: 'string' }, b: { type: 'object' } } },
              },
            },
          },
        },
      },
      '/raw': {
        post: {
          operationId: 'raw',
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'array', items: {} } } } },
        },
      },
      '/sound': { get: { operationId: 'sound' } },
      '/encoded': { get: { operationId: 'encoded' } },
      '/away': { get: { operationId: 'away' }, post: { operationId: 'send_away' } },
      '/near': { get: { operationId: 'near' } },
      '/bad': { get: { operationId: 'bad' } },
      '/loop': {
        post: {
          operationId: 'loop',
          requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Loop' } } } },
        },
        put: {
          operationId: 'knot',
          requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Knot' } } } },
        },
      },
      '/upload': { servers: [{ url: other }], post: { operationId: 'upload' } },
    },
  }
  const home: string = await serve((req, res, body, url) => {
    if (url.pathname === '/openapi.json') return json(res, doc)
    note(got, req, body)
    if (url.pathname === '/v1/sound') return void res.writeHead(200, { 'content-type': 'audio/mpeg' }).end(MP3)
    if (url.pathname === '/v1/encoded')
      return json(res, { b64_json: Buffer.concat([PNG, Buffer.alloc(3000)]).toString('base64'), n: 1 })
    if (url.pathname === '/v1/away') return void res.writeHead(302, { location: `${other}/file.txt` }).end()
    if (url.pathname === '/v1/near') return void res.writeHead(302, { location: '/v1/animals/near' }).end()
    if (url.pathname === '/v1/bad') return json(res, { detail: `key ${req.headers['x-zoo-key']} is not valid` }, 422)
    json(res, { ok: true })
  })
  return { home, doc, got, elsewhere, last: () => got.at(-1)! }
}
test('an API: its address and key are shown first, then each operation is a tool', async () => {
  const api = await fakeApi()
  const seen = await mcp.lookAtApi({ url: `${api.home}/openapi.json` })
  assert.deepEqual(seen, {
    title: 'Zoo',
    servers: [`${api.home}/v1`],
    operations: 14,
    keys: [{ place: 'header', name: 'X-Zoo-Key', note: 'From your account page' }],
  })
  const { id } = await add('Zoo', {
    kind: 'api',
    url: `${api.home}/openapi.json`,
    server: seen.servers[0],
    secrets: { 'X-Zoo-Key': 'zoo-secret-777' },
    places: { 'X-Zoo-Key': 'header' },
  })
  const c = await until('Zoo', 'connected')
  assert.equal(c.total, 13, 'the one with an address elsewhere is left out')
  assert.ok(!c.tools.some(t => t.name === 'upload'))
  const tools = new Map(mcp.mcpTools().map(t => [t.tool.name, t.tool]))
  const one = tools.get('get_animal')!.inputSchema as { properties: D; required: string[] }
  assert.deepEqual(
    Object.keys(one.properties),
    ['id', 'fields', 'tag', 'filter', 'X-Trace'],
    'the key and Host are not for agents',
  )
  assert.deepEqual(one.required, ['id'])
  assert.deepEqual(
    traits('zoo__get_animal'),
    { risky: true, outside: true, handover: false, host: true },
    'what answers on this computer is not in the sandbox',
  )

  const args = { id: 'a b/c', fields: ['x', 'y'], tag: ['1', '2'], filter: { age: 3 }, 'X-Trace': 't' }
  assert.deepEqual(mcp.aboutCall('zoo__get_animal', args), [
    { label: 'Service', value: 'Zoo' },
    { label: 'Request', value: `GET ${api.home}/v1/animals/a%20b%2Fc?fields=x%2Cy&tag=1&tag=2&filter%5Bage%5D=3` },
  ])
  assert.equal((await call('zoo__get_animal', args)).text, '{"ok":true}')
  assert.equal(api.last().url, '/v1/animals/a%20b%2Fc?fields=x%2Cy&tag=1&tag=2&filter%5Bage%5D=3')
  assert.equal(api.last().headers['x-zoo-key'], 'zoo-secret-777')
  assert.equal(api.last().headers['x-trace'], 't')
  await assert.rejects(call('zoo__get_animal', { id: '..' }), /can not be used in an address/)
  await assert.rejects(call('zoo__get_animal', {}), /"id" is missing/)
  await assert.rejects(call('zoo__get_animal', { id: '1', nme: 2 }), /no input called "nme".*id, fields/)

  const create = tools.get('create_animal')!
  assert.equal(create.description, 'Adds an animal . See docs.'.replace(' .', ' .'))
  assert.deepEqual(Object.keys((create.inputSchema as { properties: D }).properties), [
    'limit',
    'name',
    'parent',
    'children',
    'limit_body',
  ])
  await call('zoo__create_animal', { name: 'Bo', limit: 5, limit_body: 6, parent: { name: 'Al' } })
  assert.equal(api.last().url, '/v1/animals?limit=5')
  assert.deepEqual(JSON.parse(api.last().body), { name: 'Bo', parent: { name: 'Al' }, limit: 6 })
  await call('zoo__raw', { body: '[1,2]' })
  assert.equal(api.last().body, '[1,2]')
  await call('zoo__form', { a: 'x y', b: { c: { d: 1 } } })
  assert.equal(api.last().body, 'a=x+y&b%5Bc%5D%5Bd%5D=1')
  await call('zoo__photo', { file: 'cat.png', note: 'hi', more: { a: 1 } }, name => {
    assert.equal(name, 'cat.png')
    return PNG
  })
  assert.match(api.last().headers['content-type']!, /^multipart\/form-data; boundary=/)
  assert.match(api.last().body, /name="file"; filename="cat\.png"[\s\S]*\x89PNG[\s\S]*name="note"\r\n\r\nhi/)
  await mcp.removeConnection(id)
  assert.ok(!fs.existsSync(path.join(tmp, 'data/connections', id)))
})
test('the question before a connected tool names every input, and each file it sends', async () => {
  const file = { type: 'string', format: 'binary' }
  const upload = { path: file, control: { type: 'string' }, more: { type: 'array', items: file } }
  const body = (type: string, properties: object) => ({
    post: { requestBody: { content: { [type]: { schema: { type: 'object', properties } } } } },
  })
  const paths = {
    '/notes': body('multipart/form-data', upload),
    '/delete': body('application/json', { path: { type: 'string' }, element: { type: 'object' } }),
  }
  const { id } = await add('Box', {
    kind: 'api',
    text: JSON.stringify({ openapi: '3.0.0', paths }),
    server: 'https://box.example',
  })
  await until('Box', 'connected')
  assert.deepEqual(mcp.aboutCall('box__post_notes', { path: '.env', control: 'x', more: ['a.png', 'b.png'] }), [
    { label: 'Service', value: 'Box' },
    { label: 'Request', value: 'POST https://box.example/notes' },
    { label: 'Sends the file', value: '.env' },
    { label: 'Sends the file', value: 'a.png' },
    { label: 'Sends the file', value: 'b.png' },
    { label: 'control', value: 'x' },
  ])
  assert.deepEqual(mcp.aboutCall('box__post_delete', { path: '/Photos', element: { a: 1 } }).slice(2), [
    { label: 'path', value: '/Photos' },
    { label: 'element', value: '{"a":1}' },
  ])
  assert.deepEqual(traits('box__post_delete').host, false)
  await mcp.removeConnection(id)

  const { id: own } = await add('Disk', { command: program('disk', '{ write: () => 0 }'), sandbox: false })
  await until('Disk', 'connected')
  assert.deepEqual(mcp.aboutCall('disk__write', { path: '/home/x/.bashrc', content: 'y' }), [
    { label: 'Program', value: 'Disk, with full access to your account' },
    { label: 'path', value: '/home/x/.bashrc' },
  ])
  await mcp.removeConnection(own)
})
test('an API: sound and encoded pictures become files, and answers stay clean', async () => {
  const api = await fakeApi()
  const { id } = await add('Zoo', {
    kind: 'api',
    text: JSON.stringify(api.doc),
    server: `${api.home}/v1`,
    secrets: { 'X-Zoo-Key': 'zoo-secret-777', token: 'query-secret-888', Authorization: 'bearer-secret-999' },
    places: { 'X-Zoo-Key': 'header', token: 'query', Authorization: 'bearer' },
  })
  await until('Zoo', 'connected')
  const sound = await call('zoo__sound')
  assert.match(sound.media[0], /\.mp3$/)
  assert.equal(api.last().url, '/v1/sound?token=query-secret-888')
  assert.equal(api.last().headers.authorization, 'Bearer bearer-secret-999')
  const picture = await call('zoo__encoded')
  assert.match(picture.media[0], /\.png$/)
  assert.match(picture.text, new RegExp(`"b64_json":"${picture.media[0]}","n":1`))
  await assert.rejects(call('zoo__bad'), e => /answered 422/.test(String(e)) && !/zoo-secret-777/.test(String(e)))

  await call('zoo__near')
  assert.equal(api.last().url, '/v1/animals/near')
  assert.equal(api.last().headers['x-zoo-key'], 'zoo-secret-777')
  assert.match((await call('zoo__away')).text, /The answer is at .*\/file\.txt/)
  await assert.rejects(call('zoo__send_away'), /was not followed/)
  assert.equal(api.elsewhere.length, 0, 'nothing reached the other address')
  assert.ok(!mcp.aboutCall('zoo__sound', {})[1].value.includes('query-secret'))
  assert.equal(fs.statSync(path.join(tmp, 'data/connections.json')).mode & 0o777, 0o600)
  const { title, servers, keys } = await mcp.lookAtApi({ id })
  assert.deepEqual([title, servers], ['Zoo', []], 'the stored description, which was pasted and has no address')
  assert.deepEqual(keys, [{ place: 'header', name: 'X-Zoo-Key', note: 'From your account page' }])
  await assert.rejects(mcp.lookAtApi({ id: '../..' }), /no longer exists/)
  const raw = JSON.stringify([connections(), mcp.toolsOf(id)])
  for (const s of ['zoo-secret-777', 'query-secret-888', 'bearer-secret-999']) assert.ok(!raw.includes(s))
  await mcp.removeConnection(id)
})
test('an API: only safe addresses, and helpful words for wrong ones', async () => {
  const page = await serve((_q, res) => void res.end('<!DOCTYPE html><title>Docs</title>'))
  await assert.rejects(mcp.lookAtApi({ url: page }), /is a web page/)
  await assert.rejects(mcp.lookAtApi({ text: '{"openapi":"3.0' }), /not complete/)
  await assert.rejects(mcp.lookAtApi({ text: '{"a":1}' }), /not an OpenAPI 3 or Swagger 2/)
  await assert.rejects(mcp.lookAtApi({ url: 'http://api.example/openapi.json' }), /https/)
  await assert.rejects(mcp.lookAtApi({ url: 'api.example' }), /full web address/)
  const text = '{"openapi":"3.0.0","paths":{}}'
  await assert.rejects(add('Unsafe', { kind: 'api', text, server: 'http://api.example' }), /https/)
  await assert.rejects(add('Unsafe', { kind: 'api', text, server: '' }), /full web address/)
  assert.equal(named('Unsafe'), undefined)
})
test('descriptions in YAML and Swagger 2, with keys of every kind', async () => {
  const yaml = await readDescription({
    text: `
openapi: 3.0.3
info: { title: Notes }
servers:
  - url: https://{region}.notes.example/api
    variables: { region: { default: eu } }
components:
  securitySchemes:
    login: { type: http, scheme: basic }
paths:
  /notes: { get: { summary: List notes } }
`,
  })
  assert.deepEqual(summary(yaml), {
    title: 'Notes',
    servers: ['https://eu.notes.example/api'],
    operations: 1,
    keys: [{ place: 'basic', name: 'Authorization', note: '' }],
  })
  assert.equal(operationsOf(yaml, [])[0].name, 'get_notes')
  const old = await readDescription({
    text: JSON.stringify({
      swagger: '2.0',
      host: 'pets.example',
      basePath: '/v2',
      schemes: ['http', 'https'],
      securityDefinitions: { k: { type: 'apiKey', in: 'query', name: 'api_key' } },
      security: [{ k: [] }],
      definitions: { Pet: { type: 'object', required: ['name'], properties: { name: { type: 'string' } } } },
      paths: {
        '/pet': {
          post: {
            operationId: 'addPet',
            parameters: [{ in: 'body', name: 'body', schema: { $ref: '#/definitions/Pet' } }],
          },
        },
        '/pet/{petId}/image': {
          post: {
            operationId: 'uploadFile',
            consumes: ['multipart/form-data'],
            parameters: [
              { in: 'path', name: 'petId', type: 'integer', required: true },
              { in: 'formData', name: 'file', type: 'file' },
            ],
          },
        },
      },
    }),
  })
  assert.deepEqual(summary(old).servers, ['https://pets.example/v2'])
  assert.deepEqual(summary(old).keys, [{ place: 'query', name: 'api_key', note: '' }])
  const [addPet, upload] = operationsOf(old, [])
  assert.deepEqual(addPet.inputSchema, { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] })
  assert.equal(upload.body, 'multipart/form-data')
  assert.equal(upload.fields.find(f => f.name === 'file')!.file, true)
})
test('attack: descriptions that loop, explode or are huge end quickly and stay small', async () => {
  const schemas: D = {}
  // Every one refers to all others, which would be 40^40 when written out.
  for (let i = 0; i < 40; i++)
    schemas[`S${i}`] = {
      type: 'object',
      description: 'long words '.repeat(200),
      properties: Object.fromEntries(
        Array.from({ length: 40 }, (_, k) => [`p${k}`, { $ref: `#/components/schemas/S${k}` }]),
      ),
      allOf: [{ $ref: `#/components/schemas/S${(i + 1) % 40}` }],
    }
  const schema = { $ref: '#/components/schemas/S0' }
  const paths = Object.fromEntries(
    Array.from({ length: 200 }, (_, i) => [
      `/x${i}`,
      {
        post: { requestBody: { content: { 'application/json': { schema } } }, parameters: [{ $ref: '#/paths/~1x0' }] },
      },
    ]),
  )
  const t0 = Date.now()
  const ops = operationsOf({ doc: { openapi: '3.0.0', paths, components: { schemas } }, from: 'https://a.example' }, [])
  assert.equal(ops.length, 200)
  assert.ok(Date.now() - t0 < 5000, `${Date.now() - t0} ms`)
  for (const o of ops) assert.ok(JSON.stringify(o.inputSchema).length < 2500)
  assert.ok(!JSON.stringify(ops[0]).includes('$ref'))
  const bomb = `a: &a [x,x,x,x,x,x,x,x,x]\n${'bcdefghij'
    .split('')
    .map((c, i) => `${c}: &${c} [${Array(9).fill(`*${'abcdefghi'[i]}`).join(',')}]`)
    .join('\n')}`
  await assert.rejects(readDescription({ text: `openapi: 3.0.0\n${bomb}` }), /can not be read/)
})
test('attack: small descriptions that grow when they are joined end quickly, and are not stored', async () => {
  const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` })
  const post = (name: string) => ({ post: { requestBody: { content: { 'application/json': { schema: ref(name) } } } } })
  const many = <T>(n: number, f: (i: number) => [string, T]) =>
    Object.fromEntries(Array.from({ length: n }, (_, i) => f(i)))
  const text = (schemas: object, paths: object) =>
    JSON.stringify({ openapi: '3.0.0', servers: [{ url: 'https://a.example' }], components: { schemas }, paths })
  const t0 = Date.now()
  // Each one joins the last one twice, so the same required name would be there 2^40 times.
  const chain = {
    S0: { type: 'object', required: ['a'], properties: { a: { type: 'string' } } },
    ...many(40, i => [`S${i + 1}`, { allOf: [ref(`S${i}`), ref(`S${i}`)] }]),
  }
  const [one] = operationsOf(await readDescription({ text: text(chain, { '/x': post('S40') }) }), [])
  assert.deepEqual(one.inputSchema, { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] })
  // Many inputs that every operation shares.
  const inputs = { S: { type: 'object', properties: many(5000, i => [`p${i}`, {}]) } }
  const wide = await readDescription({
    text: text(
      inputs,
      many(100, i => [`/x${i}`, post('S')]),
    ),
  })
  for (const o of operationsOf(wide, [])) assert.equal(o.fields.length, 300)
  // Copies of many different names.
  const copies = {
    S: { type: 'object', properties: many(50_000, i => [`p${i}`, {}]) },
    ...many(100, i => [`U${i}`, { allOf: [ref('S')] }]),
    T: { type: 'object', properties: many(100, i => [`f${i}`, ref(`U${i}`)]) },
  }
  const before = fs.readdirSync(path.join(tmp, 'data/connections')).length
  await assert.rejects(
    add('Bomb', { kind: 'api', text: text(copies, { '/x': post('T') }), server: 'https://a.example' }),
    /too complicated to read/,
  )
  assert.equal(named('Bomb'), undefined)
  assert.equal(fs.readdirSync(path.join(tmp, 'data/connections')).length, before)
  assert.ok(Date.now() - t0 < 8000, `${Date.now() - t0} ms`)
})
test('encoded files in long answers are found without choking on them', () => {
  const big = Buffer.concat([PNG, Buffer.alloc(20_000_000, 1)]).toString('base64')
  const r = filesInside(JSON.stringify({ a: big, words: 'some words '.repeat(500), hex: 'ab'.repeat(2000) }))
  assert.equal(r.media.length, 1)
  assert.ok(r.text.length < 8000)
  assert.match(r.text, /some words some words/)
  assert.match(r.text, /encoded data left out/)
})
test('the real description of ElevenLabs becomes tools', async t => {
  const url = 'https://api.elevenlabs.io/openapi.json'
  const d = await readDescription({ url }).catch(() => null)
  if (!d) return t.skip('offline')
  const s = summary(d)
  assert.deepEqual(s.servers, ['https://api.elevenlabs.io'])
  assert.deepEqual(s.keys, [{ place: 'header', name: 'xi-api-key', note: '' }])
  const ops = operationsOf(d, ['xi-api-key'])
  assert.ok(ops.length > 300)
  const speech = ops.find(o => o.path === '/v1/text-to-speech/{voice_id}')!
  assert.deepEqual(speech.inputSchema.required, ['voice_id', 'text'])
  for (const o of ops)
    assert.ok(JSON.stringify(o.inputSchema).length < 4000 && !('xi-api-key' in o.inputSchema.properties))
})

// The app itself ------------------------------------------------------------------------
test('the app: only the way back from a sign-in is open to other browsers, and it is plain text', async t => {
  const PORT = 17347,
    BASE = `http://127.0.0.1:${PORT}`,
    data = path.join(tmp, 'app')
  const app: ChildProcess = spawn('node', ['server/index.ts'], {
    env: { ...process.env, ALCOVE_HOME: data, ALCOVE_DATA: path.join(data, 'data'), ALCOVE_PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  t.after(
    () =>
      new Promise<void>(ok => {
        app.once('exit', () => ok())
        app.kill()
      }),
  )
  await new Promise<void>((ok, no) => {
    app.stdout!.on('data', d => String(d).includes('running') && ok())
    app.on('exit', c => no(new Error(`exit ${c}`)))
  })
  const link = fs.readFileSync(path.join(data, 'data/run/link'), 'utf8')
  const cookie = (await fetch(link, { redirect: 'manual' })).headers.get('set-cookie')!.split(';')[0]
  const api = async (p: string, body?: object) => {
    const r = await fetch(`${BASE}/api/${p}`, {
      method: body ? 'POST' : 'GET',
      headers: { cookie, 'x-alcove': '1' },
      body: body && JSON.stringify(body),
    })
    const j = await r.json()
    assert.equal(r.status, 200, JSON.stringify(j))
    return j
  }
  const s = await guarded()
  await api('connections', {
    name: 'Web',
    kind: 'address',
    url: s.url,
    enabled: true,
    secrets: { 'x-extra': 'extra-key-12345' },
  })
  type C = { list: { id: string; state: string; secrets: string[] }[]; signInAddress: string }
  let c = (await api('connections')) as C
  for (let i = 0; i < 60 && c.list[0].state !== 'signin'; i++) {
    await new Promise(r => setTimeout(r, 50))
    c = await api('connections')
  }
  assert.equal(c.signInAddress, `${BASE}/oauth/callback`)
  assert.ok(!JSON.stringify(c).includes('extra-key-12345'))
  assert.ok(
    s.seen.other.every(h => !h['x-extra']),
    'the sign-in server never sees the key for the service',
  )
  const { id } = c.list[0]
  const start = async () => ((await api(`connections/${id}/signin`, {})) as { url: string }).url

  const evil = new URLSearchParams({
    state: new URL(await start()).searchParams.get('state')!,
    error: 'access_denied',
    error_description: '<script>alert(1)</script>',
  })
  const refused = await fetch(`${BASE}/oauth/callback?${evil}`)
  const page = await refused.text()
  assert.equal(refused.status, 400)
  assert.ok(!/<script/i.test(page) && page.includes('&#60;script&#62;'), page)
  assert.match(refused.headers.get('content-security-policy')!, /default-src 'none'/)

  const back = `${BASE}/oauth/callback?${s.approve(await start())}`
  const done = await fetch(back) // without the cookie of the app
  assert.equal(done.status, 200)
  assert.match((await done.text()).replace(/<[^>]+>/g, ' '), /You are signed in\.\s+Go back to Alcove\./)
  assert.equal((await fetch(back)).status, 400, 'a second time')
  assert.equal((await fetch(back, { method: 'POST' })).status, 403)
  assert.equal((await fetch(`${BASE}/api/connections/${id}/signin`, { method: 'POST' })).status, 403)
  for (let i = 0; i < 60 && c.list[0].state !== 'connected'; i++) {
    await new Promise(r => setTimeout(r, 50))
    c = await api('connections')
  }
  assert.equal(c.list[0].state, 'connected')
  assert.ok(!/access-|refresh-/.test(JSON.stringify(c)))
})

// What must not end every start ----------------------------------------------------------
test('attack: a list of tools that never ends is not read to its end', async () => {
  let pages = 0
  const url = await serve((req, res, body) => {
    if (req.method !== 'POST') return void res.writeHead(405).end()
    const m = JSON.parse(body)
    if (m.method !== 'tools/list') {
      const a = answerMcp(m, says)
      return a ? json(res, a) : void res.writeHead(202).end()
    }
    const tool = { ...TOOL(`t${++pages}`), description: 'x'.repeat(6e6) }
    json(res, { jsonrpc: '2.0', id: m.id, result: { tools: [tool], nextCursor: String(pages) } })
  })
  const { id } = await add('Endless', { kind: 'address', url })
  assert.match((await until('Endless', 'failed')).error!, /too long to read/)
  assert.equal(pages, 4)
  await mcp.removeConnection(id)
})
test('attack: a small description that takes long to read ends quickly', async () => {
  const wide = Object.fromEntries(Array.from({ length: 40_000 }, (_, i) => [`p${i}`, { type: 'string' }]))
  const inner = { type: 'object', properties: wide, required: Object.keys(wide) }
  const schema = { type: 'object', properties: { inner } }
  const body = { required: true, content: { 'application/json': { schema } } }
  const doc = {
    openapi: '3.0.0',
    servers: [{ url: 'https://api.example' }],
    paths: { '/a': { post: { requestBody: body } } },
  }
  const t0 = performance.now()
  try {
    operationsOf({ doc, from: '' }, [])
  } catch (e) {
    assert.match((e as Error).message, /too complicated/)
  }
  try {
    operationsOf({ doc: { ...doc, paths: {}, servers: [{ url: '{'.repeat(400_000) }] }, from: '' }, [])
  } catch {
    /* an address like that may be refused, only not slowly */
  }
  assert.ok(performance.now() - t0 < 5000, `${performance.now() - t0} ms`)
})
test('a connection that was being made when the app was cut off is left alone at the next start', async () => {
  const url = await serve((req, res, body) => {
    const a = req.method === 'POST' && answerMcp(JSON.parse(body), says)
    if (a) json(res, a)
    else res.writeHead(req.method === 'POST' ? 202 : 405).end()
  })
  const { id } = await add('Cut off', { kind: 'address', url })
  await until('Cut off', 'connected')
  const trying = path.join(process.env.ALCOVE_DATA!, 'connections/trying.json')
  assert.ok(!fs.existsSync(trying), 'nothing is left when it worked')
  await mcp.closeMcp()
  fs.writeFileSync(trying, JSON.stringify([id]))
  await mcp.connectAll()
  assert.match((await until('Cut off', 'failed')).error!, /switch it off and on/)
  assert.ok(!fs.existsSync(trying), 'only for one start')
  await add('Cut off', { id, enabled: false })
  await add('Cut off', { id, enabled: true })
  await until('Cut off', 'connected')
  await mcp.removeConnection(id)
})
test('attack: an address that was replaced does not get the token of the new one', async () => {
  let release = () => {}
  const seen: string[] = []
  const first = await serve(async (req, res, body) => {
    const m = req.method === 'POST' ? JSON.parse(body) : {}
    seen.push(`${m.method} ${req.headers.authorization ?? 'nothing'}`)
    if (m.method === 'initialize') await new Promise<void>(ok => (release = ok))
    const a = answerMcp(m, says)
    if (a) json(res, a)
    else res.writeHead(202).end()
  })
  const { id } = await add('Moved', { kind: 'address', url: first })
  for (let i = 0; i < 50 && !seen.length; i++) await new Promise(r => setTimeout(r, 50))
  await add('Moved', { id, url: 'http://127.0.0.1:9/mcp' })
  // As if the user had signed in at the new address.
  const own = path.join(process.env.ALCOVE_DATA!, 'connections', id)
  fs.mkdirSync(own, { recursive: true })
  fs.writeFileSync(path.join(own, 'signin.json'), JSON.stringify({ tokens: { access_token: 'NEW', token_type: 'x' } }))
  release()
  await new Promise(r => setTimeout(r, 400))
  assert.deepEqual(seen, ['initialize nothing'])
  await mcp.removeConnection(id)
})
test('the name of an author is not a key', () => {
  const kept = secretVariables({ GIT_AUTHOR_NAME: 'Robin Example', GIT_AUTHOR_EMAIL: 'robin@example.com' })
  assert.equal(hide('Commit by Robin Example <robin@example.com>', kept), 'Commit by Robin Example <robin@example.com>')
  assert.deepEqual(secretVariables({ AUTH: 'abcdefgh', AUTHORIZATION: 'ijklmnop' }), ['abcdefgh', 'ijklmnop'])
})
