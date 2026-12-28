// Stopping screen control, with a stand-in for the helper. The real screen is never touched.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const home = (process.env.ALCOVE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'alcove-dsk-')))
after(() => fs.rmSync(home, { recursive: true, force: true }))
const starts = path.join(home, 'starts'),
  usual = process.env.PATH
// Answers everything except typing, which it never finishes.
fs.writeFileSync(
  path.join(home, 'python3'),
  `#!${process.execPath}
require('fs').appendFileSync(${JSON.stringify(starts)}, 'x')
require('readline').createInterface({ input: process.stdin }).on('line', l => { const q = JSON.parse(l); if (q.op !== 'type') console.log(JSON.stringify({ id: q.id, ok: true })) }).on('close', () => process.exit())`,
  { mode: 0o755 },
)
process.env.PATH = `${home}:${usual}`
const { saveSettings } = await import('../server/config.ts')
const { claimDesktop, desktop, desktopActive, stopDesktop } = await import('../server/desktop.ts')
saveSettings({ desktopControl: true })
test('stopping ends a step that is still going, and it can not start again by itself', async () => {
  claimDesktop('a')
  await desktop('peek')
  assert.ok(desktopActive())
  const typing = assert.rejects(desktop('type', { text: 'long' }), /stopped/)
  await new Promise(r => setTimeout(r, 50))
  stopDesktop('a')
  await typing
  assert.equal(desktopActive(), false)
  await assert.rejects(desktop('screenshot'), /stopped/)
  assert.equal(fs.readFileSync(starts, 'utf8'), 'x')
})
test('an old helper that ends late does not disturb the next one', async () => {
  claimDesktop('b')
  await desktop('peek')
  await new Promise(r => setTimeout(r, 300))
  await desktop('peek')
  assert.ok(desktopActive())
  stopDesktop('b')
})
test('a missing Python is reported and does not hang', async () => {
  process.env.PATH = path.join(home, 'nothing')
  claimDesktop('c')
  await assert.rejects(desktop('peek'))
  process.env.PATH = usual
})
