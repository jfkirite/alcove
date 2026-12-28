// The interface for Undo, the list of everything the AI did, and the spending limit.
// Needs a built interface (npm run build) and Chrome or Chromium.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type Page } from 'playwright-core'
import { inspect } from './ui-inspect.ts'

const root = path.resolve(import.meta.dirname, '..')
const dist = process.env.ALCOVE_DIST ?? path.join(root, 'dist')
const chrome = ['google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser']
  .flatMap(n => ['/usr/bin', '/usr/local/bin'].map(d => path.join(d, n)))
  .find(f => fs.existsSync(f))
const skip = !chrome ? 'no Chrome or Chromium' : !fs.existsSync(path.join(dist, 'index.html')) ? 'not built' : false
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'alcove-undo-ui-')))
const PORT = 17353
const ws = path.join(tmp, 'ws')
let app: ChildProcess, engine: http.Server, browser: Browser, page: Page
const faults: string[] = []

const write = (name: string, content: string) => ({ name: 'write_file', arguments: { path: name, content } })
/** What the stand-in for the model does, by a word in the message: one list of steps for each round. */
const PLANS: Record<string, { name: string; arguments: object }[][]> = {
  TRIP: [
    [write('trip/plan.md', '# Plan\n'), write('budget.csv', 'food,20\n')],
    [{ name: 'edit_file', arguments: { path: 'budget.csv', find: '20', replace: '25' } }],
  ],
  LETTER: [[write('letter.txt', 'Dear Sam')]],
  POEM: [[write('poem-%n.txt', 'by the AI')]], // another file for each answer
}
let poems = 0
async function answer(req: http.IncomingMessage, res: http.ServerResponse) {
  let body = ''
  for await (const c of req) body += c
  const { messages } = JSON.parse(body) as { messages: { role: string; content: unknown }[] }
  const last = messages.findLastIndex(m => m.role === 'user')
  const rounds = messages.slice(last).filter(m => m.role === 'assistant').length
  const plan = Object.entries(PLANS).find(([word]) => String(messages[last].content).includes(word))?.[1][rounds]
  const send = (o: object) => res.write(`data: ${JSON.stringify(o)}\n\n`)
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const calls = plan?.map((p, index) => ({
    ...{ index, id: `c${rounds}${index}` },
    function: { name: p.name, arguments: JSON.stringify(p.arguments).replace('%n', () => String(++poems)) },
  }))
  send({ choices: [{ delta: calls ? { tool_calls: calls } : { content: 'All done.' } }] })
  send({ choices: [], usage: { prompt_tokens: 120_000, completion_tokens: 8000 } })
  res.end('data: [DONE]\n\n')
}

