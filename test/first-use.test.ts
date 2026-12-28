// Nobody needs a password to get started: what a small system lacks comes with the app, and goes only where it belongs.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const home = (process.env.ALCOVE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'alcove-first-')))
after(() => fs.rmSync(home, { recursive: true, force: true }))
const native = (process.env.ALCOVE_NATIVE = path.join(home, 'native'))
const { asRoot, engineEnv, engineLibraries, sandboxState, trySandbox } = await import('../server/system.ts'),
  { runCommand } = await import('../server/sandbox.ts'),
  { saveSettings } = await import('../server/config.ts')

const has = (...names: string[]) => names.map(n => `\t${n} (libc6,x86-64) => /usr/lib/${n}`).join('\n')
const ship = (name: string, text = '') => {
  fs.mkdirSync(path.dirname(path.join(native, name)), { recursive: true })
  fs.writeFileSync(path.join(native, name), text, { mode: 0o755 })
  return path.join(native, name)
}
/** A stand-in for Bubblewrap that fails with a message, or works when there is none. */
const program = (where: string, message = '') =>
  fs.writeFileSync(where, message ? `#!/bin/sh\necho "${message}" >&2\nexit 1\n` : '#!/bin/sh\nexit 0\n', {
    mode: 0o755,
  })

test('run from source, a system that lacks something is asked for it, as before', () => {
  assert.equal(engineLibraries(has('libgomp.so.1', 'libstdc++.so.6')).ok, false)
  assert.equal(engineEnv('/engine', has('libgomp.so.1', 'libstdc++.so.6')).LD_LIBRARY_PATH, '/engine')
  const { v, run } = trySandbox('')
  assert.equal(v.ok, false)
  assert.deepEqual(run, [], 'there is no unprotected fallback')
  assert.match(v.reason, /not installed.*can't run commands or test/)
})
test('the engine gets a shipped library only when the system has none', () => {
  ship('libgomp.so.1/libgomp.so.1')
  ship('libssl.so.3/libssl.so.3')
  const at = (l: string) => path.join(native, l)
  const env = (known: string) => engineEnv('/engine', known).LD_LIBRARY_PATH.split(':')
  assert.equal(engineLibraries(has('libssl.so.4', 'libstdc++.so.6')).ok, true)
  assert.deepEqual(env(has('libssl.so.4', 'libstdc++.so.6')), ['/engine', at('libgomp.so.1'), at('libssl.so.3')])
  // Older copies of what the system has would break its graphics drivers.
  assert.deepEqual(env(has('libssl.so.3', 'libstdc++.so.6')), ['/engine', at('libgomp.so.1')])
  assert.deepEqual(env(has('libgomp.so.1', 'libssl.so.3', 'libstdc++.so.6')), ['/engine'])
  assert.deepEqual(env(''), ['/engine'], 'a system that can not tell keeps its own')
  const c = engineLibraries(has('libssl.so.3'))
  assert.equal(c.ok, false, 'what is not shipped is still asked for')
  assert.ok(/libstdc/.test(c.reason) && !/libgomp/.test(c.reason))
})
test('the Bubblewrap of the system comes first, and the shipped one only without it', () => {
  const own = path.join(home, 'own-bwrap'),
    shipped = ship('bwrap')
  program(own)
  program(shipped)
  assert.equal(trySandbox(own).run.at(-1), own)
  assert.equal(trySandbox('').run.at(-1), shipped)
  program(own, 'bwrap: broken')
  const { v, run } = trySandbox(own)
  assert.ok(!v.ok && !run.length, 'a system that says no is not worked around')
  assert.match(v.reason, /bwrap: broken\./)
})
test('where the system blocks the sandbox, one command allows it, for the Bubblewrap of the system', () => {
  const apparmor = path.join(home, 'apparmor.d'),
    own = path.join(home, 'own-bwrap'),
    shipped = path.join(native, 'bwrap')
  fs.mkdirSync(apparmor)
  for (const f of [own, shipped]) program(f, 'bwrap: setting up uid map: Permission denied')
  const install = (system: string) => trySandbox(system, apparmor).v.command.split(' && ')[0]
  assert.equal(install(own), 'sudo apt install apparmor-profiles')
  assert.equal(install(''), 'sudo apt install bubblewrap apparmor-profiles')
  assert.match(trySandbox('', apparmor).v.reason, /blocks the sandbox/)
  assert.ok(!asRoot(trySandbox('', apparmor).v.command).includes('sudo'))
  fs.writeFileSync(path.join(apparmor, 'bwrap-userns-restrict'), '')
  assert.equal(trySandbox('', apparmor).v.command, 'sudo apt install bubblewrap', 'newer ones have the profile')
  program(shipped, 'bwrap: No permissions to create new namespace.')
  const { v, run } = trySandbox('', apparmor)
  assert.match(v.reason, /comes with the app can't start: bwrap: No permissions to create new namespace\. The one/)
  assert.deepEqual(run, [])
})
test('without the sandbox, the model and every page know why commands do not run, and that Setup can help', () => {
  const bin = path.join(home, 'none')
  fs.mkdirSync(bin)
  program(path.join(bin, 'bwrap'), 'bwrap: broken')
  const code = `
    const { harnesses } = await import('./server/harness.ts')
    const { launcher } = await import('./server/system.ts')
    const { toolsFor } = await import('./server/tools.ts')
    const { system } = await import('./server/agent.ts')
    const { placeFor } = await import('./server/projects.ts')
    let connection = ''
    try { launcher() } catch (e) { connection = e.message }
    const told = m => system(m, toolsFor(m, {}), placeFor(''))
    const hermes = harnesses().find(h => h.id === 'hermes').missing
    console.log(JSON.stringify({ connection, hermes, code: told('code'), agent: told('agent'), chat: told('chat') }))`
  const { stdout } = spawnSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', code], {
    cwd: path.resolve(import.meta.dirname, '..'),
    env: { ...process.env, PATH: `${bin}:/usr/bin:/bin`, ALCOVE_HOME: path.join(home, 'skipped') },
    encoding: 'utf8',
  })
  const said = JSON.parse(stdout)
  for (const page of [said.connection, said.hermes])
    assert.match(page, /bwrap: broken\..*Open Setup to see what to do\.$/)
  for (const m of [said.code, said.agent]) {
    assert.match(m, /You can't run commands here.*Never say that you ran.*open Setup.*"Sandbox for commands"/)
    assert.ok(!/run_command|Run what you wrote/.test(m), m)
  }
  assert.ok(!/run commands/.test(said.chat))
})
test('commands of agents never see library paths of the app', { skip: !sandboxState().ok }, async () => {
  const ws = path.join(home, 'ws'),
    socket = path.join(home, 'socket')
  fs.mkdirSync(ws, { recursive: true })
  fs.writeFileSync(socket, '')
  process.env.LD_LIBRARY_PATH = engineEnv('/engine', has('libstdc++.so.6')).LD_LIBRARY_PATH
  try {
    const { output } = await runCommand(`env; ls ${native} && echo REACHED`, socket, { workspace: ws })
    assert.ok(/HOME=/.test(output) && !/LD_|REACHED/.test(output), output)
  } finally {
    delete process.env.LD_LIBRARY_PATH
  }
})
test('an engine that the user named is left alone', () => {
  saveSettings({ llamaServer: '/opt/mine/llama-server' })
  assert.equal(engineLibraries(has('libstdc++.so.6')).ok, true)
  saveSettings({ llamaServer: '' })
})
