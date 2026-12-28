// Attacks on the sandbox, the web guard and the file tools.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { guardedGet, isPublicAddress, readHtml, startProxies } from '../server/net.ts'
import { readPage } from '../server/reader.ts'
import { runCommand } from '../server/sandbox.ts'
import { describeWrite, listInside, openInside, readInside, writeInside } from '../server/files.ts'
import { visible } from '../server/visible.ts'

const [ws, px, out] = ['ws', 'px', 'out'].map(n => fs.mkdtempSync(path.join(os.tmpdir(), `alcove-${n}-`)))
let proxies: Awaited<ReturnType<typeof startProxies>>
let local: http.Server,
  localPort = 0
before(async () => {
  proxies = await startProxies(px)
  local = http.createServer((_q, r) => r.end('LOCAL SECRET'))
  await new Promise<void>(k => local.listen(0, '127.0.0.1', k))
  localPort = (local.address() as AddressInfo).port
})
after(() => {
  proxies.close()
  local.close()
  local.closeAllConnections()
  for (const d of [ws, px, out]) fs.rmSync(d, { recursive: true, force: true })
})
const run = (c: string, t = 25_000) => runCommand(c, proxies.socket, { workspace: ws, timeoutMs: t })

test('private and special addresses are not public', () => {
  for (const ip of [
    '127.0.0.1',
    '10.1.2.3',
    '192.168.1.1',
    '172.20.0.1',
    '169.254.169.254',
    '100.100.1.1',
    '0.0.0.0',
    '::1',
    '::',
    'fe80::1',
    'fd00::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '2002:7f00:1::',
    '64:ff9b::7f00:1',
    'junk',
  ])
    assert.equal(isPublicAddress(ip), false, ip)
  for (const ip of ['1.1.1.1', '8.8.8.8', '2606:4700:4700::1111']) assert.equal(isPublicAddress(ip), true, ip)
})
test('page fetching refuses this computer in every spelling', async () => {
  for (const u of [
    `http://127.0.0.1:${localPort}/`,
    `http://localhost:${localPort}/`,
    `http://2130706433:${localPort}/`,
    `http://0x7f.1:${localPort}/`,
    `http://[::1]:${localPort}/`,
    `http://[::ffff:127.0.0.1]:${localPort}/`,
    'file:///etc/passwd',
  ])
    await assert.rejects(guardedGet(u), Error, u)
})
test('page fetching reaches the public web', async () => {
  const p = await guardedGet('https://example.com/')
  assert.equal(p.status, 200)
  assert.match(JSON.stringify(readPage(p.body.toString(), p.url)), /Example Domain/)
})
test('sandbox: runs commands and writes to the workspace', async () => {
  const r = await run('echo hello > a.txt && cat a.txt && id -un')
  assert.equal(r.code, 0, r.output)
  assert.match(r.output, /hello/)
  assert.equal(fs.readFileSync(path.join(ws, 'a.txt'), 'utf8'), 'hello\n')
})
test('sandbox: home folder and other processes are absent, system is read-only', async () => {
  const r = await run(
    `ls ${os.homedir()} 2>&1; ls /home 2>&1; echo "procs=$(ls /proc | grep -c '^[0-9]')"; touch /usr/x 2>&1; env`,
  )
  assert.match(r.output, /No such file/)
  assert.match(r.output, /Read-only file system/)
  assert.ok(Number(/procs=(\d+)/.exec(r.output)![1]) < 15, r.output)
  assert.ok(!/SSH_|DBUS|WAYLAND|XDG_RUNTIME/.test(r.output), r.output)
})
test('sandbox: public web works, local services do not', async () => {
  const [web, viaProxy, direct] = await Promise.all([
    run('curl -sS -m 20 -o /dev/null -w "%{http_code}" https://example.com/'),
    run(
      `curl -sS -m 8 http://127.0.0.1:${localPort}/ 2>&1; curl -sS -m 8 -x http://127.0.0.1:3128 --noproxy "" http://127.0.0.1:${localPort}/ 2>&1`,
    ),
    run(
      `curl -sS -m 8 --noproxy "*" http://127.0.0.1:${localPort}/ 2>&1; curl -sS -m 5 --noproxy "*" http://1.1.1.1/ >/dev/null 2>&1 && echo REACHED`,
    ),
  ])
  assert.match(web.output, /200/)
  assert.ok(!viaProxy.output.includes('LOCAL SECRET'), viaProxy.output)
  assert.ok(!/LOCAL SECRET|REACHED/.test(direct.output), direct.output)
})
test('own network addresses are refused, including public IPv6 ones', () => {
  for (const a of Object.values(os.networkInterfaces()).flat())
    assert.equal(isPublicAddress(a!.address), false, a!.address)
})
test('attack: swapping a folder for a link while files are read and written', async () => {
  fs.writeFileSync(path.join(out, 'secret'), 'OUTSIDE')
  fs.mkdirSync(path.join(ws, 'd'))
  fs.writeFileSync(path.join(ws, 'd/secret'), 'inside')
  const swap = run(`ln -s ${out} l; python3 -c "
import ctypes,time
c=ctypes.CDLL(None);t=time.time()
while time.time()-t<4: c.renameat2(-100,b'd',-100,b'l',2)"`)
  await new Promise(r => setTimeout(r, 600))
  let refused = 0,
    fine = 0
  for (const t0 = Date.now(); Date.now() - t0 < 2500;)
    for (let i = 0; i < 200; i++) {
      try {
        assert.notEqual(readInside(ws, 'd/secret'), 'OUTSIDE')
        fine++
      } catch (e) {
        if ((e as Error).name === 'AssertionError') throw e
        refused++
      }
      try {
        writeInside(ws, 'd/planted', 'x')
      } catch {
        refused++
      }
      if (i === 0) await new Promise(r => setImmediate(r))
    }
  await swap
  assert.ok(refused > 20 && fine > 20, `the race was exercised: ${refused} refused, ${fine} fine`)
  assert.deepEqual(fs.readdirSync(out), ['secret'])
})
test('attack: a named pipe or a slow page does not freeze the app', async () => {
  await run('mkfifo pipe')
  assert.throws(() => readInside(ws, 'pipe'))
  const t0 = Date.now()
  await readHtml('<script '.repeat(400_000), 'https://x.example/').catch(() => '')
  assert.ok(Date.now() - t0 < 6000)
  assert.match(JSON.stringify(await readHtml('<p>hello</p>', 'https://x.example/')), /hello/)
})
test('sandbox: time limit stops the command and its children', async () => {
  const t0 = Date.now()
  const r = await run('sleep 60 & sleep 60; echo never', 1500)
  assert.equal(r.timedOut, true)
  assert.ok(Date.now() - t0 < 6000)
  assert.ok(!r.output.includes('never'))
})
test('file paths cannot leave the workspace', async () => {
  await run('ln -s /etc evil; ln -s /etc/hostname evilfile; ln -s /nope/x dangling; mkdir -p ok')
  writeInside(ws, '/workspace/ok/deep/new.txt', 'one')
  writeInside(ws, 'ok/deep/new.txt', '2')
  assert.equal(readInside(ws, 'ok/deep/new.txt'), '2')
  assert.deepEqual(describeWrite(ws, 'ok/./deep/../deep/new.txt'), { path: 'ok/deep/new.txt', exists: true })
  for (const p of [
    '../x',
    '/workspace/../../etc/passwd',
    'evil/passwd',
    'evil/new',
    'evilfile',
    'dangling',
    '.git/config',
    'ok',
  ]) {
    assert.throws(() => writeInside(ws, p, 'x'), Error, p)
    assert.throws(() => openInside(ws, p), Error, p)
  }
  assert.ok(!listInside(ws).some(f => f.path.startsWith('evil')))
})

