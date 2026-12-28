// Loading, unloading and choosing models, with a stand-in engine.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const home = (process.env.ALCOVE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'alcove-eng-')))
after(() => fs.rmSync(home, { recursive: true, force: true }))
fs.mkdirSync(path.join(home, 'data'), { recursive: true })
fs.mkdirSync(path.join(home, 'models/chat/m'), { recursive: true })
for (const f of ['Tiny.gguf', 'mmproj-Tiny.gguf']) fs.writeFileSync(path.join(home, 'models/chat/m', f), 'x')
const calls = path.join(home, 'calls'),
  mode = path.join(home, 'mode'),
  fake = path.join(home, 'fake-server')
// Stands in for llama-server: runs out of graphics memory unless the picture part is kept off the card.
fs.writeFileSync(
  fake,
  `#!${process.execPath}
const fs=require('fs'),http=require('http'),a=process.argv.slice(2);fs.appendFileSync(${JSON.stringify(calls)},a.join(' ')+'\\n')
if(fs.readFileSync(${JSON.stringify(mode)},'utf8')==='full'||!a.includes('--no-mmproj-offload')){console.error('cudaMalloc failed: out of memory');console.error('#3 0x00 in ggml_abort ()');process.kill(process.pid,'SIGABRT')}
else http.createServer((q,r)=>{if(q.url==='/health')return r.end('ok');r.writeHead(200,{'content-type':'text/event-stream'});r.end('data: {"choices":[{"delta":{"content":"hi"}}]}\\n\\ndata: [DONE]\\n\\n')}).listen(+a[a.indexOf('--port')+1],'127.0.0.1')`,
  { mode: 0o755 },
)
fs.writeFileSync(path.join(home, 'data/settings.json'), JSON.stringify({ llamaServer: fake }))
const { saveSettings } = await import('../server/config.ts')
const { autoModels, complete, engineState, gpuSettingsChanged, roomMb, suits, unloadAll, warmUp } =
  await import('../server/engine.ts')
const ask = (say: string[] = []) =>
  complete({
    model: 'm/Tiny.gguf',
    activity: 'chat',
    messages: [{ role: 'user', content: 'x' }],
    signal: new AbortController().signal,
    say: s => say.push(s),
    onText() {},
    onThinking() {},
  })
