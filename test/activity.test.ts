// The list of everything the AI did: what is on it, what never is, and that it outlives a chat.
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'alcove-activity-'))),
  bin = path.join(tmp, 'bin'),
  apps = path.join(tmp, 'share/applications')
for (const d of [bin, apps, path.join(tmp, 'app/data/run')]) fs.mkdirSync(d, { recursive: true })
const program = (name: string, line: string) =>
  fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${line}\n`, { mode: 0o755 })
program('pkexec', 'shift\nexec "$@"')
program('notify-send', 'exit 0')
for (const n of ['codex', 'claude'])
  program(n, `exec '${process.execPath}' '${path.join(import.meta.dirname, `fake-${n}.mjs`)}' "$@"`)
fs.writeFileSync(path.join(apps, 'a.desktop'), '[Desktop Entry]\nType=Application\nName=Some App\nExec=/usr/bin/true\n')
Object.assign(process.env, {
  PATH: `${bin}:/usr/bin:/bin`,
  ALCOVE_PKEXEC: path.join(bin, 'pkexec'),
  ALCOVE_HOME: path.join(tmp, 'app'),
  ALCOVE_DATA: path.join(tmp, 'app/data'),
  ALCOVE_WORKSPACE: path.join(tmp, 'app/workspace'),
  XDG_DATA_HOME: path.join(tmp, 'share'),
  XDG_DATA_DIRS: path.join(tmp, 'none'),
  FAKE_LOG: path.join(tmp, 'log'),
})
const { sockets } = await import('../server/tools.ts')
const { startProxies } = await import('../server/net.ts')
const { DATA, saveSettings, WORKSPACE: ws } = await import('../server/config.ts')
const { createChat, db, deleteChat } = await import('../server/db.ts')
const { send } = await import('../server/agent.ts')
const { addAgent, harnesses } = await import('../server/harness.ts')
const { listConnections, saveConnection } = await import('../server/mcp.ts')
const { saveProvider } = await import('../server/providers.ts')
const { clean, cleanCommand, clearActivity, listActivity, record, tidyActivity } = await import('../server/activity.ts')
const { undo } = await import('../server/undo.ts')
const { startPanel } = await import('../server/browser-panel.ts')
type Part = Parameters<typeof send>[1][number]
type Tool = Extract<Part, { type: 'tool' }>
const KEY = 'zq-plain-looking-secret'

let script: [name: string, args: object][][] = []
const model = http.createServer(async (req, res) => {
  for await (const _ of req);
  if (req.url!.startsWith('/shop')) return void res.end('{"ok":true}')
  const steps = script.shift()
  const calls = steps?.map(([name, args], index) => ({
    ...{ index, id: `c${index}` },
    function: { name, arguments: JSON.stringify(args) },
  }))
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  res.end(
    `data: ${JSON.stringify({ choices: [{ delta: calls ? { tool_calls: calls } : { content: 'Done.' } }] })}\n\ndata: [DONE]\n\n`,
  )
})
const wait = (ms: number) => new Promise(r => setTimeout(r, ms))
let proxies: Awaited<ReturnType<typeof startProxies>>
before(async () => {
  proxies = await startProxies(path.join(tmp, 'proxies'))
  sockets.proxy = proxies.socket
  await new Promise<void>(ok => model.listen(0, '127.0.0.1', ok))
  const here = `http://127.0.0.1:${(model.address() as AddressInfo).port}`
  saveSettings({ externalUrl: `${here}/v1`, approval: 'ask' })
  await saveProvider({ name: 'Acme', url: here, key: KEY, models: [{ id: 'm' }] })
  const paths = {
    '/shop/{id}': {
      post: {
        operationId: 'order',
        parameters: [
          { name: 'id', in: 'path', schema: {} },
          { name: 'note', in: 'query', schema: {} },
        ],
      },
    },
  }
  const text = JSON.stringify({ openapi: '3.0.0', info: { title: 'x', version: '1' }, paths })
  await saveConnection({ kind: 'api', name: 'Shop', text, server: here, enabled: true })
  while (listConnections()[0].state === 'connecting') await wait(10)
})
beforeEach(() => {
  clearActivity()
  saveSettings({ approval: 'ask', fullAccess: false })
})
after(() => {
  proxies.close()
  model.close()
  model.closeAllConnections()
  fs.rmSync(tmp, { recursive: true, force: true })
})
const reply = async (
  steps: typeof script,
  o: { answer?: (p: Tool) => 'yes' | 'always' | 'no'; harness?: string; text?: string; title?: string } = {},
) => {
  script = steps
  const chat = createChat('agent', o.title ?? 'My chat')
  const run = send(chat, [{ type: 'text', text: o.text ?? 'go on' }], {
    ...{ mode: 'agent', model: '', harness: o.harness ?? 'alcove' },
    switches: {},
  })
  while (!run.ended) {
    for (const p of run.parts)
      if (p.type === 'tool' && run.pending.has(p.id)) run.pending.get(p.id)!(o.answer?.(p) ?? 'yes')
    await wait(5)
  }
  return { chat, run }
}
const list = (o: Parameters<typeof listActivity>[0] = {}) => listActivity(o).list

