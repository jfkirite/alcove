// Finding chats: by title and by what was said, however it is written, and always as the chats are now.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Part } from '../server/db.ts'
const data = (process.env.ALCOVE_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'alcove-find-')))
after(() => fs.rmSync(data, { recursive: true, force: true }))
const d = await import('../server/db.ts')
const { readAll, search } = await import('../server/search.ts')
const { marks, pieces, wordsOf } = await import('../server/match.ts')

const text = (t: string): Part[] => [{ type: 'text', text: t }]
const chat = (title: string, ...said: string[]) => {
  const c = d.createChat('chat', title)
  return { ...c, messages: said.map((t, i) => d.addMessage(c.id, i % 2 ? 'assistant' : 'user', text(t)).id) }
}
const titles = (q: string) => search(q).list.map(f => f.chat.title)
/** The found words of a text in brackets. */
const show = (p: [string, boolean][]) => p.map(([t, found]) => (found ? `[${t}]` : t)).join('')

const kite = chat('Red kite', 'A red kite over green hills', 'Here is a **picture** of it.')
chat('Kuchen', 'Wie backe ich einen Käsekuchen?', 'Mit Quark. Die Stromrechnung bleibt klein.')
chat('Crème brûlée', 'How do I make the crust?', 'Use a small torch.')
chat('Travel', 'Was kostet eine Reise nach Łódź oder İstanbul?', 'Not much. Ask on the main Straße.')
chat('旅行', '我想去东京看樱花', 'パンを食べる')
chat('नमस्ते', 'मुझे हिन्दी में लिखो', 'ठीक है')

