// Uses the real interface in a hidden browser: that it works, and that nothing on screen is cut off, crooked or unreadable.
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alcove-ui-'))
const PORT = 17346
const BASE = `http://127.0.0.1:${PORT}`
let app: ChildProcess
let engine: http.Server
let browser: Browser
let page: Page
const faults: string[] = []

/** A stand-in for the language model. */
async function answer(req: http.IncomingMessage, res: http.ServerResponse) {
  let body = ''
  for await (const c of req) body += c
  const { messages } = JSON.parse(body) as { messages: { role: string; content: unknown }[] }
  const asked = String(messages.filter(m => m.role === 'user').at(-1)?.content)
  const send = (delta: object) => res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`)
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  if (messages.at(-1)?.role === 'tool') send({ content: 'All done.' })
  else if (asked.includes('COMMAND')) {
    const input = JSON.stringify({ command: 'echo made > made.txt', reason: 'Make a file' })
    send({ tool_calls: [{ index: 0, id: 'c', function: { name: 'run_command', arguments: input } }] })
  } else send({ content: 'Hello **there**.\n\n```js\nconst a = 1\n```' })
  res.end('data: [DONE]\n\n')
}

before(async () => {
  if (skip) return
  engine = http.createServer((q, r) => void answer(q, r))
  await new Promise<void>(ok => engine.listen(0, '127.0.0.1', ok))
  for (const d of ['data', 'ws', 'models/chat/a']) fs.mkdirSync(path.join(tmp, d), { recursive: true })
  for (const m of ['Small-4B-Q4.gguf', 'Large-35B-A3B-Q4.gguf']) fs.writeFileSync(path.join(tmp, 'models/chat/a', m), m)
  const externalUrl = `http://127.0.0.1:${(engine.address() as AddressInfo).port}/v1`
  fs.writeFileSync(
    path.join(tmp, 'data/settings.json'),
    JSON.stringify({ externalUrl, setupDone: true, userName: 'Sam' }),
  )
  const env = {
    ...process.env,
    ALCOVE_DATA: path.join(tmp, 'data'),
    ALCOVE_WORKSPACE: path.join(tmp, 'ws'),
    ALCOVE_MODELS: path.join(tmp, 'models'),
    ALCOVE_PORT: String(PORT),
    ALCOVE_DIST: dist,
  }
  // A chat that already made a picture and a clip.
  const seed = `const db = await import('./server/db.ts')
    const c = db.createChat('image', 'Kite picture')
    db.addMessage(c.id, 'user', [{ type: 'text', text: 'A red kite, over GREEN hills!' }])
    db.addMessage(c.id, 'assistant', [{ type: 'tool', id: 'k', name: 'generate_image', state: 'done', ms: 9000,
      args: { prompt: 'A red kite, over GREEN hills!' }, result: 'Made it.', media: ['kite.png', 'kite.mp4'] }])`
  execFileSync('node', ['--no-warnings', '--input-type=module', '-e', seed], { cwd: root, env })
  fs.copyFileSync(path.join(root, 'assets/icon.png'), path.join(tmp, 'data/media/kite.png'))
  fs.writeFileSync(path.join(tmp, 'data/media/kite.mp4'), 'clip')
  app = spawn('node', ['server/index.ts'], { cwd: root, env, stdio: ['ignore', 'pipe', 'inherit'] })
  await new Promise<void>((ok, no) => {
    app.stdout!.on('data', d => String(d).includes('running') && ok())
    app.on('exit', c => no(new Error(`The app ended with code ${c}`)))
  })
  browser = await chromium.launch({ executablePath: chrome, args: ['--disable-gpu'] })
  const context = await browser.newContext({
    viewport: { width: 1280, height: 820 },
    colorScheme: 'dark',
    reducedMotion: 'reduce',
  })
  page = await context.newPage()
  page.setDefaultTimeout(5000)
  page.on('pageerror', e => faults.push(e.message))
  page.on('console', m => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && faults.push(m.text()))
  await page.goto(fs.readFileSync(path.join(tmp, 'data/run/link'), 'utf8'))
  await page.getByLabel('Message').waitFor()
})
after(async () => {
  await browser?.close()
  engine?.close()
  engine?.closeAllConnections()
  if (app && app.exitCode === null && app.signalCode === null) {
    await new Promise(ok => {
      app.once('exit', ok)
      app.kill()
    })
  }
  fs.rmSync(tmp, { recursive: true, force: true })
})

const button = (name: string | RegExp) => page.getByRole('button', { name })
const mode = (name: string) => page.getByRole('radio', { name, exact: true }).click()
const settings = async () =>
  (await (await page.request.get(`${BASE}/api/state`, { headers: { 'x-alcove': '1' } })).json()).settings
