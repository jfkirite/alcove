// Taking back what agents did to files: what comes back, what asks first, and what must never be reached.
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'alcove-undo-'))),
  away = path.join(tmp, 'user')
Object.assign(process.env, {
  ALCOVE_HOME: path.join(tmp, 'app'),
  ALCOVE_DATA: path.join(tmp, 'app/data'),
  ALCOVE_WORKSPACE: path.join(tmp, 'app/workspace'),
})
const { sockets } = await import('../server/tools.ts')
const { startProxies } = await import('../server/net.ts')
const { DATA, saveSettings, WORKSPACE: ws } = await import('../server/config.ts')
const { createChat, getMessages } = await import('../server/db.ts')
const { runs, send } = await import('../server/agent.ts')
const { addAgent, harnesses } = await import('../server/harness.ts')
const { before: begun, mend, undo, undoable, undoIn } = await import('../server/undo.ts')
const store = await import('../server/undo-store.ts')
const { LIMITS } = store
type Part = Parameters<typeof send>[1][number]
type Tool = Extract<Part, { type: 'tool' }>
type Undoable = ReturnType<typeof undoIn>['steps'][string]
type Steps = [name: string, args: object][][]

const wait = (ms: number) => new Promise(r => setTimeout(r, ms))
const at = (...p: string[]) => path.join(ws, ...p)
const put = (name: string, text: string | Buffer, mode = 0o644) => {
  fs.mkdirSync(path.dirname(at(name)), { recursive: true })
  fs.writeFileSync(at(name), text)
  fs.chmodSync(at(name), mode)
}
const get = (name: string) => fs.readFileSync(at(name), 'utf8')
const there = (name: string) => !!fs.lstatSync(at(name), { throwIfNoEntry: false })
/** Everything below a folder in words, to compare it as a whole. */
const picture = (dir = ws): string[] =>
  (fs.readdirSync(dir, { recursive: true }) as string[]).sort().map(name => {
    const f = path.join(dir, name),
      s = fs.lstatSync(f)
    const what = s.isSymbolicLink() ? `-> ${fs.readlinkSync(f)}` : s.isFile() ? fs.readFileSync(f, 'utf8') : '/'
    return `${name} ${(s.mode & 0o777).toString(8)} ${s.isFile() ? Math.floor(s.mtimeMs) : ''} ${what}`
  })