test('it says what was done, by whom, where, and what the user answered', async () => {
  const command = (c: string): (typeof script)[number] => [['run_command', { command: c, reason: 'x' }]]
  const { chat, run } = await reply(
    [
      [['write_file', { path: 'notes/a.txt', content: 'SECRET CONTENT' }]],
      command('echo one > one.txt; rm notes/a.txt'),
      command('echo two'),
      [['run_as_admin', { command: 'true', reason: 'x' }]],
      [['open_app', { name: 'some app' }]],
      [['shop__order', { id: 'book', note: 'PRIVATE NOTE' }]],
      [['no_such_tool', {}]],
      [['list_files', {}]],
      command('rm -rf /workspace'),
    ],
    { answer: p => (p.args.command === 'rm -rf /workspace' ? 'no' : p.name === 'run_command' ? 'always' : 'yes') },
  )
  const all = list()
  assert.deepEqual(
    all.map(a => [a.title, a.detail, a.place, a.state, a.answer].join(' | ')),
    [
      'Ran a command | rm -rf /workspace | Sandbox | done | earlier',
      'Used Shop | order |  | done | yes',
      'Opened an app | Some App |  | done | yes',
      'Changed the system | true | Administrator | done | yes',
      'Ran a command | echo two | Sandbox | done | earlier',
      `Ran a command | echo ••• > one.txt; rm notes/a.txt | Sandbox | done | always`,
      `Made a file | ${path.join(fs.realpathSync(ws), 'notes/a.txt')} |  | done | `,
    ],
  )
  assert.ok(all.every(a => a.agent === 'Built-in agent' && a.chat?.id === chat.id && a.chat.title === 'My chat'))
  assert.ok(all.every(a => a.chat!.message === run.messageId))
  assert.deepEqual(all[5].files, [
    { path: 'notes/a.txt', what: 'deleted' },
    { path: 'one.txt', what: 'new' },
  ])
  assert.equal(all[5].undo?.state, 'ready')
  assert.equal(all[5].undo?.id, run.parts.filter(p => p.type === 'tool')[1].id)
  const stored = JSON.stringify(db.prepare('SELECT * FROM activity').all())
  for (const never of ['SECRET CONTENT', 'PRIVATE NOTE', 'My chat']) assert.ok(!stored.includes(never), never)
})
test('a no is on the list too, and so is a step that failed', async () => {
  await reply([[['run_command', { command: 'echo no', reason: 'x' }]]], { answer: () => 'no' })
  await reply([[['edit_file', { path: 'nothing.txt', find: 'a', replace: 'b' }]]])
  assert.deepEqual(
    list().map(a => [a.state, a.answer]),
    [
      ['failed', ''],
      ['declined', 'no'],
    ],
  )
})
test('with "Never ask" and Full access it says so', async () => {
  saveSettings({ approval: 'never', fullAccess: true })
  const far = path.join(tmp, 'far.txt')
  await reply([
    [
      ['run_command', { command: 'true', reason: 'x' }],
      ['write_file', { path: far, content: 'x' }],
      ['read_file', { path: far }],
    ],
  ])
  assert.deepEqual(
    list().map(a => [a.title, a.detail, a.place, a.answer]),
    [
      ["Looked outside the chat's folder", far, '', 'setting'],
      ['Made a file', far, '', 'setting'],
      ['Ran a command', 'true', 'Full access', 'setting'],
    ],
  )
})
test('pages of one reply are one entry, without what was typed or what follows the question mark', () => {
  const who = { chatId: 'c', messageId: 'm', agent: 'Built-in agent', modelName: 'M' }
  const step = (id: string, name: string, args: object, about: Tool['about'] = []) =>
    record(who, { type: 'tool', id, name, args: args as Tool['args'], state: 'done', about })
  step('1', 'web_search', { query: 'best tents' })
  step('2', 'web_fetch', { url: 'https://example.com/tents/?api_key=abc&q=1#x' })
  step('3', 'browser_type', { control: 3, text: 'MY ADDRESS' }, [
    { label: 'On page', value: 'https://example.com/form?id=9' },
  ])
  step('4', 'desktop_type', { text: 'MY LETTER' })
  step('5', 'desktop_click', { x: 1, y: 2 })
  record(
    { ...who, messageId: 'n' },
    { type: 'tool', id: '6', name: 'web_fetch', args: { url: 'example.org' }, state: 'done' },
  )
  assert.deepEqual(
    list().map(a => [a.title, a.count, a.details]),
    [
      ['Used the web', 1, ['example.org']],
      ['Used your screen', 2, ['Typed text', 'Clicked']],
      ['Used the web', 3, ['Searched: best tents', 'example.com/tents', 'Typed on example.com/form']],
    ],
  )
})
test('a declined step on a page stands alone, and a group keeps its name while it grows', () => {
  const who = { chatId: 'c', messageId: 'm', agent: 'Built-in agent', modelName: 'M' }
  const page = (id: string) =>
    record(who, { type: 'tool', id, name: 'web_fetch', args: { url: `shop.example/${id}` }, state: 'done' })
  page('1')
  const [{ id }] = list()
  const about = [
    { label: 'Clicks', value: 'button "Buy bread"' },
    { label: 'On page', value: 'https://shop.example/bread' },
  ]
  const buy = { type: 'tool' as const, id: '2', name: 'browser_click', args: {}, about }
  record(who, { ...buy, state: 'waiting' })
  record(who, { ...buy, state: 'declined' }, { answer: 'no' })
  const no = ['declined', 'no', ['Clicked button "Buy bread" on shop.example/bread']]
  assert.deepEqual(
    list().map(a => [a.state, a.answer, a.details]),
    [no, ['done', '', ['shop.example/1']]],
  )
  page('3')
  assert.deepEqual(
    list().map(a => [a.state, a.answer, a.details]),
    [['done', '', ['shop.example/1', 'shop.example/3']], no],
  )
  assert.equal(list()[0].id, id)
})
test('without a question too, it says which control on which page was used', async t => {
  // A stand-in for the app window with its Browser panel.
  const url = 'https://shop.example/basket?token=abc',
    did: string[] = []
  const answers: Record<string, unknown> = {
    read: { title: 'Shop', text: '', items: [], password: false, url, notes: [] },
    find: { label: 'button "Next"', link: '', secret: false, url, ref: { tab: 1, key: 'k' } },
  }
  t.mock.method(console, 'error', () => {})
  const old = { connected: process.connected, send: process.send }
  process.env.ALCOVE_PANEL = '1'
  Object.assign(process, {
    connected: true,
    send(q: { id: number; do: string }) {
      did.push(q.do)
      setImmediate(() => process.emit('message', { id: q.id, value: answers[q.do] }, undefined))
    },
  })
  try {
    await startPanel(1)
    did.length = 0
    saveSettings({ approval: 'never' })
    const { run } = await reply([
      [['browser_click', { control: 3, reason: 'x' }]],
      [['browser_type', { control: 3, text: 'MY ADDRESS' }]],
    ])
    assert.deepEqual(
      run.parts.flatMap(p => (p.type === 'tool' ? [p.state] : [])),
      ['done', 'done'],
    )
    const [a] = list()
    assert.deepEqual(a.details, ['Clicked button "Next" on shop.example/basket', 'Typed on shop.example/basket'])
    assert.deepEqual(did, ['find', 'unmark', 'click', 'read', 'find', 'unmark', 'type', 'read'], 'looked for only once')
  } finally {
    delete process.env.ALCOVE_PANEL
    Object.assign(process, old)
  }
})
test('other agents are listed as they report their steps, and what really changed', async () => {
  addAgent({ name: 'Mine', command: `${process.execPath} ${path.join(import.meta.dirname, 'fake-acp.mjs')}` })
  await reply([], { harness: 'codex', text: 'hello' })
  const codex = list().toReversed()
  assert.deepEqual(
    codex.map(a => `${a.title} | ${a.detail} | ${a.state}`),
    [
      'Ran a command | bash -lc ls | done',
      'Ran a command | false | failed',
      'Changed files | Change src/new_file.ts | done',
      'Changed files | Change 2 files | failed',
      'Used a tool of its own | docs: search | done',
      'Used the web | Searched: node sqlite | done',
      'Another step | Codex: view_image | done',
    ],
  )
  assert.ok(codex.every(a => a.agent === 'Codex' && a.model === ''))
  clearActivity()
  await reply([], { harness: harnesses().at(-1)!.id, text: 'PERMIT' })
  const [files, step] = list()
  assert.deepEqual([step.title, step.detail, step.answer], ['Ran a command', 'touch made_by_agent.txt', 'yes'])
  assert.deepEqual([files.title, files.files], ['Changed files', [{ path: 'made_by_agent.txt', what: 'new' }]])
  await undo({ step: files.id })
  assert.equal(list()[0].undo?.state, 'undone')
})
test('it stays when the chat is deleted, without the title, and Undo still works from it', async () => {
  const { chat } = await reply([[['write_file', { path: 'kept.txt', content: 'x' }]]], { title: 'Private title' })
  deleteChat(chat.id)
  const [a] = list()
  assert.equal(a.chat, undefined)
  assert.match(a.detail, /kept\.txt$/)
  await undo({ step: a.undo!.id })
  assert.ok(!fs.existsSync(path.join(ws, 'kept.txt')))
  assert.deepEqual(list({ q: 'Private' }), [])
})
test('filters, words and pages find entries', () => {
  const who = { chatId: 'c', messageId: 'm', agent: 'Built-in agent', modelName: 'M' }
  db.exec('BEGIN')
  for (let i = 0; i < 120; i++)
    record(
      { ...who, messageId: `m${i}` },
      { type: 'tool', id: `id${i}`, name: 'run_command', args: { command: `make part_${i}` }, state: 'done' },
    )
  record(who, { type: 'tool', id: 'w', name: 'web_search', args: { query: '100% wool' }, state: 'done' })
  db.exec('COMMIT')
  const pages = [listActivity({})]
  while (pages.at(-1)!.more) pages.push(listActivity({ before: pages.at(-1)!.more }))
  assert.deepEqual(
    pages.map(p => p.list.length),
    [50, 50, 21],
  )
  assert.equal(new Set(pages.flatMap(p => p.list.map(a => a.id))).size, 121)
  assert.equal(list({ kind: 'web' }).length, 1)
  assert.equal(list({ kind: 'files' }).length, 0)
  assert.deepEqual(list({ q: 'MAKE part_7' }).length, 11)
  assert.equal(list({ q: '100%' }).length, 1, 'signs of the database are only signs')
  assert.equal(list({ q: "' OR 1=1 --" }).length, 0)
  assert.equal(list({ kind: 'x; DROP TABLE activity' }).length, 50)
})
test('what was cut off when Alcove closed has stopped', () => {
  record(
    { chatId: '', messageId: 'm', agent: '', modelName: '' },
    { type: 'tool', id: 'r', name: 'run_command', args: { command: 'x' }, state: 'running' },
  )
  tidyActivity()
  assert.equal(list()[0].state, 'stopped')
})

