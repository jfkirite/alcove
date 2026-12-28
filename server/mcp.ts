// Connections: tools from other programs, MCP servers and APIs for your agents, and your local models for other programs.
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { SSEClientTransport, SseError } from '@modelcontextprotocol/sdk/client/sse.js'
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { essence, filesLinked, keep, linksIn, type Answer } from './attach.ts'
import { loosen } from './admin.ts'
import { DATA, enginesDir, secretFile, VERSION, writePrivate } from './config.ts'
import { hide, secretHeaders, secretVariables, serviceAddress } from './net.ts'
import {
  beginSignIn,
  doorTo,
  finishSignIn,
  forgetSignIn,
  howToSignIn,
  signedIn,
  SignInNeeded,
  tokensOf,
  type Door,
  type SignIn,
  type Wants,
} from './oauth.ts'
import {
  addressOf,
  callApi,
  filesOf,
  operationsOf,
  PLACES,
  readDescription,
  summary,
  type Api,
  type Description,
  type OpenFile,
  type Operation,
  type Place,
} from './openapi.ts'
import { sandboxedProgram } from './sandbox.ts'
import { which } from './system.ts'

const KINDS = ['program', 'address', 'api'] as const
export type Connection = {
  id: string
  name: string
  /** address: an MCP server on the web. api: any service that describes its API with OpenAPI. */
  kind: (typeof KINDS)[number]
  command: string
  /** The MCP server, or the description of an API. Empty when the description was pasted. */
  url: string
  /** Where requests to an API go, and where in them each key belongs. */
  server?: string
  places?: Record<string, Place>
  secrets: Record<string, string>
  /** For signing in to services that only accept apps they know. */
  clientId?: string
  clientSecret?: string
  /** The tools agents get, by name. Without a choice, the first ones. */
  tools?: string[]
  sandbox: boolean
  enabled: boolean
}
/** `full` is what agents call it. `op` is there for tools of an API. */
type Tool = { name: string; description?: string; inputSchema: unknown; full: string; op?: Operation }
type Live = { client?: Client; tools: Tool[] }
const USUAL = 30,
  MOST = 60
const FILE = path.join(DATA, 'connections.json')
let list: Connection[] = []
try {
  list = JSON.parse(fs.readFileSync(FILE, 'utf8'))
} catch {
  /* none yet */
}
const live = new Map<string, Live>()
const errors = new Map<string, string>()
/** Services that wait for the user to sign in. */
const asks = new Map<string, SignIn>()
let proxySocket = ''
export const setMcpProxy = (s: string) => {
  proxySocket = s
}
const save = () => writePrivate(FILE, JSON.stringify(list, null, 2))
const folder = (id: string, ...more: string[]) => path.join(DATA, 'connections', id, ...more)
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_')
/** What must never reach a chat or the screen. */
const secretsOf = (c: Connection) => [
  ...(c.kind === 'program' ? secretVariables(c.secrets) : secretHeaders(c.secrets, c.places)),
  c.clientSecret ?? '',
  ...tokensOf(c.id),
]
/** For taking them out of other texts. */
export const secretsInUse = () => list.flatMap(secretsOf)
const find = (id: string) => {
  const c = list.find(c => c.id === id)
  if (!c) throw new Error('That connection no longer exists.')
  return c
}

const used = (c: Connection) => {
  const all = live.get(c.id)?.tools ?? []
  return c.tools ? all.filter(t => c.tools!.includes(t.name)).slice(0, MOST) : all.slice(0, USUAL)
}
export const listConnections = () =>
  list.map(c => {
    const { clientSecret, tools: _chosen, ...shown } = c
    return {
      ...shown,
      secrets: Object.keys(c.secrets),
      hasClientSecret: !!clientSecret,
      state: live.has(c.id)
        ? 'connected'
        : asks.has(c.id)
          ? 'signin'
          : errors.has(c.id)
            ? 'failed'
            : c.enabled
              ? 'connecting'
              : 'off',
      error: errors.get(c.id),
      signIn: asks.get(c.id),
      signedIn: c.kind === 'address' && signedIn(c.id),
      tools: used(c).map(t => ({ name: t.name, description: t.description ?? '' })),
      total: live.get(c.id)?.tools.length ?? 0,
    }
  })