test('attack: characters that hide or turn text around are shown as marks', () => {
  assert.equal(visible('report\u202efdp.sh'), 'report[U+202E]fdp.sh')
  assert.equal(visible('\u2066a\u2069\u061c'), '[U+2066]a[U+2069][U+061C]')
  assert.equal(visible('a\u200bb\u200dc\ufeffd\u00ade\u{e0041}'), 'a[U+200B]b[U+200D]c[U+FEFF]d[U+00AD]e[U+E0041]')
  assert.equal(visible('\x1b[2Kls\x00'), '[U+001B][2Kls[U+0000]')
  // Ordinary text of any language, line ends and emoji stay as they are.
  for (const same of [
    'a\r\n\tb',
    'é ü 한국어 हिन्दी עברית العربية',
    '❤️ 👩🏽‍💻 👨‍👩‍👧 ✔\ufe0e',
    '1\ufe0f\u20e3 Install, #\ufe0f\u20e3',
    '\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645', // Persian: I want
    '\u0d28\u0d4d\u200d', // the end of many words in Malayalam
    '\u0dc1\u0dca\u200d\u0dbb\u0dd3', // Sinhala: Sri
  ])
    assert.equal(visible(same), same)
  // The same characters where they have no use.
  assert.equal(visible('1\ufe0f.sh x\u200c'), '1[U+FE0F].sh x[U+200C]')
  assert.equal(visible('\u0645\u200c\u200c\u0645'), '\u0645\u200c[U+200C]\u0645')
  const t0 = performance.now()
  visible(`\u0915${'\u094d'.repeat(300_000)}${'\u200d\ufe0f'.repeat(300_000)}`)
  assert.ok(performance.now() - t0 < 2000, 'and long texts are quick')
})
