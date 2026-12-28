// Finding and downloading models from Hugging Face.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const home = (process.env.ALCOVE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'alcove-hub-')))
after(() => fs.rmSync(home, { recursive: true, force: true }))
const big = Buffer.alloc(9_000_000, 7),
  other = Buffer.from('other publisher'),
  sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')
let ranges: (string | undefined)[] = [],
  lie = false
globalThis.fetch = (async (u: string, o?: { headers?: Record<string, string> }) => {
  const url = String(u),
    body = url.includes('/two/') || url.includes('two/') ? other : big
  if (url.includes('/api/models/'))
    return Response.json({
      sha: 'c0',
      gated: false,
      siblings: [
        { rfilename: 'sub/m.gguf', size: body.length, lfs: { sha256: lie ? 'f'.repeat(64) : sha(body) } },
        { rfilename: 'evil.bin', size: 5, lfs: { sha256: 'x' } },
      ],
    })
  const r = o?.headers?.range
  ranges.push(r)
  const from = r ? Number(/(\d+)/.exec(r)![1]) : 0
  return new Response(
    new ReadableStream({
      start(c) {
        for (let i = from; i < body.length; i += 65536) c.enqueue(new Uint8Array(body.subarray(i, i + 65536)))
        c.close()
      },
    }),
    { status: r ? 206 : 200 },
  )
}) as typeof fetch
const { listDownloads, startDownload } = await import('../server/hub.ts')
const wait = async (id: string) => {
  for (;;) {
    const j = listDownloads().find(x => x.id.startsWith(id))!
    if (['ready', 'failed'].includes(j.state)) return j
    await new Promise(r => setTimeout(r, 10))
  }
}
test('downloads are checked, resumed, kept apart, and limited to safe formats', async () => {
  const warned: string[] = []
  process.on('warning', w => warned.push(w.name))
  await startDownload('one/R', 'sub/m.gguf', 'chat')
  assert.equal((await wait('one/')).state, 'ready')
  assert.equal(sha(fs.readFileSync(path.join(home, 'models/chat/one__R/m.gguf'))), sha(big))
  await startDownload('two/R', /m\.gguf$/, 'vae')
  assert.equal((await wait('two/')).state, 'ready')
  const vae = path.join(home, 'models/comfy/vae')
  await startDownload('three/R', 'sub/m.gguf', 'vae')
  assert.equal((await wait('three/')).state, 'ready')
  assert.equal(fs.readdirSync(vae).length, 2)
  fs.mkdirSync(path.join(home, 'models/chat/four__R'), { recursive: true })
  fs.writeFileSync(
    path.join(home, `models/chat/four__R/m.gguf.${sha(big).slice(0, 12)}.part`),
    big.subarray(0, 4_000_000),
  )
  await startDownload('four/R', 'sub/m.gguf', 'chat')
  assert.equal((await wait('four/')).state, 'ready')
  assert.equal(ranges.at(-1), 'bytes=4000000-')
  lie = true
  await startDownload('five/R', 'sub/m.gguf', 'chat')
  assert.match((await wait('five/')).error!, /damaged/)
  assert.ok(!fs.existsSync(path.join(home, 'models/chat/five__R/m.gguf')))
  await assert.rejects(startDownload('one/R', 'evil.bin', 'chat'))
  await assert.rejects(startDownload('../x', 'a.gguf', 'chat'))
  assert.deepEqual(warned, [])
})