test('attack: keys and the content of files never get into it', () => {
  const gone = [
    `curl -H "Authorization: Bearer abcdef123456" https://example.com`,
    `curl -H 'x-api-key: abcdef123456' https://example.com`,
    `curl -u me:abcdef123456 https://example.com`,
    `curl "https://example.com/?token=abcdef123456&a=1"`,
    `git clone https://me:abcdef123456@example.com/x.git`,
    `export OPENAI_API_KEY=abcdef123456`,
    `DB_PASSWORD='abcdef123456 x' ./run`,
    `mysql --password=abcdef123456 -e 1`,
    `tool --api-key abcdef123456 go`,
    `echo sk-abcdef123456789`,
    `x ghp_abcdef123456789012 AKIAabcdef123456789`,
    `login ${KEY}`,
    `cat > a.txt <<'EOF'\nabcdef123456\nmore\nEOF\nls`,
    `cat <<-EOF > a.txt\n\tabcdef123456\n\tEOF`,
    `cat > a.txt <<EOF\nabcdef123456 without an end`,
    `echo "abcdef123456" > a.txt`,
    `printf '%s' abcdef123456 >> a.txt`,
    `echo abcdef123456 | tee a.txt`,
    `cat <<< "abcdef123456" > a`,
    `python3 -c "${'a = 1; '.repeat(20)} abcdef123456"`,
    `deploy 0123456789abcdef0123456789abcdef0123`,
    `cat > .env <<\\EOF\nA abcdef123456\nEOF`,
    `cat > .env <<'END OF IT'\nA abcdef123456\nEOF\nabcdef123456\nEND OF IT`,
    `cat <<A > x; cat <<"B" > y\nabcdef123456\nA\nabcdef123456\nB`,
    `mysql -uroot -pabcdef123456 shop`,
    `mysqldump -u root -p'abcdef123456 x' shop`,
    `sshpass -p abcdef123456 ssh me@example.com`,
    `zip -r -P abcdef123456 a.zip docs`,
    `7z a -pabcdef123456 a.7z docs`,
    `redis-cli -a abcdef123456 ping`,
    `openssl enc -aes256 -pass pass:abcdef123456 -in a`,
    `curl https://hooks.slack.com/services/T000/B000/abcdef123456 -d hi`,
    `curl https://discord.com/api/webhooks/123/abcdef123456 -d hi`,
    `python3 -c "open('a.txt','w').write('abcdef123456')"`,
    `node -e 'fs.writeFileSync("a", "abcdef123456")'`,
    `perl -pi -e 's/a/abcdef123456/' a.txt`,
    `sed -i 's/.*/abcdef123456/' a.txt`,
    `sed -i.bak -e "s/a/b/" -e "s/c/abcdef123456/" a.txt`,
    `echo abcdef123456 | cat > a.txt`,
    `echo abcdef123456 | sudo -S true`,
    `echo it\\'s abcdef123456 > a.txt`,
    `{ echo A; echo abcdef123456; } > a.txt`,
  ]
  // Cut off in the middle of it.
  const cut = [
    `echo "${'abcdef123456 '.repeat(300)}" > a.txt`,
    `ls ${'a '.repeat(980)} "abcdef123456 ${'b '.repeat(300)}"`,
    `echo ${'abcdef123456 '.repeat(300)} > a.txt`,
    `true ${'a '.repeat(985)} --password abcdef123456 ${'b '.repeat(300)}`,
  ]
  for (const c of gone) {
    const t = cleanCommand(c)
    assert.ok(!/abcdef123456|plain-looking/.test(t), `${c} became ${t}`)
    assert.match(t, /•••/, c)
  }
  for (const c of cut) assert.ok(!cleanCommand(c, 3000).includes('abcdef123456'), cleanCommand(c, 3000))
  assert.equal(cleanCommand(gone[12]), `cat > a.txt <<'EOF' •••\nls`)
  for (const c of [
    'npm install && npm run build -- --verbose',
    'git commit -m "Fix the author list"',
    'find . -name "*.txt" -mtime +3 | xargs rm',
    'python3 make_tokens.py --count 5',
    'sort -k 2 -u names.txt',
    'echo done; ls -la "My Documents"',
    "sed -n '1,5p' notes.txt",
    'python3 script.py "My File"',
    'mkdir -p a/b && cp -p x y && ssh -p 22 me@example.com',
    'echo one || echo two',
  ])
    assert.equal(cleanCommand(c), c)
  assert.equal(clean('a\u202eb'), 'a[U+202E]b')
  assert.ok(clean('x '.repeat(500)).length <= 301)
  assert.ok(!fs.readFileSync(path.join(DATA, 'alcove.db')).includes(KEY))
})
test('a long text does not hide what comes after it', () => {
  const long = 'line of a file\n'.repeat(20_000)
  assert.equal(cleanCommand(`cat > a.txt <<EOF\n${long}EOF\nrm -rf docs`), 'cat > a.txt <<EOF •••\nrm -rf docs')
  assert.equal(cleanCommand(`echo "${long}" > a.txt; rm -rf docs`), 'echo ••• > a.txt; rm -rf docs')
  assert.match(cleanCommand(`ls ${'a '.repeat(5000)}; rm -rf docs`), /…$/, 'or it says that there is more')
})
test('attack: a text made to take very long is done at once, because nothing else can run meanwhile', () => {
  const words = [
    '-key',
    'key',
    'echo ',
    'echo a;',
    '"',
    "'",
    '\\"',
    'a+',
    '<<"',
    '<<a\n',
    '\n',
    'mysql -p ',
    'a ',
    "sed '",
    '://',
    '{echo a;',
  ]
  for (const w of words)
    for (const work of [clean, cleanCommand]) {
      const text = w.repeat(100_000 / w.length),
        t = performance.now()
      work(text)
      const ms = performance.now() - t
      assert.ok(ms < 200, `${JSON.stringify(w)} took ${ms} ms`) // about 20, on a computer with nothing else to do
    }
})
test('a page with a wrong address is listed too', () => {
  const who = { chatId: 'c', messageId: 'm', agent: 'Built-in agent', modelName: 'M' }
  record(who, { type: 'tool', id: 'x', name: 'web_fetch', args: { url: 'https://example.com/100%' }, state: 'done' })
  assert.equal(list()[0].detail, 'example.com/100%')
})
