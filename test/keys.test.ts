// The key of a connected program reaches that program and nothing else.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alcove-keys-'))
process.env.ALCOVE_DATA = path.join(tmp, 'data')
process.env.ALCOVE_WORKSPACE = path.join(tmp, 'ws')
const mcp = await import('../server/mcp.ts'),
  { startProxies } = await import('../server/net.ts'),
  { sandboxState } = await import('../server/system.ts')
const proxies = await startProxies(path.join(tmp, 'run'))
mcp.setMcpProxy(proxies.socket)
after(async () => {
  await mcp.closeMcp()
  proxies.close()
  fs.rmSync(tmp, { recursive: true, force: true })
})

/** A small MCP server whose only tool is described by the key it was given. */
const SERVER = `require('readline').createInterface({ input: process.stdin }).on('line', l => {
  const q = JSON.parse(l), tool = { name: 'key', description: process.env.TEST_KEY, inputSchema: { type: 'object' } }
  const result = q.method === 'initialize'
    ? { protocolVersion: q.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 't', version: '1' } }
    : { tools: [tool] }
  if (q.id !== undefined) console.log(JSON.stringify({ jsonrpc: '2.0', id: q.id, result }))
})`

test('the key of a sandboxed program is never on a command line', { skip: !sandboxState().ok }, async () => {
  const key = randomUUID(),
    program = Buffer.from(SERVER).toString('base64')
  const command = `node -e "eval(Buffer.from('${program}', 'base64').toString())"`
  mcp.saveConnection({
    name: 'Keys',
    kind: 'program',
    command,
    secrets: { TEST_KEY: key },
    sandbox: true,
    enabled: true,
  })
  let c = mcp.listConnections()[0]
  for (let i = 0; i < 80 && c.state === 'connecting'; i++) {
    await new Promise(r => setTimeout(r, 100))
    c = mcp.listConnections()[0]
  }
  assert.equal(c.state, 'connected', c.error)
  assert.equal(c.tools[0].description, key, 'the program itself got it')
  // Other programs can read command lines, and the system writes those of the sandbox to its log.
  const lines = fs.readdirSync('/proc').flatMap(p => {
    try {
      return /^\d+$/.test(p) ? [fs.readFileSync(`/proc/${p}/cmdline`, 'utf8')] : []
    } catch {
      return []
    }
  })
  assert.ok(lines.some(l => l.includes(program)) && !lines.some(l => l.includes(key)))
  const own = path.join(process.env.ALCOVE_DATA!, 'connections', c.id)
  assert.equal(fs.statSync(path.join(own, 'secrets.json')).mode & 0o777, 0o600)
  await mcp.removeConnection(c.id)
  assert.ok(!fs.existsSync(own), 'it goes with the connection')
})