// Changing connections ------------------------------------------------------
type Slot = 'variable' | 'header' | 'query'
/** Checks the names and values of keys. An empty value keeps the one from before. */
function readSecrets(given: unknown, old: Record<string, string>, moved: boolean, slot: (name: string) => Slot) {
  const again = 'Enter the keys again, because the address changed.' // a key is for the site it was entered for
  if (!given && moved && Object.keys(old).length) throw new Error(again)
  if (!given) return old
  const out: Record<string, string> = {}
  for (const [raw, v] of Object.entries(given)) {
    const name = raw.trim(),
      value = String(v ?? '').trim(),
      kind = slot(name)
    if (!name) continue
    const fits =
      kind === 'variable'
        ? /^[A-Za-z_]\w*$/.test(name)
        : kind === 'query' || (/^[!#$%&'*+.^`|~\w-]+$/.test(name) && !/^(host|content-length)$/i.test(name))
    if (!fits) throw new Error(`"${name.slice(0, 40)}" can't be used as a name here.`)
    if (!value && moved) throw new Error(again)
    if (!value && !old[name]) throw new Error(`Enter a value for ${name}.`)
    // Checked here, because the message of fetch itself would repeat the value.
    if (kind === 'variable' ? value.includes('\0') : /[^\t\x20-\x7e\x80-\xff]/.test(value))
      throw new Error(`The value for ${name} has characters that can't be sent.`)
    out[name] = value || old[name]
  }
  return out
}
const originOf = (u = '') => URL.parse(u)?.origin
export async function saveConnection(i: Record<string, unknown>): Promise<{ id: string }> {
  const known = list.find(c => c.id === i.id)
  const kind = known?.kind ?? KINDS.find(k => k === i.kind) ?? 'program'
  const url = String(i.url ?? known?.url ?? '').trim()
  const text = typeof i.text === 'string' ? i.text.trim() : ''
  const read = kind === 'api' && (!known || text || i.fresh === true || (url && url !== known.url))
  const description = read ? await readDescription({ url, text }) : null

  const old = list.find(c => c.id === i.id) // again, because reading took a while
  if (known && !old) throw new Error('That connection no longer exists.')
  const word = (k: 'name' | 'command' | 'server' | 'clientId') => String(i[k] ?? old?.[k] ?? '').trim()
  const name = word('name')
  if (!/^[\w -]{1,40}$/.test(name))
    throw new Error(
      'Give the connection a short name with only letters from A to Z, numbers and spaces, no dots or other signs.',
    )
  // Agents see the name in front of each tool, so two of the same would mix up their tools.
  if (name !== old?.name && list.some(c => c.id !== old?.id && slug(c.name) === slug(name)))
    throw new Error('There is already a connection with this name.')
  const server = kind === 'api' ? serviceAddress(word('server')).href.replace(/\/+$/, '') : undefined
  if (kind === 'address') serviceAddress(url)
  if (kind === 'program' && !word('command')) throw new Error('Enter the command that starts it.')

  const moved = !!old && kind !== 'program' && originOf(server ?? url) !== originOf(old.server ?? old.url)
  const places = i.places === undefined ? old?.places : (i.places as Record<string, Place>)
  const secrets = readSecrets(i.secrets, old?.secrets ?? {}, moved, n =>
    kind === 'program' ? 'variable' : places?.[n] === 'query' ? 'query' : 'header',
  )
  const clientId = kind === 'address' ? word('clientId') : ''
  const clientSecret = clientId && (String(i.clientSecret ?? '').trim() || old?.clientSecret)
  if (moved && clientSecret && !String(i.clientSecret ?? '').trim())
    throw new Error('Enter the client secret again, because the address changed.')
  const c: Connection = {
    id: old?.id ?? randomUUID(),
    name,
    kind,
    command: word('command'),
    url: kind === 'api' && text ? '' : url,
    secrets,
    ...(kind === 'api' && {
      server,
      places: Object.fromEntries(Object.keys(secrets).map(n => [n, PLACES.find(p => p === places?.[n]) ?? 'header'])),
    }),
    ...(clientId && { clientId, clientSecret: clientSecret || undefined }),
    ...(old?.tools && { tools: old.tools }),
    sandbox: i.sandbox === undefined ? (old?.sandbox ?? true) : i.sandbox === true,
    enabled: i.enabled === undefined ? (old?.enabled ?? false) : i.enabled === true,
  }
  if (description) {
    operationsOf(description, Object.keys(secrets)) // one that can't be read would fail again at every start
    writePrivate(folder(c.id, 'description.json'), JSON.stringify(description))
  }
  if (old && (c.url !== old.url || c.clientId !== old.clientId || c.clientSecret !== old.clientSecret))
    forgetSignIn(c.id)
  list = old ? list.map(x => (x.id === c.id ? c : x)) : [...list, c]
  save()
  void reconnect(c)
  return { id: c.id }
}
export async function removeConnection(id: string) {
  await close(id)
  errors.delete(id)
  asks.delete(id)
  forgetSignIn(id)
  list = list.filter(c => c.id !== id)
  save()
  if (/^[\w-]{36}$/.test(id)) fs.rmSync(folder(id), { recursive: true, force: true })
}
const storedDescription = (c: Connection): Description =>
  JSON.parse(fs.readFileSync(folder(c.id, 'description.json'), 'utf8'))
/** Reads the description of an API, so the user sees where requests will go before anything is saved.
 *  With the id of a connection it is the stored one, and nobody is asked. */
export const lookAtApi = async (i: Record<string, unknown>) =>
  summary(
    i.id
      ? storedDescription(find(String(i.id)))
      : await readDescription({ url: String(i.url ?? ''), text: String(i.text ?? '') }),
  )
/** All tools of a connection, for choosing. `size` is how many letters each adds to every request to the model. */
export function toolsOf(id: string) {
  const c = find(id),
    on = new Set(used(c))
  return (live.get(id)?.tools ?? []).map(t => ({
    name: t.name,
    description: (t.description ?? '').slice(0, 300),
    on: on.has(t),
    size: JSON.stringify([t.full, t.description?.slice(0, 600), t.inputSchema]).length,
  }))
}
export function chooseTools(id: string, names: unknown) {
  const c = find(id)
  if (!Array.isArray(names) || names.some(n => typeof n !== 'string')) throw new Error('Unexpected request.')
  if (names.length > MOST) throw new Error(`Choose at most ${MOST} tools.`)
  c.tools = names
  save()
}

// Signing in ----------------------------------------------------------------
export const startSignIn = async (id: string) => ({ url: await beginSignIn(find(id)) })
/** The browser is back from the service. */
export async function completeSignIn(q: URLSearchParams) {
  const id = await finishSignIn(q)
  const c = list.find(c => c.id === id)
  if (!c) return forgetSignIn(id) // removed in the meantime
  void reconnect(c)
}
export async function signOut(id: string) {
  const c = find(id)
  forgetSignIn(id)
  await reconnect(c)
}
/** After a service refused a request: finds out whether signing in helps, and says so on the page. */
async function askToSignIn(c: Connection, wants: Wants) {
  if (!list.includes(c)) return // changed or removed while the request was under way
  if (Object.keys(c.secrets).some(k => /^authorization$/i.test(k)))
    throw new Error(
      'The service did not accept the key. Press Edit and paste all of it again. Also check which kind of key it wants.',
    )
  const how = await howToSignIn(c, wants)
  if (list.includes(c)) asks.set(c.id, how)
}

// Connecting ----------------------------------------------------------------
/** Programs that were started and have not answered yet, which can take minutes. */
const starting = new Map<string, Client>()
async function close(id: string) {
  const clients = [live.get(id)?.client, starting.get(id)]
  live.delete(id)
  starting.delete(id)
  await Promise.all(clients.map(c => c?.close().catch(() => {})))
}
const newClient = () => new Client({ name: 'alcove', version: VERSION })

/** The newest attempt for each connection. Older ones that are still under way give up. */
const newest = new Map<string, object>()
/**
 * The connections being made now, also on disk. What is still there at the next start was being connected when the app
 * was cut off, perhaps by that very connection, so it must not end every start.
 */
const TRYING = path.join(DATA, 'connections', 'trying.json')
const trying = new Set<string>()
function nowTrying(id: string, on: boolean) {
  if (on) trying.add(id)
  else trying.delete(id)
  if (trying.size) writePrivate(TRYING, JSON.stringify([...trying]))
  else fs.rmSync(TRYING, { force: true })
}

async function reconnect(c: Connection) {
  if (!list.includes(c)) return // there is a newer one, which must keep running
  const mine = {}
  newest.set(c.id, mine)
  nowTrying(c.id, false)
  const current = () => list.includes(c) && newest.get(c.id) === mine
  await close(c.id)
  if (!current()) return
  errors.delete(c.id)
  asks.delete(c.id)
  if (!c.enabled) return
  const door = c.kind === 'address' ? doorTo(c) : undefined
  let client: Client | undefined
  nowTrying(c.id, true)
  try {
    if (c.kind !== 'api') client = door ? await overWeb(c, door) : await asProgram(c)
    const tools = withNames(c, client ? await listTools(client) : apiTools(c))
    if (!current()) {
      // changed or removed while it was connecting
      await client?.close()
      return
    }
    const since = Date.now()
    live.set(c.id, { client, tools })
    if (!client) return
    client.onclose = () => {
      if (live.get(c.id)?.client !== client) return
      live.delete(c.id)
      // Services on the web drop quiet connections now and then, and an answer that is too large ends a program. One
      // that ends at once has another problem.
      if (list.includes(c) && Date.now() - since > 30_000) void reconnect(c)
      else errors.set(c.id, 'The connection closed.')
    }
  } catch (e) {
    await client?.close().catch(() => {})
    let error = e as Error
    if (door?.wants && current())
      try {
        return await askToSignIn(c, door.wants)
      } catch (e) {
        error = e as Error
      }
    if (!current()) return
    errors.set(c.id, hide(error.message, secretsOf(c)).slice(0, 600))
    // The app can start before the network is there, and services come back.
    if (door?.away) setTimeout(() => current() && void reconnect(c), 30_000).unref()
  } finally {
    if (newest.get(c.id) === mine) nowTrying(c.id, false)
  }
}
export async function connectAll() {
  let cut: string[] = []
  try {
    cut = JSON.parse(fs.readFileSync(TRYING, 'utf8'))
  } catch {
    /* the usual case: everything was connected or had failed */
  }
  fs.rmSync(TRYING, { force: true })
  for (const id of cut)
    errors.set(id, 'Alcove stopped while it was connecting to this. To try again, switch it off and on.')
  await Promise.all(list.filter(c => c.enabled && !cut.includes(c.id)).map(reconnect))
}
export async function closeMcp() {
  await Promise.all([...live.keys(), ...starting.keys()].map(close))
  fs.rmSync(TRYING, { force: true })
}

/** Streamable HTTP first, and the older way of connecting when the server does not know it. */
async function overWeb(c: Connection, door: Door): Promise<Client> {
  const url = new URL(c.url),
    client = newClient()
  try {
    await client.connect(new StreamableHTTPClientTransport(url, { fetch: door.fetch }))
    return client
  } catch (e) {
    await client.close().catch(() => {})
    const code = e instanceof StreamableHTTPError ? (e.code ?? 0) : 0
    if (code === -1) throw new Error('There is no MCP server at this address. It answered with something else.')
    if (door.wants || code < 400) throw e
    const said = (e as Error).message.replace(/^.*?Error POSTing to endpoint: /s, '').trim()
    const refused = new Error(`The address answered ${code}${said && !said.startsWith('<') ? `: ${said}` : ''}.`)
    if (code === 403 || code >= 500) throw refused
    const older = newClient()
    let late: NodeJS.Timeout | undefined
    try {
      await Promise.race([
        older.connect(new SSEClientTransport(url, { fetch: door.fetch })),
        new Promise((_, no) => {
          late = setTimeout(() => no(refused), 30_000)
        }),
      ])
      // Its stream would open again by itself, but the server has forgotten the conversation by then.
      older.onerror = e => {
        if (e instanceof SseError) void older.close()
      }
      return older
    } catch {
      await older.close().catch(() => {})
      throw refused
    } finally {
      clearTimeout(late)
    }
  }
}

const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`
const HELP: Record<string, string> = {
  npx: "It comes with Node.js. Install that with your system's software manager.",
  uvx: 'Install uv, or add Hermes Agent in Setup, which brings it along.',
  docker: "Install Docker with your system's software manager.",
}
HELP.npm = HELP.node = HELP.npx
HELP.uv = HELP.uvx
/** Finds the program a command starts with. Setup keeps a uv of its own, which stands in when the system has none. */
export function resolveProgram(command: string, sandbox: boolean): { command: string; extra: string[] } {
  const [, first, rest] = /^(\S+)([\s\S]*)$/.exec(command)!
  if (/[^\w.+-]/.test(first)) return { command, extra: [] } // a path, or something for the shell to work out
  const found = which(first)
  // The sandbox only has the system's own folders.
  const there = sandbox ? ['/usr/local/bin', '/usr/bin', '/bin'].some(d => fs.existsSync(path.join(d, first))) : found
  if (sandbox && (first === 'docker' || first === 'podman') && found)
    throw new Error(`"${first}" can't run inside the sandbox. Turn the sandbox off for this connection with Edit.`)
  if (there) return { command, extra: [] }
  if (first === 'node' && sandbox) return { command: `/run/node${rest}`, extra: [] } // the one this app runs on
  if (first === 'uvx' || first === 'uv') {
    const own = [which('uv'), path.join(os.homedir(), '.local/bin/uv'), path.join(enginesDir(), 'uv')].find(
      f => f && fs.existsSync(f),
    )
    const run = (uv: string) => `${uv}${first === 'uvx' ? ' tool run' : ''}${rest}`
    if (own && sandbox) return { command: run('/run/uv'), extra: ['--ro-bind', fs.realpathSync(own), '/run/uv'] }
    if (own) return { command: run(quote(own)), extra: [] }
  }
  throw new Error(
    found
      ? `The sandbox can't see "${first}", because it is only installed for your account. Install it for the whole system, or turn the sandbox off with Edit.`
      : `The program "${first}" is not on this computer. ${HELP[first] ?? ''}`.trim(),
  )
}
async function asProgram(c: Connection): Promise<Client> {
  const home = folder(c.id, 'home'),
    work = folder(c.id, 'files') // never shared with agents
  for (const d of [home, work]) fs.mkdirSync(d, { recursive: true, mode: 0o700 })
  const { command, extra } = resolveProgram(c.command, c.sandbox)
  if (!c.sandbox) loosen()
  // In a file and not on the command line, which other programs can read and the system writes to its log.
  const secrets = folder(c.id, 'secrets.json')
  if (c.sandbox) writePrivate(secrets, JSON.stringify(c.secrets))
  const p = c.sandbox
    ? sandboxedProgram(`exec ${command}`, proxySocket, {
        home,
        workspace: work,
        extra: [...extra, '--ro-bind', secrets, '/run/secrets.json'],
      })
    : { command: '/usr/bin/bash', args: ['-c', `exec ${command}`] }
  const session = Object.fromEntries(
    ['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'].filter(k => process.env[k]).map(k => [k, process.env[k]!]),
  )
  const transport = new StdioClientTransport({
    ...p,
    env: { ...getDefaultEnvironment(), ...(c.sandbox ? session : c.secrets) },
    // Not the workspace: agents write there, and many programs read settings from the folder they start in.
    cwd: work,
    stderr: 'pipe',
    // Files come as text in one message. Larger ones take so long to read that the app would stand still.
    maxBufferSize: 40_000_000,
  })
  let said = ''
  transport.stderr?.on('data', b => {
    said = (said + b).slice(-4000)
  })
  const client = newClient()
  starting.set(c.id, client)
  try {
    // The first start may have to download the program.
    await client.connect(transport, { timeout: 300_000 })
    return client
  } catch (e) {
    await client.close().catch(() => {})
    const { message } = e as Error,
      words = hide(said, secretsOf(c)).trim().slice(-400)
    const closed = /Connection closed/.test(message)
    // An MCP program that stops says why. One that stops without a word, or never answers, is another kind of program.
    const other = /timed out/.test(message) || (closed && !words)
    const why = other
      ? 'The program did not answer as an MCP program. Check that you copied the whole command from its help page.'
      : closed
        ? 'The program stopped before it was ready.'
        : message
    throw new Error(`${why} ${words}`.trim())
  } finally {
    if (starting.get(c.id) === client) starting.delete(c.id)
  }
}
/** In characters. Every page of it stays in memory, while each answer alone may be as large as a file. */
const LONGEST_LIST = 20e6
async function listTools(client: Client): Promise<Omit<Tool, 'full'>[]> {
  if (!client.getServerCapabilities()?.tools) return []
  const out: Omit<Tool, 'full'>[] = []
  let cursor: string | undefined
  let size = 0
  for (let page = 0; page < 50; page++) {
    const r = await client.listTools({ cursor })
    if ((size += JSON.stringify(r.tools).length) > LONGEST_LIST)
      throw new Error('The list of tools is too long to read.')
    out.push(...r.tools)
    cursor = r.nextCursor
    if (!cursor) break
  }
  return out
}
function apiTools(c: Connection): Omit<Tool, 'full'>[] {
  return operationsOf(storedDescription(c), Object.keys(c.secrets)).map(op => ({ ...op, op }))
}
/** Models take names of at most 64 letters, numbers and lines. Two that would become the same get a number of their own. */
function withNames(c: Connection, tools: Omit<Tool, 'full'>[]): Tool[] {
  const taken = new Set<string>()
  return tools.map(({ name, description, inputSchema, op }) => {
    let full = `${slug(c.name)}__${name.replace(/[^\w-]+/g, '_')}`
    if (full.length > 64 || taken.has(full))
      full = `${full.slice(0, 57)}_${createHash('sha256').update(name).digest('hex').slice(0, 6)}`
    taken.add(full)
    return { name, description, inputSchema, op, full }
  })
}

// Using the tools -----------------------------------------------------------
export const mcpTools = () => list.flatMap(c => used(c).map((tool, turn) => ({ full: tool.full, conn: c, tool, turn })))
const apiOf = (c: Connection): Api => ({ server: c.server!, secrets: c.secrets, places: c.places ?? {} })
/** What a call will really do, for the question to the user. */
export function aboutCall(full: string, args: Record<string, unknown>): { label: string; value: string }[] {
  const t = mcpTools().find(t => t.full === full)
  if (!t) return []
  const { conn: c, tool } = t
  const files = tool.op ? filesOf(tool.op, args) : []
  const inputs = [
    ...files.map(value => ({ label: 'Sends the file', value })),
    // The question leaves these names out of the input it shows, because the built-in tools explain them here.
    ...['path', 'control', 'element']
      .filter(k => k in args && !files.includes(String(args[k])))
      .map(k => ({ label: k, value: typeof args[k] === 'string' ? args[k] : JSON.stringify(args[k]) })),
  ]
  if (!tool.op) {
    // Some services want their key in the address, so what follows the question mark is not shown.
    const where =
      c.kind === 'address'
        ? `, at ${c.url.replace(/\?.*/s, '')}`
        : c.sandbox
          ? ', in the sandbox'
          : ', with full access to your account'
    return [{ label: 'Program', value: c.name + where }, ...inputs]
  }
  let address = c.server + tool.op.path
  try {
    address = addressOf(apiOf(c), tool.op, args).href
  } catch {
    /* something is missing, which the call itself will say */
  }
  return [{ label: 'Service', value: c.name }, { label: 'Request', value: `${tool.op.method} ${address}` }, ...inputs]
}

type Resource = { uri: string; mimeType?: string; text?: string; blob?: string }
type Item = {
  type: string
  text?: string
  data?: string
  mimeType?: string
  uri?: string
  name?: string
  resource?: Resource
}
/** Everything a tool of an MCP server answered. */
async function gather(client: Client, items: Item[], signal: AbortSignal): Promise<Answer> {
  const text: string[] = [],
    media: string[] = [],
    links: string[] = []
  const file = (data = '', type = '') => {
    try {
      media.push(keep(Buffer.from(data, 'base64'), type))
    } catch {
      text.push(`[a file Alcove can't show, of type ${type || 'unknown'}]`)
    }
  }
  const resource = (r: Resource) => (r.blob === undefined ? text.push(r.text ?? '') : file(r.blob, r.mimeType))
  let read = 0
  for (const i of items) {
    if (i.type === 'text') {
      text.push(i.text ?? '')
      links.push(...linksIn(i.text ?? ''))
    } else if (i.type === 'image' || i.type === 'audio') file(i.data, i.mimeType)
    else if (i.type === 'resource' && i.resource) resource(i.resource)
    else if (i.type === 'resource_link' && i.uri) {
      text.push(`${i.name ?? 'File'}: ${i.uri}`)
      if (/^https:/i.test(i.uri)) {
        if (/^(image|audio|video|model)\//.test(essence(i.mimeType ?? '')) && URL.canParse(i.uri)) links.push(i.uri)
      } else if (read++ < 3)
        // An address only the server itself understands, so it is asked for the content.
        try {
          for (const r of (await client.readResource({ uri: i.uri }, { signal })).contents) resource(r as Resource)
        } catch (e) {
          signal.throwIfAborted()
          text.push(`[could not be read: ${(e as Error).message}]`)
        }
    } else text.push(`[${i.type}]`)
  }
  return { text: text.filter(Boolean).join('\n'), media, links }
}
export async function callMcp(
  full: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
  open: OpenFile,
  again = false,
): Promise<{ text: string; media: string[] }> {
  const t = mcpTools().find(x => x.full === full)
  const l = t && live.get(t.conn.id)
  if (!t || !l) throw new Error(`The connection for "${full}" is not available.`)
  const { conn: c, tool } = t
  const clean = (s: string) => hide(s, secretsOf(c))
  let got: Answer
  try {
    if (!l.client) got = await callApi(apiOf(c), tool.op!, args, open, signal)
    else {
      const r = await l.client.callTool({ name: tool.name, arguments: args }, undefined, { signal, timeout: 300_000 })
      got = await gather(l.client, (r.content ?? []) as Item[], signal)
      if (r.isError) throw new Error(got.text || 'The tool reported a failure.')
      if (!got.text && !got.media.length && r.structuredContent) {
        got.text = JSON.stringify(r.structuredContent)
        got.links = linksIn(got.text)
      }
    }
  } catch (e) {
    signal.throwIfAborted()
    if (e instanceof SignInNeeded) {
      if (live.get(c.id) === l) await close(c.id)
      await askToSignIn(c, e.wants).catch(e => list.includes(c) && errors.set(c.id, clean((e as Error).message)))
      throw new Error(`${c.name} needs the user to sign in again, on the Connections page.`)
    }
    // Servers forget old conversations. They answer 404 then, or 400 in older ones, and have done nothing, so it is
    // safe to start over.
    const forgot =
      e instanceof StreamableHTTPError && (e.code === 404 || (e.code === 400 && /session/i.test(e.message)))
    if (!again && forgot) {
      await reconnect(c)
      return callMcp(full, args, signal, open, true)
    }
    throw new Error(clean((e as Error).message))
  }
  // Many services answer with a link to what they made.
  const more = got.media.length ? { media: [], notes: [] } : await filesLinked(got.links, signal)
  const media = [...got.media, ...more.media]
  const shown = media.length ? `[Shown to the user: ${media.join(', ')}]` : ''
  return { text: [shown, ...more.notes, clean(got.text)].filter(Boolean).join('\n'), media }
}

// Alcove as a server -----------------------------------------------------
let key = ''
export const mcpKey = () => (key ||= secretFile('mcp-key'))
export type Shared = {
  name: string
  description: string
  inputSchema: object
  run: (a: Record<string, unknown>, s: AbortSignal) => Promise<string>
}
export async function serveMcp(req: IncomingMessage, res: ServerResponse, body: unknown, tools: Shared[]) {
  const server = new Server({ name: 'alcove', version: VERSION }, { capabilities: { tools: {} } })
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map(({ run: _r, ...t }) => t) as never,
  }))
  server.setRequestHandler(CallToolRequestSchema, async (r, extra) => {
    const t = tools.find(x => x.name === r.params.name)
    try {
      if (!t) throw new Error('Unknown tool.')
      return { content: [{ type: 'text', text: await t.run(r.params.arguments ?? {}, extra.signal) }] }
    } catch (e) {
      return { isError: true, content: [{ type: 'text', text: (e as Error).message }] }
    }
  })
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
  res.on('close', () => {
    void transport.close()
    void server.close()
  })
  await server.connect(transport as never)
  await transport.handleRequest(req, res, body)
}