before(async () => {
  if (skip) return
  engine = http.createServer((q, r) => void answer(q, r))
  await new Promise<void>(ok => engine.listen(0, '127.0.0.1', ok))
  const url = `http://127.0.0.1:${(engine.address() as AddressInfo).port}/v1`
  for (const d of ['data', 'ws', 'models/chat/a']) fs.mkdirSync(path.join(tmp, d), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'models/chat/a/Small-4B-Q4.gguf'), 'x')
  fs.writeFileSync(
    path.join(tmp, 'data/settings.json'),
    JSON.stringify({ externalUrl: url, setupDone: true, look: process.env.ALCOVE_LOOK ?? 'tide' }),
  )
  // As if the stand-in were on the internet, which a test can't have.
  const models = [{ id: 'far', name: 'Far Model', vision: false, context: 200000 }]
  const stored = { id: 'p1', name: 'Faraway', url, key: 'k', where: 'cloud', models }
  fs.writeFileSync(path.join(tmp, 'data/providers.json'), JSON.stringify([stored]))
  const env = {
    ...process.env,
    ALCOVE_HOME: path.join(tmp, 'home'),
    ALCOVE_DATA: path.join(tmp, 'data'),
    ALCOVE_WORKSPACE: ws,
    ALCOVE_MODELS: path.join(tmp, 'models'),
    ALCOVE_PORT: String(PORT),
    ALCOVE_DIST: dist,
  }
  // Steps of many kinds from an earlier day.
  const seed = `const db = await import('./server/db.ts'), { record, recordFiles } = await import('./server/activity.ts')
    const c = db.createChat('agent', 'Set up my computer')
    const who = { chatId: c.id, messageId: 'old', agent: 'Built-in agent', modelName: 'Small 4B' }
    const place = { id: '', folder: ${JSON.stringify(ws)}, home: '', name: '', stamp: '' }
    let n = 0
    const step = (name, args, state = 'done', answer = 'yes', about = [], more = {}) =>
      record({ ...who, ...more }, { type: 'tool', id: 'old' + ++n, name, args, state, about }, { answer, place: { ...place, full: more.full } })
    step('web_search', { query: 'best games for two' }, 'done', '')
    for (const p of ['tents', 'boats/long-names-of-pages-that-go-on-and-on-until-nobody-reads-them-any-more/index', 'maps'])
      step('web_fetch', { url: 'https://example.com/' + p }, 'done', '')
    step('run_as_admin', { command: 'apt-get install -y supertuxkart' })
    step('open_app', { name: 'x' }, 'done', 'yes', [{ label: 'App', value: 'SuperTuxKart' }])
    step('desktop_screenshot', {}); step('desktop_click', {})
    step('run_command', { command: 'rm -rf old-photos && echo a very long line that has to be cut off somewhere because it does not fit' }, 'declined', 'no', [], { full: true })
    step('run_command', { command: 'make all' }, 'failed', 'earlier')
    recordFiles(who, 'old10', [{ path: 'out/a.txt', what: 'new' }, { path: 'out/b.txt', what: 'new' }])
    step('generate_image', { prompt: 'A red kite over green hills' }, 'done', '', [], { agent: '', modelName: '' })
    db.db.exec('UPDATE activity SET at = at - 3 * 86400000')`
  execFileSync('node', ['--no-warnings', '--input-type=module', '-e', seed], { cwd: root, env })
  app = spawn('node', ['server/index.ts'], { cwd: root, env, stdio: ['ignore', 'pipe', 'inherit'] })
  await new Promise<void>((ok, no) => {
    app.stdout!.on('data', d => String(d).includes('running') && ok())
    app.on('exit', c => no(new Error(`The app ended with code ${c}`)))
  })
  browser = await chromium.launch({ executablePath: chrome, args: ['--disable-gpu'] })
  page = await browser.newPage({ viewport: { width: 1280, height: 820 }, colorScheme: 'dark', reducedMotion: 'reduce' })
  page.setDefaultTimeout(5000)
  page.on('pageerror', e => faults.push(e.message))
  await page.goto(fs.readFileSync(path.join(tmp, 'data/run/link'), 'utf8'))
  await page.getByLabel('Message').waitFor()
})
after(async () => {
  await browser?.close()
  engine?.close()
  engine?.closeAllConnections()
  if (app && app.exitCode === null && app.signalCode === null)
    await new Promise(ok => {
      app.once('exit', ok)
      app.kill()
    })
  fs.rmSync(tmp, { recursive: true, force: true })
})
const button = (name: string | RegExp) => page.getByRole('button', { name })
/** Measures the screen in a wide and a narrow window, light and dark, and keeps pictures of it when asked to. */
const look = async (where: string) => {
  const problems: string[] = []
  for (const [width, height] of [
    [1280, 820],
    [420, 800],
  ])
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.setViewportSize({ width, height })
      await page.emulateMedia({ colorScheme })
      await page.waitForTimeout(150)
      problems.push(...(await page.evaluate(inspect)).map(p => `${where} at ${width}: ${p}`))
      const to = process.env.ALCOVE_SHOTS
      if (to) await page.screenshot({ path: `${to}/${where}-${width}-${colorScheme}.png` })
    }
  await page.setViewportSize({ width: 1280, height: 820 })
  await page.waitForTimeout(150)
  assert.deepEqual([...new Set(problems)], [])
}
const read = (name: string) => fs.readFileSync(path.join(ws, name), 'utf8')
const there = (name: string) => fs.existsSync(path.join(ws, name))
const send = async (text: string) => {
  await page.getByLabel('Message').fill(text)
  await page.keyboard.press('Enter')
}
const whole = () => page.locator('.answered > .undo')

