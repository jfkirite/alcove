// Opening the user's programs: found by name, started as they are, and never from a folder that agents can write in.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alcove-apps-'))
const dir = (...p: string[]) => path.join(tmp, ...p)
Object.assign(process.env, {
  ALCOVE_DATA: dir('data'),
  ALCOVE_WORKSPACE: dir('ws'),
  XDG_DATA_HOME: dir('home'),
  XDG_DATA_DIRS: dir('system'),
  XDG_CONFIG_HOME: dir('config'),
  HOME: dir('user'),
})
for (const d of ['config', 'user/Desktop', 'project']) fs.mkdirSync(dir(d), { recursive: true })
const { commandOf, findApp, listApps, openApp } = await import('../server/apps.ts')
const { addProject } = await import('../server/db.ts')
const { examine, toolsFor, traits } = await import('../server/tools.ts')
const { placeFor } = await import('../server/projects.ts')
after(() => fs.rmSync(tmp, { recursive: true, force: true }))

const NODE = process.execPath
function entry(file: string, name: string, more = '', exec = `"${NODE}" -v`, mode = 0o644) {
  fs.mkdirSync(path.dirname(dir(file)), { recursive: true })
  fs.writeFileSync(
    dir(file),
    `[Desktop Entry]\nType=Application\nName=${name}\nExec=${exec}\n${more}\n[Desktop Action x]\nName=Other\nExec=/bin/false\n`,
    { mode },
  )
}
const names = () => listApps().map(a => a.name)

test('the command line of an entry is split by its rules, without places for files', () => {
  assert.deepEqual(commandOf('steam steam://rungameid/1', 'x'), ['steam', 'steam://rungameid/1'])
  assert.deepEqual(commandOf('"/opt/My App/run" --name %c %U --half=50%% ""', 'Two Words'), [
    '/opt/My App/run',
    '--name',
    'Two Words',
    '--half=50%',
    '',
  ])
  assert.deepEqual(commandOf('sh -c "echo \\"$HOME\\" ; ls"', 'x'), ['sh', '-c', 'echo "$HOME" ; ls'])
})
test('apps are found by their name, their kind and in another language', () => {
  entry(
    'system/applications/painter.desktop',
    'Krita Paint',
    'GenericName=Digital Painting\nName[de]=Malprogramm Krita',
  )
  entry('system/applications/web.desktop', 'Web')
  entry('system/applications/web-two.desktop', 'Web Two')
  for (const n of ['krita paint', 'KRITA', 'paint', 'digital painting', 'malprogramm', 'Krita Paint app'])
    assert.equal(findApp(n).name, 'Krita Paint', n)
  assert.equal(findApp('web').name, 'Web', 'the exact name wins')
  entry('system/applications/pad1.desktop', 'Note Pad One')
  entry('system/applications/pad2.desktop', 'Note Pad Two')
  assert.throws(() => findApp('note pad'), /Several apps fit.*Note Pad One, Note Pad Two/)
  assert.throws(() => findApp('two'), /Several apps/)
  assert.throws(() => findApp('Quake'), /no app called "Quake"/)
  for (const n of ['', '  ', '%', '/bin/sh', '../../x']) assert.throws(() => findApp(n), /no app/, n)
})
test('hidden, broken and missing programs do not count, and the user can replace an entry', () => {
  entry('system/applications/a.desktop', 'Hidden One', 'NoDisplay=true')
  entry('system/applications/b.desktop', 'Gone', '', '/nowhere/program')
  entry('system/applications/c.desktop', 'Not Installed', 'TryExec=/nowhere/program')
  entry('system/applications/d.desktop', 'Old Name')
  entry('home/applications/d.desktop', 'New Name')
  entry('system/applications/e.desktop', 'Removed By User')
  entry('home/applications/e.desktop', 'Removed By User', 'Hidden=true')
  entry('system/applications/t.desktop', 'Text Tool', 'Terminal=true')
  const all = names()
  for (const n of ['Hidden One', 'Gone', 'Not Installed', 'Old Name', 'Removed By User', 'Other'])
    assert.ok(!all.includes(n), n)
  assert.ok(all.includes('New Name'))
  assert.throws(() => findApp('Text Tool'), /in a terminal/)
})
test('desktop icons count when they are marked as programs', () => {
  entry('user/Desktop/game.desktop', 'My Game', '', `"${NODE}" -v`, 0o755)
  entry('user/Desktop/download.desktop', 'From The Web')
  assert.ok(names().includes('My Game') && !names().includes('From The Web'))
})
test('attack: an entry that an agent could have written is never used', () => {
  entry('project/steam.desktop', 'Steam', '', '/bin/false', 0o755)
  entry('ws/steam.desktop', 'Steam Two', '', '/bin/false', 0o755)
  fs.symlinkSync(dir('project/steam.desktop'), dir('home/applications/linked.desktop'))
  fs.symlinkSync(dir('ws/steam.desktop'), dir('user/Desktop/linked.desktop'))
  assert.ok(names().includes('Steam'), 'an ordinary folder of the user')
  addProject('p', dir('project'))
  assert.ok(!names().some(n => n.startsWith('Steam')))
  addProject('desk', dir('user/Desktop'))
  assert.ok(!names().includes('My Game'), 'a desktop that is a project is written by agents too')
})
test('the question shows what really starts, and every app needs its own yes', async () => {
  const seen = await examine('open_app', { name: 'web' }, placeFor(''))
  assert.deepEqual(seen.about, [
    { label: 'App', value: 'Web' },
    { label: 'Starts', value: `${NODE} -v` },
  ])
  await assert.rejects(examine('open_app', { name: 'nothing like it' }, placeFor('')), /no app/)
  const t = traits('open_app')
  assert.ok(t.risky && t.host)
  for (const mode of ['chat', 'code', 'agent'] as const)
    assert.ok(toolsFor(mode, { web: true, desktop: false }).includes('open_app'), mode)
  assert.ok(!toolsFor('agent', { web: true, desktop: false }, true).includes('open_app'), 'helpers do not open apps')
})
test('an app starts on its own, without settings of this app, and an early end is reported', async () => {
  const out = dir('started.json')
  const code = `require('fs').writeFileSync(process.argv[1], JSON.stringify({ args: process.argv.slice(2), keys: Object.keys(process.env), cwd: process.cwd() })); setTimeout(() => {}, 2500)`
  fs.writeFileSync(dir('app.js'), code.replace('process.argv[1]', 'process.argv[2]').replace('slice(2)', 'slice(3)'))
  process.env.ELECTRON_RUN_AS_NODE = '1'
  entry('system/applications/real.desktop', 'Real App', '', `"${NODE}" ${dir('app.js')} ${out} "two words" %U`)
  assert.match(await openApp(findApp('real app')), /Real App was started/)
  const got = JSON.parse(fs.readFileSync(out, 'utf8'))
  assert.deepEqual(got.args, ['two words'])
  assert.equal(got.cwd, fs.realpathSync(dir('user')))
  assert.ok(!got.keys.some((k: string) => /^(ALCOVE|ELECTRON)_/.test(k)))
  entry('system/applications/bad.desktop', 'Bad App', '', '/bin/false')
  await assert.rejects(openApp(findApp('bad app')), /closed again at once \(exit code 1\)/)
})