test('a busy graphics card means slower, not broken', async () => {
  fs.writeFileSync(mode, 'busy')
  const said: string[] = []
  assert.equal((await ask(said)).text, 'hi')
  assert.ok(said.some(s => /Graphics memory is short/.test(s)))
  assert.equal(fs.readFileSync(calls, 'utf8').trim().split('\n').length, 2)
})
test('unloading ends the engine and waits for it', async () => {
  assert.ok(engineState().loaded)
  await unloadAll()
  assert.equal(engineState().loaded, '')
  const left = fs
    .readdirSync('/proc')
    .filter(p => /^\d+$/.test(p))
    .filter(p => {
      try {
        return fs.readFileSync(`/proc/${p}/cmdline`, 'utf8').includes(fake)
      } catch {
        return false
      }
    })
  assert.deepEqual(left, [])
})
test('when nothing fits the message is plain', async () => {
  fs.writeFileSync(mode, 'full')
  await assert.rejects(ask(), (e: Error) => /not enough free memory/.test(e.message) && !/ggml|#3/.test(e.message))
})
test('chat gets the lightest model, code the strongest this computer can run', async () => {
  const m = (id: string, sizeGb: number, moe = false, vision = true) => ({ id, name: id, sizeGb, vision, moe }),
    list = [m('1.7B', 1.1, false, false), m('4B', 2.7), m('14B', 9), m('35B-moe', 15.5, true), m('70B', 42)]
  const pc = (gb: number, ramGb: number) => ({
    cpu: '',
    avx2: true,
    ramGb,
    vulkan: true,
    gpu: gb ? { vendor: 'nvidia' as const, name: '', vramMb: gb * 1024, driver: 600 } : null,
  })
  assert.deepEqual(await autoModels(list, pc(6, 23.2)), { chat: '1.7B', see: '4B', work: '35B-moe' })
  assert.equal((await autoModels(list, pc(12, 16))).work, '35B-moe')
  assert.equal((await autoModels(list, pc(48, 128))).work, '70B')
  assert.equal((await autoModels(list, pc(0, 16))).work, '4B')
  assert.equal(suits(list[2], pc(6, 23.2)), false)
  assert.deepEqual(await autoModels([], pc(6, 16)), { chat: '', see: '', work: '' })
  assert.equal((await autoModels([list[4]], pc(0, 8))).work, '70B')
})
const lastCall = () => fs.readFileSync(calls, 'utf8').trim().split('\n').at(-1)!
const later = async (check: () => boolean, ms: number) => {
  for (const t0 = Date.now(); Date.now() - t0 < ms;) {
    if (check()) return true
    await new Promise(r => setTimeout(r, 30))
  }
  return check()
}
test('an unused model leaves the card, a used one stays, and the next message loads it again', async () => {
  fs.writeFileSync(mode, 'busy')
  saveSettings({ idleMinutes: 0.02 }) // 1.2 seconds
  await ask()
  await new Promise(r => setTimeout(r, 700))
  await ask()
  await new Promise(r => setTimeout(r, 700))
  assert.ok(engineState().loaded, 'each message starts the wait again')
  assert.ok(await later(() => !engineState().loaded, 2500), 'it is unloaded once unused')
  assert.equal((await ask()).text, 'hi')
  saveSettings({ idleMinutes: 0 })
  gpuSettingsChanged(false)
  await new Promise(r => setTimeout(r, 1600))
  assert.ok(engineState().loaded, '0 keeps it loaded')
})
test('leaving room for games frees the card at once and limits the next load', async () => {
  saveSettings({ gpuUse: 'share' })
  gpuSettingsChanged(true)
  assert.ok(await later(() => !engineState().loaded, 3000))
  await ask()
  assert.match(lastCall(), /--no-mmproj-offload/)
  const share = /--fit-target (\d+)/.exec(lastCall())!
  assert.ok(Number(share[1]) >= 2048)
  await unloadAll()
  fs.writeFileSync(mode, 'full')
  await assert.rejects(ask())
  assert.match(lastCall(), /--device none/, 'short memory never takes more than the share')
  fs.writeFileSync(mode, 'busy')
  const busy = ask()
  saveSettings({ gpuUse: 'full' })
  gpuSettingsChanged(true)
  assert.equal((await busy).text, 'hi', 'a reply in progress is finished first')
  assert.ok(await later(() => !engineState().loaded, 3000))
  const pc = (mb: number) => ({
    cpu: '',
    avx2: true,
    ramGb: 24,
    vulkan: true,
    gpu: { vendor: 'nvidia' as const, name: '', vramMb: mb, driver: 600 },
  })
  assert.deepEqual(
    [6144, 24576, 2048].map(mb => roomMb(pc(mb))),
    [3072, 12288, 2048],
  )
  assert.throws(() => saveSettings({ gpuUse: 'most' }))
  assert.throws(() => saveSettings({ idleMinutes: -1 }))
  await unloadAll()
})
test('typing loads the model once, never beside other work, and it leaves again when nothing is sent', async () => {
  await unloadAll()
  fs.writeFileSync(mode, 'busy')
  saveSettings({ idleMinutes: 0.02 })
  const starts = () => fs.readFileSync(calls, 'utf8').trim().split('\n').length
  // What the test before this one unloads can still be on its way out.
  assert.ok(await later(() => warmUp('m/Tiny.gguf'), 3000))
  assert.equal(warmUp('m/Tiny.gguf'), false, 'once is enough')
  const said: string[] = []
  assert.equal((await ask(said)).text, 'hi')
  assert.ok(!said.some(s => /another job/.test(s)), 'its own warm-up is not another job')
  const n = starts()
  assert.equal(warmUp('m/Tiny.gguf'), false, 'it is loaded already')
  const busy = ask()
  assert.equal(warmUp('m/Other.gguf'), false, 'a reply in progress is left alone')
  await busy
  assert.equal(starts(), n)
  await unloadAll()
  assert.equal(warmUp('m/Tiny.gguf'), true)
  assert.ok(await later(() => !!engineState().loaded, 3000))
  assert.ok(await later(() => !engineState().loaded, 6000), 'typed, but never sent')
  saveSettings({ idleMinutes: 5 })
})