test('finds words in titles and messages, whatever the capitals and accents', () => {
  for (const [q, title] of [
    ['KITE', 'Red kite'],
    ['hil', 'Red kite'],
    ['creme brulee', 'Crème brûlée'],
    ['CRÈME', 'Crème brûlée'],
    ['kasekuchen', 'Kuchen'],
    ['lodz', 'Travel'],
    ['istanbul', 'Travel'],
    ['ISTANBUL', 'Travel'],
    ['strasse', 'Travel'],
    ['樱花', '旅行'],
    ['食べ', '旅行'],
    ['हिन्दी', 'नमस्ते'],
  ])
    assert.deepEqual(titles(q), [title], q)
})
test('several words can be in different messages, and all of them have to be there', () => {
  assert.deepEqual(titles('brulee torch'), ['Crème brûlée'])
  assert.deepEqual(titles('torch hills'), [])
  assert.deepEqual(titles('東京 kite'), [])
})
test('part of a long word and small mistakes are enough', () => {
  assert.deepEqual(titles('rechnung'), ['Kuchen'])
  const wrong = search('pictrue')
  assert.deepEqual(
    wrong.list.map(f => f.chat.title),
    ['Red kite'],
  )
  assert.deepEqual(wrong.instead, [['pictrue', 'picture']])
  assert.deepEqual(titles('kxte'), ['Red kite'])
  assert.deepEqual(titles('xqzwv'), [])
  assert.deepEqual(search('hills').instead, [])
})
test('shows the place with the words marked, without the signs of Markdown', () => {
  const [f] = search('Picture red').list
  assert.equal(show(f.title), '[Red] kite')
  assert.deepEqual(
    f.places.map(p => [p.message, p.mine, show(p.text)]),
    [
      [kite.messages[1], false, 'Here is a [picture] of it.'],
      [kite.messages[0], true, 'A [red] kite over green hills'],
    ],
  )
  const long = chat('Long', `${'word '.repeat(400)}needle${' word'.repeat(400)}`)
  const [found] = search('needle').list
  assert.match(show(found.places[0].text), /^… (word )+\[needle\]( word)+ …$/)
  assert.ok(show(found.places[0].text).length < 200)
  d.deleteChat(long.id)
})
test('marks fit letters that change their length, and never break one', () => {
  const at = (t: string, ...w: string[]) => show(pieces(t, w.flatMap(wordsOf)))
  assert.equal(at('Große Straße', 'strasse'), 'Große [Straße]')
  assert.equal(at('Straße', 'stras'), '[Straß]e')
  assert.equal(at('I went to İstanbul', 'istanbul'), 'I went to [İstanbul]')
  assert.equal(at('Cre\u0300me', 'creme'), '[Cre\u0300me]')
  assert.equal(at('한국어', '하'), '[한]국어')
  assert.equal(at('a cat and a hat', 'a'), '[a] cat [a]nd [a] hat', 'short words only where a word starts')
  assert.equal(at('🎈 kite 🎈', 'kite'), '🎈 [kite] 🎈')
  assert.deepEqual(marks('abc', []), [])
})
test('attack: signs that mean something to a search are only text', () => {
  for (const q of [
    '"',
    '*',
    'kite"',
    'kite* OR hills',
    '(kite',
    'NEAR(',
    'a:b',
    "'; DROP TABLE chats",
    '{',
    '\0',
    '-',
    '^kite',
    ' ',
  ])
    assert.ok(Array.isArray(search(q).list), q)
  assert.deepEqual(titles('"red" (kite)*'), ['Red kite'])
  assert.deepEqual(search('?!').list, [])
  assert.ok(search('kite '.repeat(5000)).list.length === 1)
  chat('Regex', 'C++ (x|y) [z] a.b')
  assert.match(show(search('c++ (x|y)').list[0].places[0].text), /^\[C\]\+\+ \(\[x\]/)
})
test('a rename, a change, another version and a deleted chat are seen at once', () => {
  const c = chat('Before', 'walrus', 'penguin')
  d.renameChat(c.id, 'Garden')
  assert.deepEqual(titles('before'), [])
  assert.deepEqual(titles('garden'), ['Garden'])
  d.saveParts(c.messages[1], text('albatross'))
  assert.deepEqual([titles('penguin'), titles('albatross')], [[], ['Garden']])
  // What is not shown now is still found, and named by its message, so that it can be shown.
  d.startAnswer(c.id, { mode: 'chat', model: '', harness: '' }, undefined, c.messages[0])
  assert.equal(search('albatross').list[0].places[0].message, c.messages[1])
  d.showVersion(c.id, c.messages[1])
  assert.equal(search('albatross').list.length, 1)
  d.deleteChat(c.id)
  assert.deepEqual([titles('garden'), titles('walrus'), titles('albatross')], [[], [], []])
})
test('accident: a message of blanks, or one that can not be read, does not hold up the search', () => {
  const c = chat('Blanks', `otter${'\n \t'.repeat(60_000)}otter${'| '.repeat(60_000)}`)
  d.db.prepare('UPDATE messages SET parts=? WHERE id=?').run('[{"type":"te', kite.messages[1])
  d.changed.add(kite.messages[1])
  const t0 = performance.now()
  assert.deepEqual(titles('otter'), ['Blanks'])
  assert.deepEqual([titles('kite'), titles('picture')], [['Red kite'], []])
  assert.ok(performance.now() - t0 < 1000, `${performance.now() - t0} ms`)
  d.saveParts(kite.messages[1], text('Here is a **picture** of it.'))
  d.deleteChat(c.id)
})
test('accident: a word that stands in one message thousands of times does not hold up the search', async () => {
  const log = chat('Log', `${'fox in the log\n'.repeat(30_000)}fox fox fox and the end`)
  await readAll()
  const t0 = performance.now()
  const [found] = search('fox').list
  assert.ok(performance.now() - t0 < 1000, `${performance.now() - t0} ms`)
  assert.match(show(found.places[0].text), /\[fox\] \[fox\] \[fox\] and the end$/, 'the place with the most of them')
  d.deleteChat(log.id)
})
test('chats of a project are found with their project, and go with it', () => {
  const p = d.addProject('Site', '/x')
  const c = d.createChat('code', 'Buttons', p.id)
  d.addMessage(c.id, 'user', text('zebra stripes'))
  assert.equal(search('zebra').list[0].chat.projectId, p.id)
  d.removeProject(p.id)
  assert.deepEqual(titles('zebra'), [])
})
test('accident: an index that is damaged while the app runs never stops a chat', t => {
  t.mock.method(console, 'error', () => {})
  const c = chat('Going on', 'narwhal')
  assert.deepEqual(titles('narwhal'), ['Going on'])
  for (const end of ['', '-wal', '-shm']) fs.writeFileSync(path.join(data, 'search.db' + end), 'x'.repeat(50_000))
  const how = { mode: 'chat', model: '', harness: '' } as const
  d.startAnswer(c.id, how, text('ibex'))
  d.startAnswer(c.id, how, text('okapi'), c.messages[0])
  d.showVersion(c.id, d.getKept(c.id)[0].id)
  assert.equal(d.getMessages(c.id)[1].parts.length, 1)
  assert.deepEqual([titles('ibex'), titles('okapi'), titles('torch')], [['Going on'], ['Going on'], ['Crème brûlée']])
  d.deleteChat(c.id)
})
test('accident: a full drive ends the reading and gets its room back, and the search works again later', async t => {
  const errors = t.mock.method(console, 'error', () => {})
  await readAll()
  const { page_count: size } = d.db.prepare('PRAGMA find.page_count').get() as { page_count: number }
  d.db.exec(`PRAGMA find.max_page_count=${size}`)
  const c = chat('Full', Array.from({ length: 20_000 }, (_, i) => `gnu${i.toString(36)}`).join(' '))
  await readAll()
  assert.equal(errors.mock.callCount(), 2, 'it is not tried again and again')
  assert.ok(!fs.existsSync(path.join(data, 'search.db')))
  assert.deepEqual([titles('gnu1'), titles('torch')], [['Full'], ['Crème brûlée']])
  d.deleteChat(c.id)
})
const other = (code: string) =>
  execFileSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', code], {
    cwd: path.resolve(import.meta.dirname, '..'),
    env: { ...process.env, ALCOVE_DATA: data },
    encoding: 'utf8',
  })
