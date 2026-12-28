// Recognising distros, graphics cards and what a computer can run.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const home = (process.env.ALCOVE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'alcove-sys-')))
after(() => fs.rmSync(home, { recursive: true, force: true }))
process.env.XDG_CONFIG_HOME = path.join(home, 'cfg')
process.env.ALCOVE_LAUNCH = JSON.stringify(['/opt/My "App" 100%/al$cove'])
const { autostart, setAutostart } = await import('../server/autostart.ts')
const { bestVariant, distro, hardware, oldSystem } = await import('../server/system.ts'),
  { setupState } = await import('../server/setup.ts')
type H = Parameters<typeof bestVariant>[0]
const pc = (gpu: H['gpu'], vulkan = true): H => ({ cpu: '', avx2: true, ramGb: 16, gpu, vulkan })
test('each kind of computer gets the right engine', () => {
  const nv = (driver: number) => pc({ vendor: 'nvidia', name: '', vramMb: 8000, driver })
  assert.deepEqual(
    [
      nv(620),
      nv(550),
      nv(470),
      pc({ vendor: 'amd', name: '', vramMb: 8000, driver: 0 }),
      pc({ vendor: 'intel', name: '', vramMb: 0, driver: 0 }, false),
      pc(null),
    ].map(bestVariant),
    ['cuda13', 'cuda12', 'vulkan', 'vulkan', 'cpu', 'cpu'],
  )
})
test('systems too old for the engine are told before downloading', () => {
  assert.deepEqual(
    ['2.35', '2.36', '2.38', '2.42', ''].map(v => !!oldSystem(v)),
    [true, true, false, false, false],
  )
})
test('distros are recognised, including ones based on others', () => {
  const f = (s: string) => distro(s).family
  assert.deepEqual(
    [
      f('ID=ubuntu\nID_LIKE=debian'),
      f('ID=linuxmint\nID_LIKE="ubuntu debian"'),
      f('ID=fedora'),
      f('ID=cachyos\nID_LIKE=arch'),
      f('ID="opensuse-tumbleweed"\nID_LIKE="opensuse suse"'),
      f('ID=nixos'),
    ],
    ['debian', 'debian', 'fedora', 'arch', 'suse', 'other'],
  )
})
test('setup describes this computer and starts with nothing installed', async () => {
  const s = await setupState(true),
    h = await hardware()
  assert.equal(s.parts.find(p => p.id === 'media')!.ready, false)
  assert.ok(s.models.every(m => !m.ready))
  assert.ok(h.ramGb > 1)
  assert.ok(s.models.some(m => m.id === s.suggested && m.fits))
})
test('a suggested model counts as installed in any folder, but only with all its files', async () => {
  const dir = path.join(home, 'models/chat/any'),
    ready = async () => (await setupState()).models.filter(m => m.ready).map(m => m.id)
  const add = async (f: string) => {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, f), '')
    return ready()
  }
  assert.deepEqual(await add('Another-7B-Q4_K_M.gguf'), [])
  assert.deepEqual(await add('Qwen3.5-4B-Uncensored-Q4_K_M.gguf'), [])
  assert.deepEqual(await add('mmproj-Qwen3.5-4B.gguf'), ['light'])
})
test('start at login writes a safe entry and removes it again', () => {
  const f = path.join(process.env.XDG_CONFIG_HOME!, 'autostart/alcove.desktop')
  assert.deepEqual(autostart(), { can: true, on: false })
  assert.deepEqual(setAutostart(true), { can: true, on: true })
  assert.ok(
    fs.readFileSync(f, 'utf8').includes('Exec="/opt/My \\\\"App\\\\" 100%%/al\\\\$cove" "--hidden"\n'),
    fs.readFileSync(f, 'utf8'),
  )
  assert.deepEqual(setAutostart(false), { can: true, on: false })
  assert.ok(!fs.existsSync(f))
})