test('a whole reply is undone with one press, and comes back with another', { skip }, async () => {
  await page.getByRole('radio', { name: 'Code', exact: true }).click()
  await send('TRIP please')
  await whole().waitFor()
  assert.match(await whole().innerText(), /Made 3 files/)
  assert.equal(await page.locator('.tool > .undo').count(), 3)
  // The newest line comes into sight.
  await page.waitForFunction(() => {
    const s = document.querySelector('.scroll')!
    return s.scrollHeight - s.scrollTop - s.clientHeight < 2
  })
  await button('Close files').click()
  await look('undo-reply')
  await page.getByRole('button', { name: 'Files', exact: true }).click()
  const files = page.getByRole('complementary', { name: 'Files' })
  await files.getByText('budget.csv').waitFor()
  // With the keyboard, whose place stays, and with words for those who can't see it.
  const said = whole().getByRole('status')
  await button('Undo all').focus()
  await page.keyboard.press('Enter')
  await page.getByText('Undone: Made 3 files').waitFor()
  assert.deepEqual(fs.readdirSync(ws), [])
  await files.getByText('budget.csv').waitFor({ state: 'detached' })
  assert.equal(await said.innerText(), 'Undone')
  assert.ok(await button('Redo').evaluate(e => e === document.activeElement))
  await page.keyboard.press('Enter')
  await button('Undo all').waitFor()
  assert.equal(await said.innerText(), 'Brought back')
  assert.ok(await button('Undo all').evaluate(e => e === document.activeElement))
  assert.deepEqual([read('trip/plan.md'), read('budget.csv')], ['# Plan\n', 'food,25\n'])
})
test('one step is undone alone, and the list says which files', { skip }, async () => {
  const step = page.locator('.tool', { hasText: 'Edit file' })
  await step.getByText('Changed budget.csv').waitFor()
  await step.getByRole('button', { name: 'Undo', exact: true }).click()
  await step.getByText('Undone: Changed budget.csv').waitFor()
  assert.equal(read('budget.csv'), 'food,20\n')
  await whole().getByText('Made 3 files').click()
  assert.deepEqual((await whole().locator('li').allInnerTexts()).map(t => t.replace(/\s+/g, ' ')).sort(), [
    'New budget.csv',
    'New trip/',
    'New trip/plan.md',
  ])
  await step.getByRole('button', { name: 'Redo' }).click()
  await step.getByRole('button', { name: 'Undo', exact: true }).waitFor()
})
test('a file the user changed since is asked about', { skip }, async () => {
  fs.writeFileSync(path.join(ws, 'budget.csv'), 'my own numbers')
  await button('Undo all').click()
  const dialog = page.getByRole('dialog', { name: 'Look at this first' })
  await dialog.getByText('budget.csv').waitFor()
  await look('undo-asks')
  assert.ok(there('trip/plan.md'), 'nothing happened yet')
  await dialog.getByRole('button', { name: 'Leave this file' }).click()
  await page.getByText('Undone: Made 3 files').waitFor()
  assert.deepEqual([there('trip'), read('budget.csv')], [false, 'my own numbers'])
  await button('Redo').click()
  await button('Undo all').click()
  await dialog.getByRole('button', { name: 'Undo all' }).click()
  await page.getByText('Undone: Made 3 files').waitFor()
  assert.deepEqual(fs.readdirSync(ws), [])
  await button('Redo').click()
  await button('Undo all').waitFor()
  assert.equal(read('budget.csv'), 'my own numbers')
})
test('the question also says what does not come back, and a reply that is not whole says so', { skip }, async () => {
  const film = { path: 'holiday.mp4', why: 'too large to keep a copy' }
  await page.route(/\/api\/undo(\?|$)/, async route => {
    if (route.request().method() === 'POST') {
      const asks = [{ path: 'budget.csv', why: 'another chat worked on it at the same time', final: false }]
      return route.fulfill({ json: { asks, left: [film] } })
    }
    const all = await (await route.fetch()).json()
    for (const u of Object.values(all.replies) as { files: object[]; total: number; warn?: string }[]) {
      u.files.push({ path: film.path, what: 'deleted', stuck: film.why })
      u.total++
      u.warn = "The first steps of this reply can't be undone any more, because there was no room to keep their copies."
    }
    return route.fulfill({ json: all })
  })
  await button('New chat').click()
  await button(/^TRIP please/).click()
  await whole().getByText("The first steps of this reply can't be undone any more").waitFor()
  await whole().getByText("1 of these can't be undone.").waitFor()
  await button('Close files').click()
  await look('undo-not-whole')
  await button('Undo all').click()
  const dialog = page.getByRole('dialog', { name: 'Look at this first' })
  await dialog.getByText("Undo can't change these:").waitFor()
  await dialog.getByText('too large to keep a copy').waitFor()
  await look('undo-asks-left')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await page.getByRole('button', { name: 'Files', exact: true }).click()
  await page.unroute(/\/api\/undo(\?|$)/)
})
test('everything that was done is listed, filtered and found, and undone from there', { skip }, async () => {
  await button('Activity').click()
  await page.getByRole('heading', { name: 'Today' }).waitFor()
  await look('activity')
  const rows = page.locator('.did')
  assert.equal(await rows.count(), 10)
  await rows.filter({ hasText: 'Used the web' }).getByRole('button').click()
  await page.getByText('example.com/tents').waitFor()
  await rows.filter({ hasText: 'Changed the system' }).getByRole('button').click()
  await page.getByText("Changes to the system can't be undone here.").waitFor()
  await rows.filter({ hasText: 'rm -rf' }).getByRole('button').click()
  await page.getByText('You said no, so it was not done.').waitFor()
  await rows.filter({ hasText: 'make all' }).getByRole('button').click()
  await page.getByText("This can't be undone any more.").waitFor()
  await rows.filter({ hasText: 'Used the web' }).scrollIntoViewIfNeeded()
  await look('activity-open')
  await page.getByRole('radio', { name: 'Commands' }).click()
  await page.waitForFunction(() => document.querySelectorAll('.did').length === 3)
  await page.getByRole('radio', { name: 'All', exact: true }).click()
  await page.getByLabel('Search the list').fill('budget 25')
  await page.getByText('Nothing found.').waitFor()
  await page.getByLabel('Search the list').fill('plan.md')
  await page.waitForFunction(() => document.querySelectorAll('.did').length === 1)
  await rows.getByRole('button').click()
  await rows.getByRole('button', { name: 'Undo', exact: true }).click()
  await rows.getByRole('button', { name: 'Redo' }).waitFor()
  assert.ok(!there('trip'))
  await rows.getByRole('button', { name: /^Open "TRIP please"/ }).click()
  await whole().waitFor()
})
test('a question about one version never undoes another one', { skip }, async () => {
  await button('New chat').click()
  await send('POEM please')
  await whole().getByText('New file poem-1.txt').waitFor()
  await button('Try again').click()
  await page.getByRole('dialog', { name: 'Try again?' }).getByRole('button', { name: 'Try again' }).click()
  await whole().getByText('New file poem-2.txt').waitFor()
  for (const n of [1, 2]) fs.writeFileSync(path.join(ws, `poem-${n}.txt`), 'my own words')
  await button('Earlier version').click()
  await whole().getByText('New file poem-1.txt').waitFor()
  // The answer takes a while, as in a large folder.
  let go = () => {}
  const held = new Promise<void>(ok => (go = ok))
  await page.route('**/api/undo', async route => {
    await held
    await route.continue()
  })
  await whole().getByRole('button', { name: 'Undo' }).click()
  await button('Later version').click()
  await whole().getByText('New file poem-2.txt').waitFor()
  const asked = page.waitForResponse('**/api/undo')
  go()
  await asked
  await page.waitForTimeout(300)
  assert.equal(await page.getByRole('dialog').count(), 0)
  await page.unroute('**/api/undo')
  assert.deepEqual([read('poem-1.txt'), read('poem-2.txt')], ['my own words', 'my own words'])
})
test('a step of a version that is not shown is opened with that version', { skip }, async () => {
  await button('Activity').click()
  const row = page.locator('.did', { hasText: 'poem-1.txt' })
  await row.getByRole('button').click()
  await row.getByRole('button', { name: /^Open "POEM please"/ }).click()
  await whole().getByText('New file poem-1.txt').waitFor()
  await page.getByText('1 of 2').waitFor()
  // A question keeps the place of the keyboard too.
  await whole().getByRole('button', { name: 'Undo' }).focus()
  await page.keyboard.press('Enter')
  await page.getByRole('dialog').getByRole('button', { name: 'Undo all' }).click()
  await whole().getByText('Undone: New file poem-1.txt').waitFor()
  assert.ok(await button('Redo').evaluate(e => e === document.activeElement))
  assert.deepEqual([there('poem-1.txt'), there('poem-2.txt')], [false, true])
  fs.rmSync(path.join(ws, 'poem-2.txt'))
  await button('Delete POEM please').click({ force: true })
  await button('Delete chat').click()
})
test('deleting a chat says what stays, and the list can be cleared', { skip }, async () => {
  await button('Delete TRIP please').click({ force: true })
  await page.getByText('stays in the list under Activity').waitFor()
  await button('Delete chat').click()
  await button('Activity').click()
  await page.locator('.did', { hasText: 'plan.md' }).getByRole('button').click()
  await page.getByText('The chat was deleted.').waitFor()
  assert.equal(await page.getByText('TRIP please').count(), 0)
  await button('Clear list').click()
  await button('Clear list').last().click()
  await page.getByText('Nothing yet.').waitFor()
  await button('Delete copies').click()
  await button('Delete copies').last().click()
  await page.getByText('They take no room now.').waitFor()
  await look('activity-empty')
})
test('limits and prices are entered beside the services', { skip }, async () => {
  await button('Models').click()
  const part = page.locator('.section', { has: page.getByRole('heading', { name: 'Spending' }) })
  await part.getByText('Not used this month.').waitFor()
  await part.getByRole('textbox', { name: 'Limit for each month' }).fill('0')
  await page.keyboard.press('Enter')
  await part.getByText('A limit has to be more than 0.').waitFor()
  await part.getByRole('textbox', { name: 'Limit for each month' }).fill('1,50')
  await page.keyboard.press('Enter')
  await part.getByRole('progressbar').waitFor()
  assert.equal(await part.getByRole('textbox', { name: 'Limit for each month' }).inputValue(), '1.5')
  await part.getByRole('button', { name: 'Enter prices' }).click()
  await part.getByLabel('Reading (input)').fill('3')
  await part.getByRole('button', { name: 'Save prices' }).click()
  await part.getByText('Enter both prices as numbers.').waitFor()
  await part.scrollIntoViewIfNeeded()
  await look('spending-form')
  await part.getByLabel('Reading (input)').fill('0,075')
  await part.getByLabel('Writing (output)').fill('0,150')
  await part.getByRole('button', { name: 'Save prices' }).click()
  await part.getByText('You entered $0.075 for reading and $0.15 for writing').waitFor()
  await part.getByRole('button', { name: 'Change prices' }).click()
  await part.getByLabel('Reading (input)').fill('3')
  await part.getByLabel('Writing (output)').fill('15')
  await part.getByRole('button', { name: 'Save prices' }).click()
  await part.getByText('You entered $3 for reading and $15 for writing').waitFor()
})
test('a reply stops at the limit and asks', { skip }, async () => {
  await button('New chat').click()
  await page.getByRole('combobox', { name: 'Language model' }).click()
  await page.getByRole('option', { name: /^Far Model/ }).click()
  await send('TRIP again')
  await whole().waitFor()
  await send('LETTER')
  await page.getByText(/^\$1\.44 in /).waitFor()
  await button('Close files').click()
  await look('limit-question')
  await page.waitForTimeout(800) // the buttons wait a moment
  await button('Decline').click()
  await page.getByText('this would go over your spending limit').waitFor()
  assert.ok(!there('letter.txt'))
  await button('Models').click()
  await page.getByText('384,000 tokens').first().waitFor()
  await page.getByRole('heading', { name: 'Spending' }).evaluate(e => e.scrollIntoView())
  await look('spending')
})
test('allowing to go over the limit is nothing that the AI did', { skip }, async () => {
  await button('New chat').click()
  await send('Hello')
  await page.getByText(/^\$1\.44 in /).waitFor()
  await page.waitForTimeout(800)
  await button('Allow').click()
  await page.getByText('All done.').waitFor()
  await button('Try again').click()
  await page.getByText('Waiting for your answer: Spending limit').waitFor({ state: 'attached' })
  assert.equal(await page.getByRole('dialog').count(), 0)
  assert.deepEqual(faults, [])
})