const until = async (check: () => Promise<boolean>) => {
  for (let i = 0; i < 40; i++) {
    if (await check()) return true
    await page.waitForTimeout(50)
  }
  return false
}

test('a dropdown works from the keyboard and closes when it should', { skip }, async () => {
  await mode('Video')
  const length = page.getByRole('combobox', { name: 'Length' })
  await length.focus()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  assert.equal(await length.innerText(), '4 seconds')
  await page.keyboard.press('Enter')
  await page.keyboard.type('1')
  await page.keyboard.press('Escape')
  assert.equal(await length.innerText(), '4 seconds', 'Escape changes nothing')
  assert.equal(await page.getByRole('listbox').count(), 0)
  await length.click()
  await page.getByRole('option', { name: '2 seconds' }).click()
  assert.equal(await length.innerText(), '2 seconds')
  await length.click()
  await page.getByRole('heading', { level: 1 }).click()
  assert.equal(await page.getByRole('listbox').count(), 0, 'a click elsewhere closes it')
})
test('arrow keys move between the kinds of work', { skip }, async () => {
  await mode('Chat')
  await page.getByRole('radio', { name: 'Chat', exact: true }).focus()
  for (const name of ['Code', 'Image']) {
    await page.keyboard.press('ArrowRight')
    assert.equal(await page.getByRole('radio', { name, exact: true }).getAttribute('aria-checked'), 'true')
  }
})
test('chat and code each keep their own model', { skip }, async () => {
  const model = page.getByRole('combobox', { name: 'Language model' })
  await mode('Chat')
  await model.click()
  await page.getByRole('option', { name: /^Large/ }).click()
  assert.match(await model.innerText(), /Large/)
  await mode('Code')
  await model.click()
  await page.getByRole('option', { name: /^Small/ }).click()
  await mode('Chat')
  assert.match(await model.innerText(), /Large/)
  await model.click()
  await page.getByRole('option', { name: /^Automatic/ }).click()
})
test('a message is sent, answered and listed', { skip }, async () => {
  await mode('Chat')
  await page.getByLabel('Message').fill('First question')
  await page.keyboard.press('Enter')
  await page.getByText('Hello there.').waitFor()
  assert.equal(await page.locator('.code-block .hljs-keyword').count(), 1)
  assert.equal(await page.getByLabel('Message').inputValue(), '')
  await page.getByTitle('First question', { exact: true }).waitFor()
})
test('a command waits for a yes, and a double click can not answer twice', { skip }, async () => {
  await button('New chat').click()
  await mode('Agent')
  await page.getByLabel('Message').fill('COMMAND please')
  await page.keyboard.press('Enter')
  const allow = button('Allow').first()
  await allow.waitFor()
  assert.equal(await allow.isDisabled(), true, 'it waits a moment first')
  assert.ok(!fs.existsSync(path.join(tmp, 'ws/made.txt')))
  let answers = 0
  page.on('request', r => r.url().endsWith('/answer') && answers++)
  await allow.dblclick()
  await page.getByText('All done.').waitFor()
  assert.equal(answers, 1)
  assert.ok(fs.existsSync(path.join(tmp, 'ws/made.txt')))
})
test('files made by an agent can be opened beside the chat', { skip }, async () => {
  await page.getByRole('button', { name: 'Files', exact: true }).click()
  await page.getByRole('button', { name: /made\.txt/ }).click()
  await page.locator('.files pre', { hasText: 'made' }).waitFor()
  await button('Close files').click()
})
test('pictures and videos can be downloaded under a readable name', { skip }, async () => {
  await page.getByTitle('Kite picture', { exact: true }).click()
  const links = page.getByRole('link', { name: 'Download' })
  await links.nth(1).waitFor()
  for (const [i, name, bytes] of [
    [0, 'a-red-kite-over-green-hills.png', fs.statSync(path.join(root, 'assets/icon.png')).size],
    [1, 'a-red-kite-over-green-hills.mp4', 4],
  ] as const) {
    const [file] = await Promise.all([page.waitForEvent('download'), links.nth(i).click()])
    assert.equal(file.suggestedFilename(), name)
    assert.equal(fs.statSync(await file.path()).size, bytes)
  }
})
test('deleting a chat asks first', { skip }, async () => {
  const chat = page.locator('.side-item', { hasText: 'First question' })
  await chat.hover()
  await chat.getByRole('button', { name: /^Delete/ }).click()
  await button('Cancel').click()
  assert.equal(await chat.count(), 1)
  await chat.hover()
  await chat.getByRole('button', { name: /^Delete/ }).click()
  await button('Delete chat').click()
  assert.ok(await until(async () => (await chat.count()) === 0))
})
test('settings save as you go, and a wrong value is explained and not stored', { skip }, async () => {
  await button('Settings').click()
  await page.getByLabel('Your name').fill('Robin')
  await page.getByLabel('App name').focus()
  assert.ok(await until(async () => (await settings()).userName === 'Robin'))
  await page.getByLabel('Other model server').fill('https://example.com/v1')
  await page.keyboard.press('Enter')
  await page.getByText('Service addresses must be on this computer').waitFor()
  assert.match((await settings()).externalUrl, /127\.0\.0\.1/)
  await page.getByLabel('Other model server').fill((await settings()).externalUrl)
  await page.getByRole('combobox', { name: 'Theme' }).click()
  await page.getByRole('option', { name: 'Light' }).click()
  assert.ok(await until(async () => (await page.locator('html').getAttribute('data-theme')) === 'light'))
  await page.getByRole('combobox', { name: 'Theme' }).click()
  await page.getByRole('option', { name: 'Match the computer' }).click()
})
test('a flow can be made and deleted', { skip }, async () => {
  await button('Flows').click()
  await button('New flow').click()
  await page.getByLabel('Name', { exact: true }).fill('My flow')
  await button('Save flow').click()
  await page.getByRole('heading', { name: 'My flow' }).waitFor()
  await button('Delete My flow').click()
  await button('Delete flow').click()
  assert.ok(await until(async () => (await page.getByRole('heading', { name: 'My flow' }).count()) === 0))
})
test('a message that can not be sent goes back in the box', { skip }, async () => {
  await button('New chat').click()
  await page.route('**/api/send', r => r.fulfill({ status: 400, json: { error: 'No luck.' } }))
  await page.getByLabel('Message').fill('Keep me')
  await page.keyboard.press('Enter')
  await page.getByText('No luck.').waitFor()
  assert.equal(await page.getByLabel('Message').inputValue(), 'Keep me')
  await page.unroute('**/api/send')
  await button('Dismiss').click()
  await page.getByLabel('Message').fill('')
})

