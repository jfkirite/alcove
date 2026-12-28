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
process.env.XDG_DATA_HOME = path.join(home, 'share')
const { autostart, newer, refreshAutostart, setAutostart, setShortcuts } = await import('../server/autostart.ts')
const { asRoot, bestVariant, distro, engineLibraries, hardware, installSystem, oldSystem } =
    await import('../server/system.ts'),
  { getFeatures, setPlace, setupState, tidyInstalls } = await import('../server/setup.ts'),
  { enginesDir, modelsDir, saveSettings, settings } = await import('../server/config.ts'),
  { checkNew } = await import('../server/projects.ts')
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
test('each kind of work asks for what it needs, once, and says why it can not run', async () => {
  const s = await setupState()
  const of = (id: string) => s.features.find(f => f.id === id)!
  assert.deepEqual(
    s.features.map(f => f.id),
    ['chat', 'code', 'image', 'video'],
  )
  for (const f of s.features) assert.ok(f.parts.includes('engine') && f.models.includes(s.suggested), f.id)
  assert.ok(of('video').parts.includes('media') && of('video').models.includes('image'))
  for (const f of s.features) for (const m of f.models) if (!f.why) assert.ok(s.models.find(x => x.id === m)!.fits, m)
  await assert.rejects(getFeatures([]), /Pick at least one/)
  await assert.rejects(getFeatures(['nonsense']), /Pick at least one/)
})
test('models and engines can go to another folder, until something is installed', async () => {
  fs.rmSync(path.join(home, 'models'), { recursive: true, force: true })
  const base = fs.mkdtempSync(path.join(os.homedir(), 'alcove-test-'))
  try {
    setPlace(base)
    assert.equal(settings().filesDir, path.join(base, 'Alcove'))
    assert.equal(enginesDir(), path.join(base, 'Alcove/engines'))
    assert.equal(modelsDir(), path.join(base, 'Alcove/models'))
    assert.deepEqual(fs.readdirSync(base), [], 'trying the place leaves nothing behind')
    for (const p of ['/etc', os.homedir(), path.join(os.homedir(), '.config'), 'relative'])
      assert.throws(() => setPlace(p), p)
    setPlace(base) // picking the same place again is fine
    for (const p of [base, path.join(base, 'Alcove')]) {
      fs.mkdirSync(p, { recursive: true })
      assert.throws(() => checkNew(p), /engines and models/, 'agents never reach the programs the app runs')
    }
    assert.ok(checkNew(fs.mkdtempSync(path.join(base, 'beside-'))))
    // A half-finished download counts for what is left, and its leftovers go at the next start.
    const chat = path.join(modelsDir(), 'chat/x')
    fs.mkdirSync(chat, { recursive: true })
    const left = async () => (await setupState()).models.find(m => m.id === 'light')!.left
    const before = await left()
    fs.writeFileSync(path.join(chat, 'Qwen3.5-4B-Q4_K_M.gguf.0123456789ab.part'), '')
    fs.truncateSync(path.join(chat, 'Qwen3.5-4B-Q4_K_M.gguf.0123456789ab.part'), 2e9)
    assert.ok(Math.abs(before - (await left()) - 2) < 0.01)
    fs.rmSync(modelsDir(), { recursive: true })
    fs.mkdirSync(path.join(enginesDir(), '.new-abc'), { recursive: true })
    tidyInstalls()
    assert.deepEqual(fs.readdirSync(enginesDir()), [])
    fs.mkdirSync(path.join(base, 'Alcove/engines/llama'), { recursive: true })
    assert.throws(() => setPlace(''), /installed already/)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
    assert.equal((await setupState()).place.away, true, 'a drive that is gone is noticed')
    saveSettings({ filesDir: '' })
  }
})
test('the one-file version keeps its own copy, which only a newer one replaces', () => {
  const file = path.join(home, 'Alcove-Setup.AppImage')
  const copy = path.join(home, 'Alcove.AppImage')
  const launch = process.env.ALCOVE_LAUNCH
  process.env.ALCOVE_LAUNCH = JSON.stringify([file])
  try {
    fs.writeFileSync(file, 'one')
    setShortcuts({ menu: true, desktop: false })
    assert.equal(fs.readFileSync(copy, 'utf8'), 'one')
    assert.ok(fs.statSync(copy).mode & 0o100)
    const entry = path.join(home, 'share/applications/alcove.desktop')
    if (!fs.existsSync('/usr/share/applications/alcove.desktop'))
      assert.ok(fs.readFileSync(entry, 'utf8').includes(`Exec="${copy}"\n`))
    fs.writeFileSync(file, 'two')
    refreshAutostart()
    assert.equal(fs.readFileSync(copy, 'utf8'), 'one', 'the same version is left alone')
    fs.writeFileSync(copy + '.version', '0.0.1')
    refreshAutostart()
    assert.equal(fs.readFileSync(copy, 'utf8'), 'two')
  } finally {
    process.env.ALCOVE_LAUNCH = launch
  }
  assert.ok(newer('0.1.10', '0.1.9') && !newer('0.1.3', '0.1.3') && !newer('0.1.3', '0.2.0') && newer('1.0.0', '0.9.9'))
})
test('a missing program is installed through the password window of the system, with a fixed command', async () => {
  assert.equal(asRoot('sudo apt install bubblewrap'), 'apt-get install -y bubblewrap')
  assert.equal(asRoot('sudo pacman -S --needed bubblewrap'), 'pacman -S --noconfirm --needed bubblewrap')
  assert.equal(asRoot('sudo zypper install a b'), 'zypper --non-interactive install a b')
  assert.ok(!asRoot('sudo apt install x && sudo install -m 644 a b && sudo c').includes('sudo'))
  for (const id of ['', 'rm', 'sandbox; rm -rf /']) await assert.rejects(installSystem(id), /Unknown/)
})
test('a system without what the engine needs is told before anything is downloaded', () => {
  const has = (...names: string[]) => names.map(n => `\t${n} (libc6,x86-64) => /usr/lib/${n}`).join('\n')
  assert.equal(engineLibraries(has('libgomp.so.1', 'libssl.so.3', 'libstdc++.so.6')).ok, true)
  assert.equal(engineLibraries('').ok, true, 'a system that can not tell is not judged')
  const c = engineLibraries(
    `${has('libssl.so.3', 'libstdc++.so.6')}\n\tlibgomp.so.1 (libc6) => /usr/lib32/libgomp.so.1`,
  )
  assert.equal(c.ok, false, 'the 32-bit one does not count')
  assert.match(c.reason, /libgomp\.so\.1/)
  assert.ok(!/libssl/.test(c.reason))
  assert.equal(
    engineLibraries(has('libgomp.so.1', 'libssl.so.4', 'libstdc++.so.6')).ok,
    false,
    'version 4 is not version 3',
  )
})