test('what another version of the app changed meanwhile is noticed at the start', async () => {
  await readAll()
  const gone = chat('Gone', 'flamingo')
  assert.deepEqual(titles('flamingo'), ['Gone'])
  // Another program writes to the chats, as version 0.4.0 would, which knows nothing of the index.
  other(`const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(process.env.ALCOVE_DATA + '/alcove.db')
    db.exec("PRAGMA foreign_keys=ON; DELETE FROM chats WHERE id='${gone.id}'; UPDATE chats SET title='Blue pelican' WHERE id='${kite.id}'")`)
  await readAll()
  assert.deepEqual([titles('flamingo'), titles('pelican'), titles('red')], [[], ['Blue pelican'], ['Blue pelican']])
})
test('a damaged index is made again, and the chats are not touched', () => {
  const before = d.listChats()
  for (const junk of ['not a database at all, but long enough to be looked at. '.repeat(100), '']) {
    for (const end of ['-wal', '-shm']) fs.rmSync(path.join(data, 'search.db' + end), { force: true })
    fs.writeFileSync(path.join(data, 'search.db'), junk)
    const found = other(`const { search } = await import('./server/search.ts')
      console.error = () => {}
      console.log(JSON.stringify(search('torch').list.map(f => f.chat.title)))`)
    assert.equal(found.trim(), '["Crème brûlée"]')
  }
  assert.deepEqual(d.listChats(), before)
})
test('thousands of chats are searched while the user types', async () => {
  const words = Array.from({ length: 3000 }, (_, i) => `w${(i * 7919).toString(36)}`)
  d.db.exec('BEGIN')
  for (let i = 0; i < 3000; i++)
    chat(`Chat ${i}`, words.slice(i % 2900, (i % 2900) + 60).join(' '), `${words[i]} and the end`)
  d.db.exec('COMMIT')
  assert.equal(search('torch').reading, true, 'it says that there can be more')
  await readAll()
  const t0 = performance.now()
  const r = search(`${words[1234]} the`)
  assert.equal(r.reading, false)
  assert.ok(r.list.some(f => f.chat.title === 'Chat 1234'))
  assert.equal(search('and the end').list.length, 40, 'a common word gives the newest, not all')
  assert.ok(performance.now() - t0 < 2000, `${performance.now() - t0} ms`)
})
