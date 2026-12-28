// MCP in both directions: tools from other programs for your agents, and your local models for other programs.
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { DATA, secretFile, VERSION, WORKSPACE, writePrivate } from './config.ts'
import { sandboxedProgram } from './sandbox.ts'

export type Connection = {
  id: string
  name: string
  kind: 'program' | 'address'
  command: string
  url: string
  secrets: Record<string, string>
  sandbox: boolean
  enabled: boolean
}
type Tool = { name: string; description?: string; inputSchema: unknown }
type Live = { client: Client; tools: Tool[] }
const FILE = path.join(DATA, 'connections.json')
let list: Connection[] = []
try {
  list = JSON.parse(fs.readFileSync(FILE, 'utf8'))
} catch {
  /* none yet */
}
const live = new Map<string, Live>()
const errors = new Map<string, string>()
let proxySocket = ''
export const setMcpProxy = (s: string) => {
  proxySocket = s
}
const save = () => fs.writeFileSync(FILE, JSON.stringify(list, null, 2), { mode: 0o600 })

export const listConnections = () =>
  list.map(c => ({
    ...c,
    secrets: Object.keys(c.secrets),
    state: live.has(c.id) ? 'connected' : errors.has(c.id) ? 'failed' : c.enabled ? 'connecting' : 'off',
    error: errors.get(c.id),
    tools: live.get(c.id)?.tools.map(t => ({ name: t.name, description: t.description ?? '' })) ?? [],
  }))

export function saveConnection(i: Record<string, unknown>) {
  const old = list.find(c => c.id === i.id)
  const name = String(i.name ?? old?.name ?? '').trim()
  if (!/^[\w -]{1,40}$/.test(name)) throw new Error('Give the connection a short name using letters and numbers.')
  const kind = (i.kind ?? old?.kind) === 'address' ? 'address' : 'program'
  const c: Connection = {
    id: old?.id ?? randomUUID(),
    name,
    kind,
    command: String(i.command ?? old?.command ?? '').trim(),
    url: String(i.url ?? old?.url ?? '').trim(),
    secrets: { ...old?.secrets, ...(i.secrets as Record<string, string> | undefined) },
    sandbox: i.sandbox === undefined ? (old?.sandbox ?? true) : i.sandbox === true,
    enabled: i.enabled === undefined ? (old?.enabled ?? false) : i.enabled === true,
  }
  if (kind === 'program' && !c.command) throw new Error('Enter the command that starts it.')
  if (kind === 'address') {
    const u = new URL(c.url)
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname)))
      throw new Error('Use an https address, or http on this computer.')
  }
  list = old ? list.map(x => (x.id === c.id ? c : x)) : [...list, c]
  save()
  void reconnect(c)
}
export async function removeConnection(id: string) {
  await close(id)
  errors.delete(id)
  list = list.filter(c => c.id !== id)
  save()
  if (/^[\w-]{36}$/.test(id)) fs.rmSync(path.join(DATA, 'connections', id), { recursive: true, force: true })
}
async function close(id: string) {
  const l = live.get(id)
  live.delete(id)
  await l?.client.close().catch(() => {})
}

async function reconnect(c: Connection) {
  await close(c.id)
  errors.delete(c.id)
  if (!c.enabled) return
  const client = new Client({ name: 'alcove', version: VERSION })
  try {
    if (c.kind === 'address')
      await client.connect(new StreamableHTTPClientTransport(new URL(c.url), { requestInit: { headers: c.secrets } }))
    else {
      const own = path.join(DATA, 'connections', c.id),
        home = path.join(own, 'home'),
        work = path.join(own, 'files') // never shared with agents
      for (const d of [home, work]) fs.mkdirSync(d, { recursive: true, mode: 0o700 })
      // In a file and not on the command line, which other programs can read and the system writes to its log.
      const secrets = path.join(own, 'secrets.json')
      if (c.sandbox) writePrivate(secrets, JSON.stringify(c.secrets))
      const p = c.sandbox
        ? sandboxedProgram(`exec ${c.command}`, proxySocket, {
            home,
            workspace: work,
            extra: ['--ro-bind', secrets, '/run/secrets.json'],
          })
        : { command: '/usr/bin/bash', args: ['-c', `exec ${c.command}`] }
      const session = Object.fromEntries(
        ['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'].filter(k => process.env[k]).map(k => [k, process.env[k]!]),
      )
      await client.connect(
        new StdioClientTransport({
          ...p,
          env: { ...getDefaultEnvironment(), ...(c.sandbox ? session : c.secrets) },
          cwd: c.sandbox ? work : WORKSPACE,
          stderr: 'ignore',
        }),
      )
    }
    const tools = (await client.listTools()).tools as Tool[]
    if (!list.includes(c)) {
      // changed or removed while it was connecting
      await client.close()
      return
    }
    live.set(c.id, { client, tools })
    client.onclose = () => {
      if (live.get(c.id)?.client === client) {
        live.delete(c.id)
        errors.set(c.id, 'The connection closed.')
      }
    }
  } catch (e) {
    if (list.includes(c)) errors.set(c.id, (e as Error).message)
    await client.close().catch(() => {})
  }
}
export const connectAll = () => Promise.all(list.filter(c => c.enabled).map(reconnect))
export const closeMcp = () => Promise.all([...live.keys()].map(close))

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_')
export const mcpTools = () =>
  list.flatMap(c =>
    (live.get(c.id)?.tools ?? [])
      .slice(0, 30)
      .map(t => ({ full: `${slug(c.name)}__${t.name}`.slice(0, 64), conn: c, tool: t })),
  )
export async function callMcp(
  full: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
): Promise<{ text: string; images: string[] }> {
  const t = mcpTools().find(x => x.full === full)
  if (!t) throw new Error(`The connection for "${full}" is not available.`)
  const r = await live
    .get(t.conn.id)!
    .client.callTool({ name: t.tool.name, arguments: args }, undefined, { signal, timeout: 300_000 })
  const content = (r.content ?? []) as { type: string; text?: string; data?: string; mimeType?: string }[]
  const text = content
    .map(c => (c.type === 'text' ? c.text : c.type === 'image' ? '' : `[${c.type}]`))
    .filter(Boolean)
    .join('\n')
  if (r.isError) throw new Error(text || 'The tool reported a failure.')
  return { text, images: content.filter(c => c.type === 'image').map(c => `data:${c.mimeType};base64,${c.data}`) }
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