let script: Steps = []
/** What happens while the model thinks. */
let meanwhile = async () => {}
const heard: { messages: { role: string; content: string }[] }[] = []
const model = http.createServer(async (req, res) => {
  let b = ''
  for await (const c of req) b += c
  heard.push(JSON.parse(b))
  await meanwhile()
  const steps = script.shift()
  const delta = steps
    ? {
        tool_calls: steps.map(([name, args], index) => ({
          index,
          id: `c${heard.length}${index}`,
          function: { name, arguments: JSON.stringify(args) },
        })),
      }
    : { content: 'Done.' }
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  res.end(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`)
})
let proxies: Awaited<ReturnType<typeof startProxies>>
before(async () => {
  for (const d of [away, path.join(DATA, 'run')]) fs.mkdirSync(d)
  proxies = await startProxies(path.join(tmp, 'proxies'))
  sockets.proxy = proxies.socket
  await new Promise<void>(ok => model.listen(0, '127.0.0.1', ok))
  const externalUrl = `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`
  saveSettings({ externalUrl, approval: 'never' })
})
beforeEach(() => {
  spawnSync('chmod', ['-R', 'u+rwx', ws])
  for (const f of fs.readdirSync(ws)) fs.rmSync(at(f), { recursive: true, force: true })
  heard.length = 0
  saveSettings({ fullAccess: false })
})
after(() => {
  proxies.close()
  model.close()
  model.closeAllConnections()
  fs.rmSync(tmp, { recursive: true, force: true })
})

/** One reply of an agent, and what of it can be undone. */
const reply = async (
  steps: Steps,
  chatId = createChat('code', 't').id,
  harness = 'alcove',
  mode: 'code' | 'agent' = 'code',
) => {
  script = steps
  const chat = { id: chatId, title: 't', mode, created: 0, updated: 0, projectId: '' }
  const run = send(chat, [{ type: 'text', text: 'go on PERMIT' }], {
    ...{ mode, model: '', harness },
    switches: { web: false },
  })
  while (!run.ended) await wait(5)
  assert.deepEqual(
    run.parts.filter(p => p.type === 'error'),
    [],
  )
  const tools = run.parts.filter((p): p is Tool => p.type === 'tool')
  const list = undoIn(chatId)
  return { run, chatId, tools, ids: tools.map(t => t.id), list, whole: list.replies[run.messageId] }
}
const command = (command: string): Steps[number] => [['run_command', { command, reason: 'x' }]]
const named = (u?: { files: { path: string; what: string }[] }) => u?.files.map(f => `${f.what} ${f.path}`)

test('a new file goes away again with the folders made for it, and comes back', async () => {
  put('keep.txt', 'mine')
  const before = picture()
  const r = await reply([[['write_file', { path: 'a/b/new.txt', content: 'hello' }]]])
  assert.deepEqual(named(r.list.steps[r.ids[0]]), ['new a/', 'new a/b/', 'new a/b/new.txt'])
  const made = picture()
  assert.deepEqual(await undo({ step: r.ids[0] }), { done: 3, left: [] })
  assert.deepEqual(picture(), before)
  const { redo, state } = undoIn(r.chatId).steps[r.ids[0]]
  assert.equal(state, 'undone')
  await undo({ redo })
  assert.deepEqual(picture(), made)
  assert.equal(undoIn(r.chatId).steps[r.ids[0]].state, 'ready')
  await undo({ step: r.ids[0] })
  assert.deepEqual(picture(), before, 'and it can be undone again')
})
test('a changed file gets its content, rights and time back', async () => {
  put('run.sh', '#!/bin/sh\necho one\n', 0o750)
  fs.utimesSync(at('run.sh'), new Date(2020, 1, 2), new Date(2020, 1, 2))
  const before = picture()
  const r = await reply([
    [['edit_file', { path: 'run.sh', find: 'one', replace: 'two' }]],
    [['write_file', { path: '/workspace/run.sh', content: 'gone' }]],
  ])
  assert.equal(get('run.sh'), 'gone')
  await undo({ step: r.ids[1] })
  assert.match(get('run.sh'), /echo two/)
  assert.equal(undoIn(r.chatId).replies[r.run.messageId].state, 'ready', 'the other step still can be undone')
  await undo({ reply: r.run.messageId })
  assert.deepEqual(picture(), before)
})
test('everything a command did in the folder comes back', async () => {
  put('docs/one.txt', 'one')
  put('docs/two.txt', 'two')
  put('docs/deep/three.txt', 'three', 0o600)
  put('tool.sh', 'x', 0o755)
  put('empty', '')
  fs.symlinkSync('docs/one.txt', at('link'))
  fs.mkdirSync(at('bare'))
  const before = picture()
  const r = await reply([
    command(
      `rm -r docs/deep bare; echo changed > docs/one.txt; mv docs/two.txt moved.txt; chmod 644 tool.sh; ln -sfn elsewhere link
       mkdir docs/new; echo x > docs/new/x; rm empty; mkdir empty; echo y > empty/y; chmod 000 docs/new/x; chmod 500 docs`,
    ),
  ])
  const changed = named(r.whole)!
  for (const line of [
    'deleted docs/deep/three.txt',
    'changed docs/one.txt',
    'new moved.txt',
    'changed tool.sh',
    'new docs/new/',
  ])
    assert.ok(changed.includes(line), `${line} in ${changed}`)
  const afterwards = picture.bind(null, ws)
  assert.deepEqual(await undo({ reply: r.run.messageId }).then(o => o.asks?.map(a => a.path)), ['docs/new/x'])
  await undo({ reply: r.run.messageId }, 'all')
  assert.deepEqual(afterwards(), before)
  assert.equal(r.tools[0].progress, undefined)
})
test('a command that changed nothing leaves nothing to undo', async () => {
  put('a.txt', 'a')
  const r = await reply([command('cat a.txt; touch a.txt; echo x > b; rm b')])
  assert.deepEqual(r.list, { steps: {}, replies: {} })
})
test('a file that changed since is asked about, and nothing is lost either way', async () => {
  put('a.txt', 'first')
  put('b.txt', 'first')
  const r = await reply([command('echo ai > a.txt; echo ai > b.txt')])
  put('a.txt', 'my own work')
  const o = await undo({ reply: r.run.messageId })
  assert.deepEqual(o.asks, [
    { path: 'a.txt', why: 'changed later, by you, by another chat or by a later step', final: false },
  ])
  assert.deepEqual([get('a.txt'), get('b.txt')], ['my own work', 'ai\n'], 'nothing happens before the answer')
  assert.equal((await undo({ reply: r.run.messageId }, 'skip')).done, 1)
  assert.deepEqual([get('a.txt'), get('b.txt')], ['my own work', 'first'])
  await undo({ redo: undoIn(r.chatId).replies[r.run.messageId].redo })
  assert.deepEqual([get('a.txt'), get('b.txt')], ['my own work', 'ai\n'])
  await undo({ reply: r.run.messageId }, 'all')
  assert.equal(get('a.txt'), 'first')
  await undo({ redo: undoIn(r.chatId).replies[r.run.messageId].redo })
  assert.equal(get('a.txt'), 'my own work', 'also what was overwritten on purpose')
})
test('changes of another chat, and those between two steps, are asked about too', async () => {
  put('a.txt', '1')
  const one = await reply([[['write_file', { path: 'a.txt', content: '2' }]]])
  await reply([[['write_file', { path: 'a.txt', content: '3' }]]])
  assert.equal((await undo({ step: one.ids[0] })).asks?.length, 1)
  const two = await reply([[['write_file', { path: 'a.txt', content: '4' }]]], one.chatId)
  await undo({ step: two.ids[0] })
  assert.equal(get('a.txt'), '3')
  // The user saves something between two steps of one reply.
  script = []
  const r = await reply([
    [['write_file', { path: 'b.txt', content: '1' }]],
    command('echo 2 > b.txt'),
    [['write_file', { path: 'c.txt', content: 'c' }]],
  ])
  await undo({ step: r.ids[1] })
  put('b.txt', 'mine')
  assert.deepEqual(
    (await undo({ reply: r.run.messageId })).asks?.map(a => a.path),
    ['b.txt'],
  )
})
test('steps undone one by one, in any order, end where a whole undo ends', async () => {
  put('a.txt', '0')
  const steps: Steps = [1, 2, 3].map(n => [['write_file', { path: 'a.txt', content: String(n) }]])
  const r = await reply(steps)
  assert.equal((await undo({ step: r.ids[1] })).asks?.length, 1, 'a later step built on it')
  await undo({ step: r.ids[2] })
  await undo({ step: r.ids[1] })
  assert.equal(get('a.txt'), '1')
  await undo({ reply: r.run.messageId })
  assert.equal(get('a.txt'), '0')
  await assert.rejects(undo({ reply: r.run.messageId }), /undone already/)
})
test('after one step and then the whole reply, Redo brings back what the user wrote, wherever it starts', async () => {
  for (const start of ['reply', 'step']) {
    const r = await reply([
      [['write_file', { path: 'one.txt', content: 'ai' }]],
      [['write_file', { path: 'letter.txt', content: 'ai' }]],
    ])
    put('letter.txt', 'my own long letter')
    await undo({ step: r.ids[0] })
    await undo({ reply: r.run.messageId }, 'all')
    assert.ok(!there('letter.txt'))
    // Only what has a button counts.
    const now = () => undoIn(r.chatId)
    if (start === 'reply') await undo({ redo: now().replies[r.run.messageId].redo })
    else for (const id of r.ids) await undo({ redo: now().steps[id].redo })
    assert.equal(get('letter.txt'), 'my own long letter', start)
    assert.equal(there('one.txt'), start === 'step')
    await undo({ reply: r.run.messageId }, 'all')
  }
})
test('Stop while the copies are made: the step does not begin', async () => {
  put('a.txt', 'mine')
  const run = { chatId: 'stop', messageId: 'stop', ctl: new AbortController(), status() {} }
  for (const file of ['a.txt', undefined]) {
    let began = false
    const step = undoable({ ...run, ctl: new AbortController() }, { folder: ws } as never, { id: 'x', file }, work)
    async function work() {
      began = true
    }
    await step
    assert.ok(began)
    began = false
    const ctl = new AbortController()
    const stopped = undoable({ ...run, ctl }, { folder: ws } as never, { id: 'y', file }, work)
    ctl.abort()
    await assert.rejects(stopped, { name: 'AbortError' })
    assert.ok(!began, file)
    assert.deepEqual(undoIn('stop'), { steps: {}, replies: {} }, 'and it is not open any more')
  }
})
const undoneNote = (file: string) =>
  `[The user took these changes back on purpose, so this is as it was before: ${file}. Do not make them again unless the user asks for it now.]`
test('the model hears what was undone, in front of a result, whose end can be cut off', async () => {
  const r = await reply([
    [['write_file', { path: 'a.txt', content: 'x' }]],
    [['write_file', { path: 'b.txt', content: 'x' }]],
  ])
  await undo({ step: r.ids[0] })
  await reply([], r.chatId)
  const { messages } = heard.at(-1)!,
    results = messages.filter(m => m.role === 'tool').map(m => m.content)
  assert.ok(results[0].startsWith(`${undoneNote('a.txt')}\nSaved `), results[0])
  assert.match(results[1], /^Saved /)
  // In words too, because other agents get nothing else. The other step is not in them.
  const words = messages.filter(m => m.role === 'assistant').at(-1)!.content
  assert.equal(words, `Done.\n\n${undoneNote('a.txt')}`)
  assert.ok(!JSON.stringify(getMessages(r.chatId)).includes('on purpose'), 'the chat itself stays as it was')
})
test('the model hears that the work of a helper was undone', async () => {
  const steps: Steps = [
    [['delegate', { title: 'Write', task: 'Write it' }]],
    [['write_file', { path: 'helper.txt', content: 'x' }]],
  ]
  const r = await reply(steps, undefined, undefined, 'agent')
  assert.ok(there('helper.txt'))
  await undo({ reply: r.run.messageId })
  await reply([], r.chatId)
  assert.ok(JSON.stringify(heard.at(-1)).includes(`${undoneNote('helper.txt')}`))
})
test('what is undone while the reply goes on is told in its next round', async () => {
  const chatId = createChat('code', 't').id
  meanwhile = async () => {
    if (heard.length === 2) await undo({ step: Object.keys(undoIn(chatId).steps)[0] })
  }
  try {
    await reply([[['write_file', { path: 'live.txt', content: 'x' }]], [['list_files', {}]]], chatId)
  } finally {
    meanwhile = async () => {}
  }
  const last = heard[2].messages
  assert.ok(last.find(m => m.role === 'tool')!.content.startsWith(`${undoneNote('live.txt')}`))
  assert.equal(last.at(-1)!.role, 'tool', 'and nothing is put into the mouth of the model')
})

test('attack: nothing outside the recorded places changes, whatever a folder or file was swapped for', async () => {
  const secret = path.join(away, 'x.txt')
  fs.writeFileSync(secret, 'untouched')
  put('d/x.txt', 'one')
  put('hard.txt', 'one')
  put('soft.txt', 'one')
  const r = await reply([command('echo two > d/x.txt; echo two > hard.txt; echo two > soft.txt')])
  fs.rmSync(at('d'), { recursive: true })
  fs.symlinkSync(away, at('d'))
  for (const f of ['hard.txt', 'soft.txt']) fs.rmSync(at(f))
  fs.linkSync(secret, at('hard.txt'))
  fs.symlinkSync(secret, at('soft.txt'))
  const o = await undo({ reply: r.run.messageId }, 'all')
  assert.deepEqual(
    o.left.map(l => l.path),
    ['d/x.txt'],
  )
  assert.equal(fs.readFileSync(secret, 'utf8'), 'untouched')
  assert.deepEqual(fs.readdirSync(away), ['x.txt'])
  assert.deepEqual([get('hard.txt'), get('soft.txt')], ['one', 'one'])
  assert.ok(!fs.lstatSync(at('soft.txt')).isSymbolicLink())
  // Only the rights differ, and the file has a second name somewhere else.
  put('rights.txt', 'same', 0o600)
  const s = await reply([command('chmod 644 rights.txt')])
  fs.linkSync(at('rights.txt'), path.join(away, 'second'))
  await undo({ reply: s.run.messageId }, 'all')
  assert.equal(fs.statSync(at('rights.txt')).mode & 0o777, 0o600)
  assert.equal(fs.statSync(path.join(away, 'second')).mode & 0o777, 0o644)
})
test('attack: a folder that is swapped again and again while it is looked at leads nowhere else', async () => {
  fs.writeFileSync(path.join(away, 'private.txt'), 'private')
  put('d/x.txt', 'one')
  const swap = `while :; do mv d e; ln -s ${away} d; rm d; mv e d; done`
  const other = spawnSync('timeout', ['0.05', 'sh', '-c', swap], { cwd: ws })
  assert.equal(other.status, 124)
  const { spawn } = await import('node:child_process')
  if (!there('d') || fs.lstatSync(at('d')).isSymbolicLink()) {
    fs.rmSync(at('d'), { force: true })
    fs.renameSync(at('e'), at('d'))
  }
  const swapping = spawn('sh', ['-c', swap], { cwd: ws, stdio: 'ignore' })
  try {
    for (let i = 0; i < 25; i++) {
      const r = await reply([command(`echo ${i} > other.txt`)])
      assert.ok(!JSON.stringify(r.list).includes('private.txt'), 'nothing behind the link was looked at')
      await undo({ reply: r.run.messageId }, 'all').catch(() => {})
    }
  } finally {
    swapping.kill('SIGKILL')
  }
  assert.equal(fs.readFileSync(path.join(away, 'private.txt'), 'utf8'), 'private')
  const kept = fs.readdirSync(path.join(DATA, 'undo/copies')).map(f => path.join(DATA, 'undo/copies', f))
  assert.ok(!kept.some(f => fs.readFileSync(f, 'utf8') === 'private'))
})
test('repositories, folders that programs make and large files are left alone, and it says so', async () => {
  execFileSync('git', ['init', '-q', ws])
  execFileSync('git', ['init', '-q', '--bare', at('store')])
  put('node_modules/x/index.js', 'x')
  put('target/CACHEDIR.TAG', 'Signature: 8a477f597d28d172789f06886806bc55\n')
  put('target/out', 'x')
  put('big.bin', Buffer.alloc(3000))
  put('src.txt', 'mine')
  const old = LIMITS.copied
  LIMITS.copied = 2000
  try {
    const git = () => execFileSync('find', ['.git', 'store', '-type', 'f', '-newer', 'src.txt'], { cwd: ws }).toString()
    fs.utimesSync(at('src.txt'), new Date(), new Date())
    const before = git()
    const r = await reply([command('echo hi > src.txt; rm big.bin; rm -r node_modules; echo y > target/y')])
    const stuck = Object.fromEntries(r.whole.files.filter(f => f.stuck).map(f => [f.path, f.stuck]))
    assert.deepEqual(Object.keys(stuck), ['big.bin', 'node_modules', 'target'])
    assert.match(stuck['big.bin']!, /too large/)
    assert.match(stuck.node_modules!, /a program made it/)
    const o = await undo({ reply: r.run.messageId })
    assert.equal(o.done, 1)
    assert.equal(o.left.length, 3)
    assert.equal(get('src.txt'), 'mine')
    assert.equal(git(), before, 'no repository was written to')
  } finally {
    LIMITS.copied = old
  }
})
test('attack: a mark for left out folders does not hide files that were there before', async () => {
  put('docs/letter.txt', 'dear')
  await reply([command('true')])
  const tag = 'Signature: 8a477f597d28d172789f06886806bc55'
  await reply([command(`echo '${tag}' > docs/CACHEDIR.TAG`)])
  const r = await reply([command('rm docs/letter.txt')])
  assert.deepEqual(named(r.whole), ['deleted docs/letter.txt'])
  const moved = await reply([command('mv docs node_modules; rm -r node_modules')])
  await undo({ reply: moved.run.messageId })
  await undo({ reply: r.run.messageId })
  assert.equal(get('docs/letter.txt'), 'dear')
})
test('a folder with too many files is covered in part, and what was not looked at is not called deleted', async () => {
  for (let i = 10; i < 40; i++) put(`f${i}.txt`, String(i))
  const old = LIMITS.entries
  LIMITS.entries = 20
  try {
    const r = await reply([command('for i in $(seq 1 9); do echo $i > a$i; done; echo x > f10.txt; rm f11.txt')])
    assert.match(r.whole.notes.join(), /holds more than/)
    assert.ok(!r.whole.files.some(f => f.what === 'deleted' && f.path !== 'f11.txt'), JSON.stringify(r.whole.files))
    await undo({ reply: r.run.messageId })
    assert.deepEqual([get('f10.txt'), get('f11.txt'), there('a1')], ['10', '11', false])
  } finally {
    LIMITS.entries = old
  }
})
test('with Full access a file anywhere can be undone, but never one of Alcove itself', async () => {
  saveSettings({ fullAccess: true })
  const f = path.join(away, 'far/letter.txt')
  fs.mkdirSync(path.dirname(f))
  fs.writeFileSync(f, 'dear')
  const r = await reply([
    [
      ['write_file', { path: f, content: 'changed' }],
      ['run_command', { command: `echo by command > ${away}/by-command; echo in > in.txt`, reason: 'x' }],
    ],
    [['write_file', { path: path.join(DATA, 'settings.json'), content: '{}' }]],
  ])
  assert.deepEqual(named(r.whole)!.sort(), [`changed ${f}`, 'new in.txt'].sort())
  assert.match(r.whole.notes.join(), /could also reach other places/)
  assert.match(r.tools[2].result!, /belongs to Alcove itself/)
  await undo({ reply: r.run.messageId })
  assert.equal(fs.readFileSync(f, 'utf8'), 'dear')
  assert.ok(fs.existsSync(path.join(away, 'by-command')), 'which is what the note says')
  // The folder of the file is a link to a folder of Alcove by now.
  fs.rmSync(path.dirname(f), { recursive: true })
  fs.symlinkSync(DATA, path.dirname(f))
  const o = await undo({ redo: undoIn(r.chatId).replies[r.run.messageId].redo }, 'all')
  assert.deepEqual(
    o.left.map(l => l.path),
    [f],
  )
  assert.ok(!fs.existsSync(path.join(DATA, 'letter.txt')))
  fs.rmSync(path.dirname(f))
})
test('two chats in one folder at the same time are told about each other', async () => {
  const [a, b] = await Promise.all([
    (async () => {
      script = [command('echo a > a.txt; sleep 0.6'), command('sleep 0.1; echo b > b.txt; sleep 0.2')]
      return reply(script)
    })(),
    (async () => {
      await wait(30)
      const chatId = createChat('code', 't').id
      const run = send(
        { id: chatId, title: 't', mode: 'code', created: 0, updated: 0, projectId: '' },
        [{ type: 'text', text: 'x' }],
        {
          ...{ mode: 'code', model: '', harness: 'alcove' },
          switches: { web: false },
        },
      )
      while (!run.ended) await wait(5)
      return undoIn(chatId).replies[run.messageId]
    })(),
  ])
  const notes = [...a.whole.notes, ...(b?.notes ?? [])].join()
  assert.match(notes, /Another chat worked in this folder at the same time/)
})
test('a second press at the same moment does nothing more', async () => {
  put('a.txt', 'a')
  const r = await reply([command('echo b > a.txt')])
  const both = await Promise.allSettled([1, 2].map(() => undo({ reply: r.run.messageId })))
  assert.deepEqual(both.map(b => b.status).sort(), ['fulfilled', 'rejected'])
  assert.equal(get('a.txt'), 'a')
  assert.ok(undoIn(r.chatId).replies[r.run.messageId].redo)
})
test('undo waits while an agent works in the folder, and works after it', async () => {
  const r = await reply([command('echo a > a.txt')])
  script = [command('sleep 0.5')]
  const run = send(
    { id: createChat('code', 't').id, title: 't', mode: 'code', created: 0, updated: 0, projectId: '' },
    [{ type: 'text', text: 'x' }],
    { mode: 'code', model: '', harness: 'alcove', switches: { web: false } },
  )
  await wait(250)
  await assert.rejects(undo({ reply: r.run.messageId }), /working in this folder now/)
  assert.throws(() => store.forgetCopies(), /working now/)
  while (!run.ended) await wait(10)
  assert.equal((await undo({ reply: r.run.messageId })).done, 1)
})
test('what a stopped command did can be undone', async () => {
  put('a.txt', 'a')
  void (async () => {
    while (get('a.txt') === 'a') await wait(10)
    for (const r of runs.values()) r.ctl.abort()
  })()
  const r = await reply([command('echo b > a.txt; sleep 30')])
  assert.equal(r.tools[0].state, 'failed')
  await undo({ reply: r.run.messageId })
  assert.equal(get('a.txt'), 'a')
})
test('another agent is covered as a whole reply', async () => {
  put('a.txt', 'a')
  addAgent({ name: 'Mine', command: `${process.execPath} ${path.join(import.meta.dirname, 'fake-acp.mjs')}` })
  const r = await reply([], undefined, harnesses().at(-1)!.id)
  assert.deepEqual(named(r.whole), ['new made_by_agent.txt'])
  assert.match(r.whole.notes.join(), /This agent works with its own program/)
  await undo({ reply: r.run.messageId })
  assert.ok(!there('made_by_agent.txt'))
  assert.equal(get('a.txt'), 'a')
})

test('Alcove closed in the middle of a command: what it did can still be undone', async () => {
  put('a.txt', 'a')
  const step = (id: string) => ({ id, chat: 'crash', message: `m-${id}`, base: ws })
  await begun({ ...step('cut'), folder: ws })
  put('a.txt', 'b')
  put('new.txt', 'n')
  const told: unknown[] = []
  await mend((s, changes) => told.push([s.id, changes.length]))
  assert.deepEqual(told, [['cut', 2]])
  const u = undoIn('crash').steps.cut
  assert.deepEqual(named(u), ['changed a.txt', 'new new.txt'])
  assert.match(u.notes.join(), /Alcove closed before this was finished/)
  await undo({ step: 'cut' })
  assert.deepEqual([get('a.txt'), there('new.txt')], ['a', false])
})
test('where the drive can share data, a copy takes no room', t => {
  // In the home folder like a real project, because the folder for temporary files is often in memory.
  const home = fs.mkdtempSync(path.join(os.homedir(), 'alcove-test-'))
  try {
    fs.writeFileSync(path.join(home, 'a'), 'x'.repeat(10_000))
    try {
      fs.copyFileSync(path.join(home, 'a'), path.join(home, 'b'), fs.constants.COPYFILE_FICLONE_FORCE)
    } catch {
      return t.skip('this drive can not')
    }
    const code = `const fs = await import('node:fs'), u = { ...(await import('./server/undo.ts')), ...(await import('./server/undo-store.ts')) }, ws = process.env.ALCOVE_WORKSPACE
      fs.writeFileSync(ws + '/big', 'y'.repeat(5e6))
      u.LIMITS.copied = 1000
      await u.before({ id: 's', chat: 'c', message: 'm', base: ws, folder: ws })
      const free = u.keptCopies().bytes
      fs.writeFileSync(ws + '/big', 'ruined')
      await u.after('s')
      const after = u.keptCopies().bytes
      await u.undo({ step: 's' })
      console.log(JSON.stringify([free, after, fs.readFileSync(ws + '/big', 'utf8') === 'y'.repeat(5e6)]))`
    const out = execFileSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', code], {
      cwd: path.resolve(import.meta.dirname, '..'),
      env: { ...process.env, ALCOVE_DATA: path.join(home, 'data'), ALCOVE_WORKSPACE: path.join(home, 'ws') },
    })
    assert.deepEqual(JSON.parse(out.toString()), [0, 5e6, true])
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})
test('a damaged store does not keep the app from starting', () => {
  const data = path.join(tmp, 'broken')
  fs.mkdirSync(path.join(data, 'undo'), { recursive: true })
  fs.writeFileSync(path.join(data, 'undo/undo.db'), 'not a database at all, '.repeat(500))
  const code = `const u = await import('./server/undo.ts'); console.log(JSON.stringify(u.undoIn('x')))`
  const out = execFileSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', code], {
    cwd: path.resolve(import.meta.dirname, '..'),
    env: { ...process.env, ALCOVE_DATA: data },
  }).toString()
  assert.equal(out.trim(), '{"steps":{},"replies":{}}')
})
test('accident: a store that another program holds is waited for, and its copies are never deleted', async () => {
  const data = path.join(tmp, 'held'),
    copy = path.join(data, 'undo/copies/mine')
  const start = () =>
    new Promise<string>(ok => {
      const code = `await import('./server/undo-store.ts'); console.log('started')`
      const cwd = path.resolve(import.meta.dirname, '..'),
        env = { ...process.env, ALCOVE_DATA: data }
      execFile(process.execPath, ['--no-warnings', '--input-type=module', '-e', code], { cwd, env }, (_e, out, err) =>
        ok(out + err),
      )
    })
  await start()
  fs.writeFileSync(copy, 'mine')
  const { DatabaseSync } = await import('node:sqlite')
  const other = new DatabaseSync(path.join(data, 'undo/undo.db'))
  other.exec('PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE; UPDATE copies SET size=1')
  const first = start()
  await wait(1000)
  other.close()
  assert.equal(await first, 'started\n')
  const still = new DatabaseSync(path.join(data, 'undo/undo.db'))
  still.exec('PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE; UPDATE copies SET size=1')
  assert.match(await start(), /database is locked/)
  still.close()
  assert.equal(fs.readFileSync(copy, 'utf8'), 'mine')
})
test('a copy or a folder that is gone is told, and the rest still comes back', async () => {
  put('a.txt', 'a')
  put('b.txt', 'bb')
  const r = await reply([command('rm a.txt b.txt')])
  const copies = path.join(DATA, 'undo/copies')
  for (const f of fs.readdirSync(copies))
    if (fs.readFileSync(path.join(copies, f), 'utf8') === 'a') fs.rmSync(path.join(copies, f))
  const o = await undo({ reply: r.run.messageId })
  assert.deepEqual(o, { done: 1, left: [{ path: 'a.txt', why: 'its copy is gone' }] })
  assert.equal(get('b.txt'), 'bb')
  const s = await reply([command('echo x > c.txt')])
  put('c.txt', 'user')
  fs.renameSync(ws, `${ws}-moved`)
  try {
    await assert.rejects(undo({ reply: s.run.messageId }, 'all'), /is not there now/)
    assert.ok(!fs.existsSync(ws), 'the folder is not made again')
  } finally {
    fs.renameSync(`${ws}-moved`, ws)
  }
})
test('no room for copies: the step still runs, and says what can not be undone', async () => {
  put('a.txt', 'a'.repeat(5000))
  const old = LIMITS.room
  LIMITS.room = 0
  try {
    const r = await reply([command('rm a.txt; echo ok')])
    assert.match(r.tools[0].result!, /ok/)
    assert.match(r.whole.files[0].stuck!, /no copy was kept/)
    assert.equal((await undo({ reply: r.run.messageId })).done, 0)
    assert.equal(undoIn(r.chatId).replies[r.run.messageId].state, 'ready')
  } finally {
    LIMITS.room = old
  }
})
test('millions of tiny files push out the oldest steps', async () => {
  put('a.txt', 'a')
  const first = await reply([command('echo b > a.txt')])
  const old = LIMITS.changes
  LIMITS.changes = 5
  try {
    const r = await reply([command('touch x1 x2 x3 x4 x5')])
    store.tidy()
    assert.deepEqual([undoIn(first.chatId).replies, r.whole.total], [{}, 5])
    assert.equal(undoIn(r.chatId).replies[r.run.messageId]?.state, 'ready')
  } finally {
    LIMITS.changes = old
  }
})
test('when the room for copies is used up, the oldest steps make way for new ones', async () => {
  store.forgetCopies()
  const old = LIMITS.room,
    text = (n: number) => String(n).repeat(1000)
  LIMITS.room = 4500
  try {
    put('a.txt', text(0))
    const all = []
    for (const n of [1, 2, 3, 4, 5, 6]) all.push(await reply([command(`printf '${n}%.0s' $(seq 1000) > a.txt`)]))
    assert.ok(store.keptCopies().bytes <= 4500, String(store.keptCopies().bytes))
    assert.deepEqual(undoIn(all[0].chatId).replies, {}, 'the first one is forgotten')
    const last = all.at(-1)!
    await undo({ reply: last.run.messageId })
    assert.equal(get('a.txt'), text(5))
    assert.equal(fs.readdirSync(path.join(DATA, 'undo/copies')).length * 1000, store.keptCopies().bytes)
  } finally {
    LIMITS.room = old
  }
})
test('old steps and their copies are forgotten, and all of them when the user wants that', async () => {
  put('a.txt', 'very old')
  const r = await reply([command('echo b > a.txt')])
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(path.join(DATA, 'undo/undo.db'))
  db.exec(`UPDATE steps SET at=at - ${(LIMITS.days + 1) * 86_400_000}`)
  db.close()
  store.tidy()
  assert.deepEqual(undoIn(r.chatId).replies, {})
  await assert.rejects(undo({ step: r.ids[0] }), /can not be undone any more/)
  const texts = () =>
    fs.readdirSync(path.join(DATA, 'undo/copies')).map(f => fs.readFileSync(path.join(DATA, 'undo/copies', f), 'utf8'))
  assert.ok(!texts().includes('very old'))
  const s = await reply([command('echo c > a.txt')])
  store.forgetCopies()
  assert.deepEqual([texts(), undoIn(s.chatId).steps], [[], {}])
  const t = await reply([command('echo d > a.txt')])
  await undo({ reply: t.run.messageId })
  assert.equal(get('a.txt'), 'c\n', 'and it goes on working')
})

/** A step that does something in a folder, without a model. */
const step = async (folder: string, work: () => unknown, message: string = randomUUID(), chatId = 'direct') => {
  const id = randomUUID(),
    run = { chatId, messageId: message, ctl: new AbortController(), status() {} }
  await undoable(run, { folder } as Parameters<typeof undoable>[1], { id }, async () => work())
  const u = undoIn(chatId).steps[id]
  return { id, u, redo: () => undo({ redo: undoIn(chatId).steps[id].redo }) }
}
const told = (u: Undoable) => u.files.map(f => `${f.what} ${f.path}${f.stuck ? ` (${f.stuck})` : ''}`)
const names = (dir: string) => (fs.readdirSync(at(dir), { recursive: true }) as string[]).sort()
const sh = (folder: string, script: string) => () => execFileSync('sh', ['-c', script], { cwd: at(folder) })
const limits = async (some: Partial<typeof LIMITS>, work: () => Promise<unknown>) => {
  const old = { ...LIMITS }
  Object.assign(LIMITS, some)
  await work().finally(() => Object.assign(LIMITS, old))
}

test('more files than are looked at: those that come into sight are not new, so Undo leaves them', () =>
  limits({ entries: 20 }, async () => {
    for (let i = 10; i < 30; i++) put(`many/backup-${i}`, String(i))
    for (let i = 10; i < 30; i++) put(`many/scan-${i}`, `mine ${i}`)
    await wait(150)
    const before = picture()
    const s = await step(
      at('many'),
      sh('many', 'rm backup-*; echo ai > a-new; echo ai >> scan-15; mkdir z; echo ai > z/new'),
    )
    assert.deepEqual(told(s.u).slice(0, 1), ['new a-new'])
    assert.deepEqual(told(s.u).slice(-1), ['changed scan-15 (not covered, because this folder holds too many files)'])
    assert.equal(s.u.total, 22, 'what nobody touched is not in the list')
    assert.deepEqual(
      (await undo({ step: s.id })).left.map(l => l.path),
      ['scan-15'],
    )
    fs.writeFileSync(at('many/scan-15'), 'mine 15')
    // Beyond the limit nobody knows whether it was there before, so it stays, and the notes say so.
    assert.equal(get('many/z/new'), 'ai\n')
    fs.rmSync(at('many/z'), { recursive: true })
    const plainly = (p: string[]) => p.map(l => l.replace(/ \d+ (?=mine 15)/, ' '))
    assert.deepEqual(plainly(picture()), plainly(before))
    await s.redo()
    assert.deepEqual(names('many').filter(n => n.startsWith('scan')).length, 20)
  }))
test('a folder that a command opens keeps what was in it, and is closed again', async () => {
  for (const mode of [0, 0o600]) {
    fs.rmSync(at('d'), { recursive: true, force: true })
    put('d/private/diary.txt', 'mine')
    put('d/private/list.txt', 'mine')
    await wait(150)
    fs.chmodSync(at('d/private'), mode)
    const s = await step(at('d'), sh('d', 'chmod 700 private; echo ai > new.txt; echo ai >> private/list.txt'))
    assert.deepEqual(
      told(s.u),
      ['new new.txt', 'changed private/', 'changed private/list.txt (not covered, because it could not be read)'].sort(
        (a, b) => a.split(' ')[1].localeCompare(b.split(' ')[1]),
      ),
    )
    assert.deepEqual(
      (await undo({ step: s.id })).left.map(l => l.path),
      ['private/list.txt'],
    )
    assert.equal(fs.statSync(at('d/private')).mode & 0o777, mode)
    fs.chmodSync(at('d/private'), 0o700)
    assert.deepEqual(names('d'), ['private', 'private/diary.txt', 'private/list.txt'])
  }
})
test('what the user wrote in a folder before closing it is not taken back', async () => {
  put('d/private/diary.txt', 'page 1')
  await step(at('d'), () => put('d/x', 'x'))
  put('d/private/diary.txt', 'page 1 and 2')
  await wait(150)
  fs.chmodSync(at('d/private'), 0)
  const s = await step(at('d'), sh('d', 'chmod 700 private'))
  assert.deepEqual(told(s.u), ['changed private/'])
  await undo({ step: s.id })
  fs.chmodSync(at('d/private'), 0o700)
  assert.equal(get('d/private/diary.txt'), 'page 1 and 2')
  // A command that closes it did not delete what is in it.
  const t = await step(at('d'), sh('d', 'chmod 0 private'))
  assert.deepEqual(told(t.u), ['changed private/'])
  await undo({ step: t.id })
  assert.equal(get('d/private/diary.txt'), 'page 1 and 2')
})
test('a left out folder that loses its mark or its name keeps what is in it', async () => {
  put('d/venv/pyvenv.cfg', 'x')
  put('d/venv/my-script.py', 'mine')
  put('d/build/CACHEDIR.TAG', 'Signature: 8a477f597d28d172789f06886806bc55\n')
  put('d/build/data.csv', 'mine')
  put('d/.cache/thing.txt', 'mine')
  put('d/node_modules/x/index.js', 'mine')
  await wait(150)
  const s = await step(
    at('d'),
    sh(
      'd',
      'rm venv/pyvenv.cfg build/CACHEDIR.TAG; mv .cache kept; mkdir lib; mv node_modules lib/node_modules; echo > n',
    ),
  )
  assert.deepEqual(
    s.u.files.filter(f => f.path.startsWith('kept')).map(f => [f.path, f.what, f.stuck]),
    [['kept', 'new', 'it was somewhere else before, where Undo does not reach']],
  )
  const o = await undo({ step: s.id })
  assert.ok(
    o.left.some(l => l.path === '.cache'),
    'it says that this one does not come back',
  )
  assert.deepEqual(names('d'), [
    'build',
    'build/data.csv',
    'kept',
    'kept/thing.txt',
    ...['lib', 'lib/node_modules', 'lib/node_modules/x', 'lib/node_modules/x/index.js'],
    'venv',
    'venv/my-script.py',
  ])
})
test('a file that came from another place is not deleted by Undo', async () => {
  fs.mkdirSync(path.join(away, 'album'), { recursive: true })
  for (const f of ['photo.jpg', 'album/one.jpg']) fs.writeFileSync(path.join(away, f), 'mine')
  put('d/x', 'x')
  await wait(150)
  const s = await step(at('d'), sh('d', `mv ${away}/photo.jpg ${away}/album .; echo ai > album/two.txt; echo ai > y`))
  const o = await undo({ step: s.id })
  assert.deepEqual(names('d'), ['album', 'album/one.jpg', 'album/two.txt', 'photo.jpg', 'x'])
  assert.deepEqual(o.left.map(l => l.path).sort(), ['album', 'album/two.txt', 'photo.jpg'])
})

test('a file without a copy that was only moved goes back, and never away', () =>
  limits({ copied: 1000, shared: 1000 }, async () => {
    const film = Buffer.alloc(5000, 7),
      other = Buffer.alloc(6000, 8)
    put('d/holiday.mp4', film, 0o640)
    put('d/old/trip.mp4', other)
    put('d/notes.txt', 'notes')
    const before = picture()
    const s = await step(
      at('d'),
      sh(
        'd',
        'mkdir -p Videos/a; mv holiday.mp4 Videos/a/film.mp4; chmod 600 Videos/a/film.mp4; mv old/trip.mp4 notes.txt; rmdir old',
      ),
    )
    assert.ok(!s.u.files.some(f => f.stuck), JSON.stringify(s.u.files))
    const later = picture()
    assert.deepEqual(await undo({ step: s.id }), { done: 5, left: [] })
    assert.deepEqual(picture(), before)
    await s.redo()
    assert.deepEqual(picture(), later)
    await undo({ step: s.id })
    assert.deepEqual(picture(), before, 'and it can be undone again')

    // The user took its old place, it was changed since, or it was copied and the first one deleted.
    for (const [script, stays] of [
      ['mkdir V; mv holiday.mp4 V/ # and then the user', 'V/holiday.mp4'],
      ['mkdir V; mv holiday.mp4 V/; echo more >> V/holiday.mp4', 'V/holiday.mp4'],
      ['mkdir V; cp holiday.mp4 V/film.mp4; rm holiday.mp4', 'V/film.mp4'],
    ]) {
      for (const f of ['d/V', 'd/holiday.mp4']) fs.rmSync(at(f), { recursive: true, force: true })
      put('d/holiday.mp4', film)
      const s = await step(at('d'), sh('d', script))
      if (script.includes('user')) put('d/holiday.mp4', 'mine')
      const o = await undo({ step: s.id }, 'all')
      assert.ok(fs.readFileSync(at('d', stays)).includes(film), script)
      assert.match(o.left.find(l => l.path === stays)!.why, /only copy of holiday\.mp4, so it stays here/)
    }
    // A second name of it is only a name.
    fs.rmSync(at('d/V'), { recursive: true })
    put('d/holiday.mp4', film)
    const l = await step(at('d'), sh('d', 'ln holiday.mp4 same.mp4'))
    await undo({ step: l.id }, 'all')
    assert.deepEqual([there('d/same.mp4'), get('d/holiday.mp4').length], [false, 5000])
  }))
test('files that were moved before there was time to copy them come back too', async () => {
  for (const n of [1, 2, 3]) put(`d/f${n}.txt`, `file ${n}`)
  const before = picture()
  let s!: Awaited<ReturnType<typeof step>>
  await limits({ patience: -1 }, async () => {
    s = await step(at('d'), () => {
      LIMITS.patience = 10_000
      sh('d', 'mkdir new; mv f*.txt new/')()
    })
  })
  for (const again of [true, true, false]) {
    assert.deepEqual((await undo({ step: s.id })).left, [])
    assert.deepEqual(picture(), before)
    if (again) await s.redo()
  }
})
test('the last place that holds what the user had is never emptied', async () => {
  // The AI made a copy first, and the user goes on with the file.
  put('d/essay.txt', 'my essay')
  const s = await step(at('d'), sh('d', 'cp essay.txt essay.bak; echo ai > essay.txt; echo ai > x'))
  put('d/essay.txt', 'ai, and then the user')
  const o = await undo({ step: s.id }, 'skip')
  assert.deepEqual(names('d'), ['essay.bak', 'essay.txt'])
  assert.equal(get('d/essay.bak'), 'my essay')
  assert.match(o.left.find(l => l.path === 'essay.bak')!.why, /holds what was in essay\.txt before, so it stays here/)
  // Its old place can't be made free.
  put('e/a.txt', 'mine')
  const t = await step(at('e'), sh('e', 'mkdir V; mv a.txt V/; mkdir a.txt'))
  put('e/a.txt/other', 'from the user')
  const p = await undo({ step: t.id }, 'all')
  assert.deepEqual(names('e'), ['V', 'V/a.txt', 'a.txt', 'a.txt/other'])
  assert.equal(get('e/V/a.txt'), 'mine')
  assert.deepEqual(p.left.map(l => l.path).sort(), ['V/a.txt', 'a.txt'])
})
test('a file from a left out folder that took the place of another one is asked about', async () => {
  put('d/.cache/new.txt', 'hidden')
  put('d/a.txt', 'mine')
  await wait(150)
  const s = await step(at('d'), sh('d', 'mv .cache/new.txt a.txt'))
  const o = await undo({ step: s.id })
  assert.deepEqual(o.asks, [
    { path: 'a.txt', why: 'it was somewhere else before, where Undo does not reach', final: false },
  ])
  await undo({ step: s.id }, 'all')
  assert.equal(get('d/a.txt'), 'mine')
  await s.redo()
  assert.equal(get('d/a.txt'), 'hidden')
})
test('files with several names, and a file where a folder was, come back', async () => {
  put('d/one/two/three.txt', 'mine')
  put('d/a', 'mine too')
  const before = picture()
  const s = await step(
    at('d'),
    sh('d', 'rm -r one; echo ai > one; mkdir -p f/g; mv a f/g/; ln f/g/a b; mv f a; ln b c'),
  )
  assert.deepEqual((await undo({ step: s.id })).left, [])
  assert.deepEqual(picture(), before)
})
test('attack: a file is moved back only to where it was, and never over something else', () =>
  limits({ copied: 1000, shared: 1000 }, async () => {
    put('d/in/big.bin', Buffer.alloc(3000))
    const s = await step(at('d'), sh('d', 'mkdir V; mv in/big.bin V/; rmdir in'))
    fs.symlinkSync(away, at('d/in'))
    const o = await undo({ step: s.id }, 'all')
    assert.ok(there('d/V/big.bin') && !fs.existsSync(path.join(away, 'big.bin')))
    assert.ok(
      o.left.some(l => l.path === 'V/big.bin'),
      JSON.stringify(o),
    )
  }))
test('copies that were not ready in time do not make a change of files nobody touched', async () => {
  for (let i = 0; i < 300; i++) put(`d/f${i}`, 'x'.repeat(i))
  await limits({ patience: -1 }, async () => {
    const s = await step(at('d'), () => {
      LIMITS.patience = 10_000
      put('d/f7', 'ai')
    })
    assert.deepEqual(told(s.u), ['changed f7 (no copy was kept, because there was too much to copy)'])
  })
})

test('a folder with more than the copies may take does not push out what other chats did', () =>
  limits({ room: 100_000 }, async () => {
    store.forgetCopies()
    put('letters/letter.txt', 'my letter')
    const letter = await step(at('letters'), () => put('letters/letter.txt', 'ai'))
    await step(at('letters'), () => put('letters/x', 'y'))
    for (let i = 0; i < 30; i++) put(`photos/p${i}.jpg`, Buffer.alloc(10_000, i))
    put('photos/a.txt', 'original')
    for (const n of [1, 2, 3, 4]) await step(at('photos'), () => put('photos/a.txt', `version ${n}`), 'one-reply')
    assert.ok(store.keptCopies().bytes <= 100_000)
    await undo({ reply: 'one-reply' })
    assert.equal(get('photos/a.txt'), 'original', 'all four steps are still there')
    await undo({ step: letter.id })
    assert.equal(get('letters/letter.txt'), 'my letter')
  }))
test('replies are forgotten as a whole, and one that goes on after that says what is missing', () =>
  limits({ changes: 0 }, async () => {
    const add = (n: number) => () => put(`d/${n}`, 'x')
    fs.mkdirSync(at('d'))
    await step(at('d'), add(1), 'long')
    await step(at('d'), add(2), 'long')
    store.tidy()
    assert.equal(undoIn('direct').replies.long.total, 2, 'never a part of the newest one')
    assert.equal(undoIn('direct').replies.long.warn, undefined)
    await step(at('d'), add(3), 'other')
    store.tidy()
    assert.equal(undoIn('direct').replies.long, undefined)
    const s = await step(at('d'), add(4), 'long')
    assert.match(undoIn('direct').replies.long.warn!, /first steps of this reply can't be undone/)
    assert.equal(s.u.warn, undefined, 'this step alone can be undone')
  }))

test('what another chat did in the meantime is asked about, and what the user did is in the notes', async () => {
  put('d/a', 'one')
  let go = () => {}
  const long = step(at('d'), () => new Promise<void>(ok => (go = ok)), 'long-a', 'chat-a')
  await wait(100)
  await step(at('d'), () => put('d/work-of-b.txt', 'b'), 'b', 'chat-b')
  put('d/mine.txt', 'typed by the user')
  go()
  const a = await long
  assert.deepEqual(told(a.u), ['new mine.txt', 'new work-of-b.txt'])
  assert.match(a.u.notes.join(), /If you changed files in the folder of this chat while a command ran/)
  assert.deepEqual((await undo({ step: a.id })).asks, [
    { path: 'work-of-b.txt', why: 'another chat worked on it at the same time', final: false },
  ])
  await undo({ step: a.id }, 'skip')
  assert.deepEqual(names('d'), ['a', 'work-of-b.txt'])
  // One after the other is not at the same time.
  const c = await step(at('d'), () => put('d/work-of-b.txt', 'c'), 'c', 'chat-a')
  assert.equal((await undo({ step: c.id })).done, 1)
})
test('an undo that closes a folder again works, and Redo opens it and brings the work back', async () => {
  put('d/plan.txt', 'one')
  fs.mkdirSync(at('d/box'))
  fs.chmodSync(at('d/box'), 0o600)
  const s = await step(at('d'), sh('d', 'chmod 755 box; echo work > box/result.txt; echo two > plan.txt'))
  const later = picture()
  assert.deepEqual(await undo({ step: s.id }), { done: 3, left: [] })
  assert.deepEqual([get('d/plan.txt'), fs.statSync(at('d/box')).mode & 0o777], ['one', 0o600])
  assert.equal(undoIn('direct').steps[s.id].state, 'undone')
  await s.redo()
  assert.deepEqual(picture(), later)
  // The user closed it since: nothing is lost, and it says why.
  fs.chmodSync(at('d/box'), 0)
  const o = await undo({ step: s.id }, 'all')
  assert.ok(!o.left.some(l => /EACCES|proc/.test(l.why)), JSON.stringify(o.left))
})
test('nothing is left to do while an agent works in another folder', async () => {
  put('d/a', 'one')
  fs.mkdirSync(at('e'))
  const s = await step(at('d'), () => put('d/a', 'two'))
  put('d/a', 'one')
  let go = () => {}
  const other = step(at('e'), () => new Promise<void>(ok => (go = ok)))
  await wait(50)
  assert.deepEqual(await undo({ step: s.id }), { done: 0, left: [] })
  go()
  await other
})