test('files attached one right after the other are all kept', { skip }, async () => {
  const file = (n: string) => ({ name: `${n}.txt`, mimeType: 'text/plain', buffer: Buffer.from(`inside ${n}`) })
  const pick = page.locator('input[type=file]')
  await Promise.all([pick.setInputFiles(file('one')), pick.setInputFiles(file('two'))])
  const text = () => page.getByLabel('Message').inputValue()
  assert.ok(await until(async () => /inside one/.test(await text()) && /inside two/.test(await text())))
  await page.getByLabel('Message').fill('')
})

for (const [width, height, theme] of [
  [1280, 820, 'dark'],
  [1000, 700, 'light'],
  [400, 760, 'dark'],
] as const) {
  test(`nothing is cut off, crooked or unreadable at ${width} wide in ${theme}`, { skip }, async () => {
    await page.setViewportSize({ width, height })
    await page.waitForTimeout(150)
    if (width === 400) assert.equal(await page.locator('.sidebar').count(), 0, 'a smaller window hides the sidebar')
    await page.emulateMedia({ colorScheme: theme })
    const problems: string[] = []
    const look = async (where: string) => {
      await page.waitForTimeout(120)
      problems.push(...(await page.evaluate(inspect)).map(p => `${where}: ${p}`))
    }
    const open = async (name: string) => {
      if (!(await page.locator('.sidebar').count())) await button('Show sidebar').click()
      await button(name).first().click()
    }
    await open('New chat')
    for (const m of ['Chat', 'Code', 'Image', 'Video', 'Agent']) {
      await mode(m)
      await look(m)
      for (const list of await page.getByRole('combobox').all()) {
        await list.click()
        await look(`${m}, open list`)
        await page.keyboard.press('Escape')
      }
    }
    await open('COMMAND please')
    await look('chat')
    await open('Kite picture')
    await page.getByRole('link', { name: 'Download' }).first().waitFor()
    await look('picture')
    for (const name of ['Models', 'Flows', 'Connections', 'Setup', 'Settings']) {
      await open(name)
      await look(name)
      const steps = await page.locator('.page').evaluate(p => Math.ceil(p.scrollHeight / p.clientHeight))
      for (let i = 1; i < steps; i++) {
        await page.locator('.page').evaluate((p, n) => (p.scrollTop = n * p.clientHeight), i)
        await look(`${name}, part ${i + 1}`)
      }
    }
    if (!(await page.locator('.sidebar').count())) await button('Show sidebar').click()
    await button(/^Quit .* free its memory$/).click()
    await look('quit question')
    await button('Cancel').click()
    assert.deepEqual(problems, [])
  })
}
test('the browser reported no errors', { skip }, () => assert.deepEqual(faults, []))
