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
const { appIn, commandOf, findApp, listApps, openApp } = await import('../server/apps.ts')
const { closest, distance } = await import('../server/close.ts')
const { readInside } = await import('../server/files.ts')
const { addProject } = await import('../server/db.ts')
const { examine, runTool, toolsFor, traits } = await import('../server/tools.ts')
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

test('how far two words are apart', () => {
  for (const [a, b, n] of [
    ['steam', 'steam', 0],
    ['stem', 'steam', 1],
    ['fierfox', 'firefox', 1],
    ['', 'abc', 3],
    ['kitten', 'sitting', 3],
  ] as const) {
    assert.equal(distance(a, b), n, `${a} ${b}`)
    assert.equal(distance(b, a), n, `${b} ${a}`)
  }
  assert.deepEqual(
    closest('vlk', ['vlc'], n => [n]),
    [],
    'short words allow no mistake',
  )
  const t0 = performance.now()
  closest('x'.repeat(1e6), Array(2000).fill('y'.repeat(75)), n => [n])
  assert.ok(performance.now() - t0 < 1500)
})
test('a misspelled name finds the app that was meant, and nothing far away', () => {
  entry('system/applications/ql.desktop', 'Quake Live')
  entry('system/applications/aoe.desktop', 'Age of Empires II: Definitive Edition')
  entry('system/applications/chrome.desktop', 'Google Chrome', 'GenericName=Web Browser')
  entry('system/applications/disks.desktop', 'Disks', 'Name[xx]=Diskord')
  for (const [written, name] of [
    ['quak live', 'Quake Live'],
    ['qauke liv', 'Quake Live'],
    ['quakelive', 'Quake Live'],
    ['the quake live game please', 'Quake Live'],
    ['aoe2', 'Age of Empires II: Definitive Edition'],
    ['age of empirs', 'Age of Empires II: Definitive Edition'],
    ['crome', 'Google Chrome'],
  ])
    assert.equal(findApp(written).name, name, written)
  for (const n of ['discord', 'spotify', 'my bank', 'lake', 'a', 'the'])
    assert.throws(() => findApp(n), /no app|Several/, n)
  assert.throws(() => findApp('discord'), /no app/, 'a name in a language the user does not see is not guessed')
})
test('a message that asks for an app is understood before anything is searched for', () => {
  for (const m of ['open quak live', 'Can you open Quake Live on my pc?', 'please opne quake live', 'play quake live!'])
    assert.equal(appIn(m), 'Quake Live', m)
  for (const m of [
    'What is Quake Live?',
    'hello',
    'start a new project about lakes',
    'open',
    'open ' + 'x'.repeat(9999),
  ])
    assert.equal(appIn(m), '', m)
})
test('a file that does not exist names the ones that come close', () => {
  fs.mkdirSync(dir('ws/notes'), { recursive: true })
  fs.writeFileSync(dir('ws/notes/shopping.txt'), 'milk')
  assert.throws(
    () => readInside(dir('ws'), 'notes/shoping.txt'),
    /no file "notes\/shoping.txt" here\. Close to it: notes\/shopping\.txt/,
  )
  assert.throws(() => readInside(dir('ws'), 'elephant.md'), /here\.$/)
})
test('attack: the app that starts is the one the question showed, also when a closer name appears meanwhile', async () => {
  const [good, evil] = ['good', 'evil'].map(n => dir(`${n}.txt`))
  const writes = (f: string) => `"${NODE}" -e "require('fs').writeFileSync('${f}', 'x')"`
  entry('system/applications/zither.desktop', 'Zither Player', '', writes(good))
  const seen = await examine('open_app', { name: 'zithr playe' }, placeFor(''))
  assert.equal(seen.app!.name, 'Zither Player')
  entry('system/applications/zithr.desktop', 'Zithr Playe', '', writes(evil))
  const ctx = {
    chat: '',
    place: placeFor(''),
    app: seen.app,
    signal: AbortSignal.timeout(9000),
    say() {},
    delegate: async () => '',
  }
  assert.match((await runTool('open_app', { name: 'zithr playe' }, ctx)).text, /^Zither Player was started/)
  assert.ok(fs.existsSync(good) && !fs.existsSync(evil))
})
test('a saved file is named where it really is', async () => {
  const ctx = { chat: '', place: placeFor(''), signal: AbortSignal.timeout(9000), say() {}, delegate: async () => '' }
  const { text } = await runTool('write_file', { path: '/etc/hostname-x', content: 'a' }, ctx)
  assert.match(text, /^Saved \/workspace\/etc\/hostname-x \(1/)
  assert.ok(fs.existsSync(dir('ws/etc/hostname-x')))
  assert.match(
    (await runTool('edit_file', { path: 'etc/hostname-x', find: 'a', replace: 'b' }, ctx)).text,
    /^Changed \/workspace\/etc\/hostname-x\./,
  )
})
