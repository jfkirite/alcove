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
import { LOOKS, type LookId } from '../server/looks.ts'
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

const SLOW = 'One word after the other, until the whole reply is there.'
/** Long enough to show whether its end can be seen before it is allowed. */
const CHANGE = `echo ${'one-of-many-packages '.repeat(31)}&& echo the end`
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
    const command = asked.includes('HIDDEN') ? 'echo \x1b[2Kfine' : 'echo made > made.txt'
    const input = JSON.stringify({ command, reason: 'Make a file' })
    send({ tool_calls: [{ index: 0, id: 'c', function: { name: 'run_command', arguments: input } }] })
  } else if (asked.includes('CHANGE')) {
    const input = JSON.stringify({ command: CHANGE, reason: 'Install the game you asked for' })
    send({ tool_calls: [{ index: 0, id: 'a', function: { name: 'run_as_admin', arguments: input } }] })
  } else if (asked.includes('TIDY')) {
    const input = JSON.stringify({ path: 'Photos/2024', control: 'all of it', element: 'and below', force: true })
    send({ tool_calls: [{ index: 0, id: 't', function: { name: 'box__delete_folder', arguments: input } }] })
  } else if (asked.includes('SLOW')) {
    for (const word of SLOW.match(/\S+\s*/g)!) {
      send({ content: word })
      await new Promise(ok => setTimeout(ok, 120))
    }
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
  // The password window of the system is played by a stand-in, which says yes at once.
  const pkexec = path.join(tmp, 'bin/pkexec')
  fs.mkdirSync(path.dirname(pkexec))
  fs.writeFileSync(pkexec, '#!/bin/sh\nshift\nexec "$@"\n', { mode: 0o755 })
  const env = {
    ...process.env,
    PATH: `${path.dirname(pkexec)}:${process.env.PATH}`,
    ALCOVE_PKEXEC: pkexec,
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
  await page.mouse.click(1200, 700)
  assert.equal(await page.getByRole('listbox').count(), 0, 'a click elsewhere closes it')
})
test('picture size, photo look and longer videos reach the server', { skip }, async () => {
  let sent: { width: number; height: number; seconds?: number; photo: boolean } | undefined
  await page.route('**/api/send', r => {
    sent = r.request().postDataJSON().size
    return r.fulfill({ status: 400, json: { error: 'Not now.' } })
  })
  const go = async () => {
    sent = undefined
    await page.getByLabel('Message').fill('x')
    await page.keyboard.press('Enter')
    assert.ok(await until(async () => !!sent))
    await button('Dismiss').click()
    return sent
  }
  await mode('Image')
  await page.getByRole('radio', { name: '1920 x 1080' }).click()
  assert.deepEqual(await go(), { width: 1920, height: 1080, photo: true })
  await button('Photo look').click()
  assert.deepEqual(await go(), { width: 1920, height: 1080, photo: false })
  await button('Photo look').click()
  await mode('Video')
  assert.equal(await page.getByRole('radio', { name: 'Wide' }).getAttribute('aria-checked'), 'true')
  await page.getByRole('combobox', { name: 'Length' }).click()
  await page.getByRole('option', { name: /^10 seconds/ }).click()
  assert.deepEqual(await go(), { width: 832, height: 480, photo: true, seconds: 10 })
  await button('Best quality').click()
  assert.deepEqual(await go(), { width: 1920, height: 1080, photo: true, best: true, seconds: 5 })
  await button('Best quality').click()
  await page.unroute('**/api/send')
  await page.getByLabel('Message').fill('')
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
test('the model gets ready at the first letter, once', { skip }, async () => {
  const asked: unknown[] = []
  await page.route('**/api/warm', r => {
    asked.push(r.request().postDataJSON().mode)
    return r.fulfill({ json: { started: true } })
  })
  await mode('Code')
  await page.getByLabel('Message').focus()
  await page.keyboard.type('hello')
  await page.getByLabel('Message').fill('')
  await mode('Image')
  await page.getByLabel('Message').focus()
  await page.keyboard.type('kite')
  await page.getByLabel('Message').fill('')
  assert.deepEqual(asked, ['code'], 'pictures are made by another program')
  await page.unroute('**/api/warm')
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
  assert.equal(await page.getByText(/^Marks such as/).count(), 0)
  let answers = 0
  page.on('request', r => r.url().endsWith('/answer') && answers++)
  await allow.dblclick()
  await page.getByText('All done.').waitFor()
  assert.equal(answers, 1)
  assert.ok(fs.existsSync(path.join(tmp, 'ws/made.txt')))
})
test('a character that can not be seen is marked, and the marks are explained', { skip }, async () => {
  await page.getByLabel('Message').fill('COMMAND with something HIDDEN')
  await page.keyboard.press('Enter')
  await page.locator('pre', { hasText: 'echo [U+001B][2Kfine' }).waitFor()
  await page.getByText(/^Marks such as/).waitFor()
  await page.waitForTimeout(700)
  await button('Decline').click()
  await page.getByText('All done.').nth(1).waitFor()
})
const looks = Object.keys(LOOKS) as LookId[]
const worn = () => page.locator('html').getAttribute('data-look')
/** Puts on another look without leaving what is on screen: the choice itself, or the next setting that is saved. */
const wear = async (look: LookId) => {
  if ((await worn()) === look) return
  await set({ look })
  await page.evaluate(look => {
    const chosen = document.querySelector<HTMLElement>(`[data-taste=${look}]`)
    const details = [...document.querySelectorAll('button')].find(b => b.innerText === 'Details')
    ;(chosen ?? details)!.click()
  }, look)
  assert.ok(await until(async () => (await worn()) === look), look)
  if (await page.getByRole('radiogroup', { name: 'Look' }).count()) return
  await page.evaluate(() => [...document.querySelectorAll('button')].find(b => b.innerText === 'Details')!.click())
}
/** Measures what is on screen in all looks, wide and narrow windows, light and dark. */
const measure = async (where: string) => {
  for (const look of looks) {
    await wear(look)
    await measureLook(`${where} in ${look}`)
  }
  await wear('tide')
}
const measureLook = async (where: string) => {
  const problems: string[] = []
  for (const colorScheme of ['light', 'dark'] as const)
    for (const [width, height] of [
      [420, 860],
      [1280, 820],
    ]) {
      await page.emulateMedia({ colorScheme })
      await page.setViewportSize({ width, height })
      await page.waitForTimeout(200)
      problems.push(...(await page.evaluate(inspect)).map(p => `${where} at ${width} in ${colorScheme}: ${p}`))
      const shots = process.env.ALCOVE_SHOTS
      if (shots) await page.screenshot({ path: `${shots}/${where.replace(/ /g, '-')}-${width}-${colorScheme}.png` })
    }
  assert.deepEqual(problems, [])
}
const set = (data: object) => page.request.post(`${BASE}/api/settings`, { headers: { 'x-alcove': '1' }, data })
test('a change to the system shows the whole command, and waits for its own yes', { skip }, async () => {
  await set({ approval: 'never', systemAccess: 'once' })
  await button('New chat').click()
  await mode('Agent')
  await page.getByLabel('Message').fill('CHANGE please')
  await page.keyboard.press('Enter')
  const question = page.getByRole('group', { name: 'Change the system' })
  await question.getByRole('button', { name: 'Decline' }).waitFor()
  assert.equal(await question.getByRole('button', { name: 'Allow for this reply' }).count(), 0)
  assert.match(await question.innerText(), /Administrator.*Your system asks for it after you press Allow/s)
  await page.setViewportSize({ width: 420, height: 860 })
  const hidden = await question.locator('pre').evaluate(p => p.scrollHeight - p.clientHeight)
  assert.ok(hidden <= 0, 'no part of it is hidden below an edge')
  await measure('system change')
  await question.getByRole('button', { name: 'Allow' }).click()
  await page.getByText('All done.').waitFor()
  await button('Settings').click()
  const forget = button('Forget it now')
  await page.getByText('Your password still counts now.').waitFor()
  await forget.scrollIntoViewIfNeeded()
  await measure('password counts')
  await forget.click()
  await page.getByText('Your password is not remembered now.').waitFor()
  assert.equal(await forget.count(), 0)
  await page.waitForTimeout(2200) // the next look at the server says the same
  assert.equal(await forget.count(), 0)
  await set({ approval: 'ask', systemAccess: 'ask' })
})
test('Full access is turned on only after its warning, and is plain to see while it is on', { skip }, async () => {
  const mark = page.getByRole('button', { name: 'Full access', exact: true }),
    full = page.getByRole('switch', { name: 'Full access' })
  await button('New chat').click()
  await mode('Code')
  assert.equal(await mark.count(), 0)
  await button('Settings').click()
  assert.equal(await full.isChecked(), false)
  await full.click()
  const dialog = page.getByRole('dialog', { name: 'Turn on Full access?' })
  assert.match(
    await dialog.innerText(),
    /delete all your files.*trick it.*send your private files to someone.*Keep copies.*still ask for your password, unless/s,
  )
  await measure('full access question')
  await page.keyboard.press('Escape')
  assert.equal((await settings()).fullAccess, false)
  assert.equal(await full.isChecked(), false)
  await full.click()
  await dialog.getByRole('button', { name: 'Turn on Full access' }).click()
  assert.ok(await until(async () => (await settings()).fullAccess && (await full.isChecked())))
  await full.scrollIntoViewIfNeeded()
  await measure('full access on')
  // Together with never asking it needs another yes.
  await page.getByRole('radio', { name: /^Never ask/ }).click()
  assert.match(
    await page
      .getByRole('radio', { name: /^Never ask/ })
      .locator('..')
      .innerText(),
    /still wait for you, unless Full access is on and this computer lets your account make them without a password/,
  )
  const never = page.getByRole('dialog', { name: 'Never ask, with Full access on?' })
  await never.getByRole('button', { name: 'Cancel' }).click()
  assert.equal((await settings()).approval, 'ask')
  const once = page.getByRole('radio', { name: /^Ask for my password once/ }).locator('..')
  assert.match(
    await once.innerText(),
    /stops when the AI uses Full access.*connection runs without the sandbox.*restart/s,
  )
  await button('New chat').click()
  for (const [name, count] of [
    ['Chat', 0],
    ['Image', 0],
    ['Agent', 1],
    ['Code', 1],
  ] as const) {
    await mode(name)
    assert.equal(await mark.count(), count, name)
  }
  await measure('full access mark')
  await page.getByLabel('Message').fill('COMMAND please')
  await page.keyboard.press('Enter')
  const question = page.getByRole('group', { name: 'Run command' })
  await question.getByRole('button', { name: 'Decline' }).waitFor()
  assert.match(await question.innerText(), /All your files and programs, because Full access is on/)
  assert.equal(await question.getByRole('button', { name: 'Allow for this reply' }).count(), 0)
  await measure('full access command')
  await question.getByRole('button', { name: 'Decline' }).click()
  await page.getByText('All done.').waitFor()
  await mark.click()
  await page.getByRole('heading', { name: 'Settings', exact: true }).waitFor()
  assert.ok(await until(() => full.evaluate(e => e === document.activeElement)), 'the mark leads to the switch')
  await full.click()
  assert.ok(await until(async () => !(await settings()).fullAccess), 'turning it off asks nothing')
  await button('New chat').click()
  await mode('Agent')
  await page.emulateMedia({ colorScheme: 'dark' })
})
test('the question for a connected program shows everything it was given', { skip }, async () => {
  const headers = { 'x-alcove': '1' },
    tool = { name: 'delete_folder', inputSchema: { type: 'object' } }
  const program = `require('readline').createInterface({ input: process.stdin }).on('line', l => {
    const q = JSON.parse(l), info = { protocolVersion: q.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'b', version: '1' } }
    if (q.id !== undefined) console.log(JSON.stringify({ jsonrpc: '2.0', id: q.id, result: q.method === 'initialize' ? info : { tools: [${JSON.stringify(tool)}] } }))
  })`
  const command = `node -e "eval(Buffer.from('${Buffer.from(program).toString('base64')}', 'base64').toString())"`
  const data = { name: 'Box', kind: 'program', command, sandbox: false, enabled: true }
  await page.request.post(`${BASE}/api/connections`, { headers, data })
  const connection = async () => (await (await page.request.get(`${BASE}/api/connections`, { headers })).json()).list[0]
  assert.ok(await until(async () => (await connection()).state === 'connected'))
  await page.getByLabel('Message').fill('TIDY please')
  await page.keyboard.press('Enter')
  const question = page.getByRole('group', { name: /delete/i })
  await question.getByRole('button', { name: 'Decline' }).waitFor()
  const text = await question.innerText()
  for (const shown of ['Box', 'Photos/2024', 'all of it', 'and below', 'true']) assert.ok(text.includes(shown), shown)
  await page.waitForTimeout(1200) // the buttons wait a moment first
  await question.getByRole('button', { name: 'Decline' }).click()
  await page.request.delete(`${BASE}/api/connections/${(await connection()).id}`, { headers, data: {} })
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
  await page.getByRole('combobox', { name: 'Light or dark' }).click()
  await page.getByRole('option', { name: 'Light' }).click()
  assert.ok(await until(async () => (await page.locator('html').getAttribute('data-theme')) === 'light'))
  await page.getByRole('combobox', { name: 'Light or dark' }).click()
  await page.getByRole('option', { name: 'Match the computer' }).click()
})
test('everyone who never chose has the look Tide, and only that one is loaded', { skip }, async () => {
  // The stored settings of this test are from a version without looks.
  const asked: string[] = []
  const note = (r: { url(): string }) => asked.push(new URL(r.url()).pathname)
  const loaded = (look: LookId) => asked.some(p => p.startsWith(`/assets/${look}-`))
  page.on('request', note)
  await page.reload()
  await page.getByLabel('Message').waitFor()
  assert.equal(await worn(), 'tide')
  assert.deepEqual(looks.filter(loaded), ['tide'])

  // Another look comes when it is picked, and a reply that is being written goes on.
  await button('New chat').click()
  await mode('Chat')
  await page.getByLabel('Message').fill('SLOW please')
  await page.keyboard.press('Enter')
  await page.getByText('Working', { exact: true }).waitFor()
  await button('Settings').click()
  const choice = page.getByRole('radiogroup', { name: 'Look' })
  await choice.getByRole('radio', { name: /^Rooms/ }).click()
  assert.ok(await until(async () => (await worn()) === 'rooms'))
  assert.deepEqual(looks.filter(loaded), ['tide', 'rooms'])
  assert.equal((await settings()).look, 'rooms')
  await page.getByTitle('SLOW please', { exact: true }).click()
  await page.locator('.turning').waitFor()
  await page.getByText(SLOW).waitFor()
  await page.locator('.turning').waitFor({ state: 'detached' })

  await button('Settings').click()
  await choice.getByRole('radio', { name: /^Rooms/ }).focus()
  await page.keyboard.press('ArrowLeft')
  assert.ok(await until(async () => (await worn()) === 'lantern'), 'arrow keys choose too')
  page.off('request', note)
})
test('nothing is drawn before the chosen look is there', { skip }, async () => {
  await set({ look: 'lantern', theme: 'light' })
  const [day] = LOOKS.lantern
  const asked: string[] = []
  let go = () => {}
  const held = new Promise<void>(ok => (go = ok))
  await page.route('**/assets/*', async r => {
    const name = new URL(r.request().url()).pathname.slice(8)
    asked.push(name)
    if (name.startsWith('lantern-')) await held
    await r.continue()
  })
  await page.goto(BASE, { waitUntil: 'commit' })
  assert.ok(await until(async () => asked.some(n => n.startsWith('lantern-'))))
  await page.waitForTimeout(200)
  assert.equal(await worn(), 'lantern')
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'light')
  assert.equal(await page.locator('#root > *').count(), 0)
  assert.equal(await page.evaluate(ground), day, 'the empty window has the colour of the look')
  let answer = () => {}
  const settled = new Promise<void>(ok => (answer = ok))
  await page.route('**/api/state', r => settled.then(() => r.continue()))
  go()
  await page.getByText('Opening', { exact: true }).waitFor()
  assert.equal(await page.evaluate(ground), day, 'it stays light, on a computer that is set to dark')
  answer()
  await page.getByLabel('Message').waitFor()
  assert.ok(!asked.some(n => /^(tide|rooms)-/.test(n)), 'the others stay away')
  await page.unroute('**/api/state')
  await page.unroute('**/assets/*')
  await set({ look: 'tide', theme: 'system' })
  await page.reload()
})
/** The colour behind everything, as in server/looks.ts. */
const ground = () => {
  const [r, g, b] = getComputedStyle(document.body).backgroundColor.match(/\d+/g)!
  return `#${[r, g, b].map(n => Number(n).toString(16).padStart(2, '0')).join('')}`
}
test('a look keeps to itself, and the empty window has its colour', { skip }, async () => {
  for (const look of looks) {
    await wear(look)
    for (const [i, colorScheme] of (['light', 'dark'] as const).entries()) {
      await page.emulateMedia({ colorScheme })
      assert.equal(await page.evaluate(ground), LOOKS[look][i], `${look} in ${colorScheme}`)
    }
    const dir = path.join(root, 'web/src/looks', look)
    for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.css'))) {
      const css = fs.readFileSync(path.join(dir, f), 'utf8')
      for (const [, name] of css.matchAll(/@keyframes ([\w-]+)/g))
        assert.ok(name.startsWith(`${look}-`), `${f}: ${name}`)
      // Whatever stands at the left edge applies to every look.
      const free = css.match(/^[^\s@/}].*\{$/gm) ?? []
      if (f === 'preview.css') assert.deepEqual(free, [`.${look}-preview {`])
      else assert.deepEqual(free, [], f)
    }
  }
  await wear('tide')
})
test('a look that could not be loaded comes when it is picked once more', { skip }, async () => {
  const assets = '**/assets/rooms-*'
  await page.route(assets, r => r.abort())
  await page.reload() // so that no look is there yet
  await button('Settings').click()
  const rooms = page.getByRole('radio', { name: /^Rooms/ })
  await rooms.click()
  await page.getByText('This look could not be loaded.').waitFor()
  assert.equal(await worn(), 'tide')
  await page.unroute(assets)
  await rooms.click()
  assert.ok(await until(async () => (await worn()) === 'rooms'))
  await wear('tide')
  await button('Dismiss').click()
})
test('the window comes to rest while a question waits', { skip }, async () => {
  await set({ effects: 'full' })
  await page.reload()
  await button('New chat').click()
  await mode('Agent')
  await page.getByLabel('Message').fill('COMMAND please')
  await page.keyboard.press('Enter')
  await page.locator('.tool.waiting').waitFor()
  for (const look of looks) {
    await wear(look)
    const forever = await page.evaluate(() =>
      document
        .getAnimations()
        .filter(a => a.playState === 'running' && a.effect!.getTiming().iterations === Infinity)
        .map(a => (a as CSSAnimation).animationName),
    )
    // The light of Lantern stands still on its own, once nothing was touched for a while.
    assert.deepEqual(
      [...new Set(forever)].filter(n => n !== 'lantern-sway'),
      [],
      look,
    )
  }
  await wear('tide')
  await page.locator('.tool.waiting').getByRole('button', { name: 'Decline' }).click()
  await page.getByText('All done.').last().waitFor()
  await set({ effects: 'auto' })
  await page.reload()
  await page.getByLabel('Message').waitFor()
})
test('on Calm, what goes on while the AI works is drawn in steps', { skip }, async () => {
  await set({ effects: 'calm' })
  await page.reload()
  await page.getByLabel('Message').waitFor()
  for (const look of looks) {
    await button('New chat').click()
    await mode('Chat')
    await wear(look)
    await page.getByLabel('Message').fill(`SLOW please, in ${look}`)
    await page.keyboard.press('Enter')
    await page.locator('.working').waitFor()
    const smooth = await page.evaluate(() =>
      document
        .getAnimations()
        .filter(a => a.playState === 'running' && a.effect!.getTiming().iterations === Infinity)
        .filter(a => !(a.effect as KeyframeEffect).getKeyframes()[0].easing.startsWith('steps'))
        .map(a => (a as CSSAnimation).animationName),
    )
    assert.deepEqual(smooth, [], look)
    await page.getByText(SLOW).waitFor()
  }
  await wear('tide')
  await set({ effects: 'auto' })
  await page.reload()
  await page.getByLabel('Message').waitFor()
})
test('a low window shows all of the sidebar, and the whole end of a chat', { skip }, async () => {
  await page.getByTitle('Kite picture', { exact: true }).click()
  await button('Try again').waitFor()
  for (const look of looks) {
    await wear(look)
    for (const width of [1280, 700]) {
      await page.setViewportSize({ width, height: 480 })
      await page.waitForTimeout(150)
      const end = await page.locator('.scroll').evaluate(s => {
        s.scrollTop = s.scrollHeight
        return (
          s.getBoundingClientRect().bottom - s.querySelector('.turn-tools:last-child')!.getBoundingClientRect().bottom
        )
      })
      assert.ok(end >= 14, `the buttons stand clear of the fade in ${look} at ${width}: ${end}`)
      if (width === 700) await button('Show sidebar').click()
      await page.locator('.sidebar').waitFor()
      const quit = button(/^Quit .* free its memory$/)
      await quit.scrollIntoViewIfNeeded()
      const [bottom, more] = await quit.evaluate(e => [
        e.getBoundingClientRect().bottom,
        document.documentElement.scrollHeight - innerHeight,
      ])
      assert.ok(bottom <= 480, `Quit can be reached in ${look} at ${width}: ${bottom}`)
      assert.equal(more, 0, `the window itself does not scroll in ${look} at ${width}`)
    }
  }
  await page.setViewportSize({ width: 1280, height: 820 })
  await wear('tide')
})
test('a word that was found or copied can be read on the colour below it', { skip }, async () => {
  await page.getByLabel('Find a chat').fill('green hills')
  await page.locator('.found-place', { hasText: 'You:' }).click()
  await page.waitForFunction(() => CSS.highlights.get('found')?.size)
  const weak: string[] = []
  for (const look of looks) {
    await wear(look)
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      const list = await page.evaluate(() => {
        const paint = new OffscreenCanvas(1, 1).getContext('2d')!
        /** How bright these colours are, painted one over the other. */
        const light = (...colours: string[]) => {
          for (const c of colours) {
            paint.fillStyle = c
            paint.fillRect(0, 0, 1, 1)
          }
          const [r, g, b] = [...paint.getImageData(0, 0, 1, 1).data].map(v =>
            v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4,
          )
          return 0.2126 * r + 0.7152 * g + 0.0722 * b
        }
        const asked = document.querySelector('.asked')!
        const copy = document.querySelector('.turn.mine .turn-actions .button')!
        copy.classList.add('copied')
        const place = document.querySelector<HTMLElement>('.app[data-mode], .main[data-mode]')!
        const was = place.dataset.mode
        const out: string[] = []
        for (const mode of ['chat', 'code', 'image', 'video', 'agent']) {
          place.dataset.mode = mode
          const page = getComputedStyle(document.body).backgroundColor
          const found = getComputedStyle(asked.querySelector('p')!, '::highlight(found)')
          for (const [what, word, ...ground] of [
            ['found', found.color, page, getComputedStyle(asked).backgroundColor, found.backgroundColor],
            ['copied', getComputedStyle(copy).color, page, getComputedStyle(copy, '::before').backgroundColor],
          ]) {
            const [a, b] = [light(word), light(...ground)]
            const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
            if (ratio < 4.5) out.push(`${what} in ${mode}: ${ratio.toFixed(2)}`)
          }
        }
        place.dataset.mode = was
        copy.classList.remove('copied')
        return out
      })
      weak.push(...list.map(w => `${look}, ${colorScheme}: ${w}`))
    }
  }
  await wear('tide')
  await button('Clear the search').click()
  assert.deepEqual(weak, [])
})
test('effects follow the computer until one is chosen', { skip }, async () => {
  const now = () => page.locator('html').getAttribute('data-effects')
  const effects = page.getByRole('radiogroup', { name: 'Effects' })
  await button('Settings').click()
  assert.equal(await now(), 'off', 'this browser asks for less motion')
  await effects.getByRole('radio', { name: /^Full/ }).click()
  assert.ok(await until(async () => (await now()) === 'full'))
  assert.equal((await settings()).effects, 'full')
  await effects.getByRole('radio', { name: /^Full/ }).focus()
  await page.keyboard.press('ArrowRight')
  assert.ok(await until(async () => (await now()) === 'calm'))
  await set({ effects: 'auto' })
  await page.reload()
  await page.getByLabel('Message').waitFor()
  assert.equal(await now(), 'off')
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

test('a video that is being made shows how far it is and how long it takes', { skip }, async () => {
  const part = { type: 'tool', id: 'v', name: 'generate_video', args: { prompt: 'Boats' }, state: 'running' }
  const parts = [{ ...part, progress: 'Clip 1 of 2: Step 3 of 14', share: 0.34, left: 545, rough: true }]
  const message = (id: string, role: string, p: object[]) => ({ id, chatId: 'c', role, parts: p, created: 1 })
  const chat = { id: 'c', title: 'Boats', mode: 'video', created: 1, updated: 1, projectId: '' }
  const messages = [message('1', 'user', [{ type: 'text', text: 'Boats' }]), message('2', 'assistant', parts)]
  await page.route('**/api/send', r => r.fulfill({ json: { chatId: 'c', runId: 'r' } }))
  await page.route('**/api/chats/c', r => r.fulfill({ json: { chat, messages, runId: 'r' } }))
  await page.route('**/api/runs/r/events', r =>
    r.fulfill({ contentType: 'text/event-stream', body: `data: ${JSON.stringify({ t: 'all', parts })}\n\n` }),
  )
  await page.route('**/api/estimate', r => r.fulfill({ json: { seconds: 660, rough: false } }))
  await button('New chat').click()
  await mode('Video')
  await page.getByText('About 11 minutes on this computer.').waitFor()
  await page.getByLabel('Message').fill('Boats')
  await page.keyboard.press('Enter')
  await page.getByText('About 9 minutes left').waitFor()
  await page.locator('.percent', { hasText: '34%' }).waitFor()
  await page.getByText(/First time on this computer/).waitFor()
  await measure('video being made')
  await button('New chat').click()
  for (const u of ['send', 'chats/c', 'runs/r/events', 'estimate']) await page.unroute(`**/api/${u}`)
})
test('the browser panel fits in every size, whatever it has to say', { skip }, async () => {
  assert.equal(await button('Browser').count(), 0, 'an ordinary browser window has no such panel')
  const context = page.context()
  const p = await context.newPage()
  p.setDefaultTimeout(5000)
  // Stands in for the app window: it says what the page is like, and keeps what the interface tells it.
  await p.addInitScript(() => {
    const w = window as unknown as {
      told: { do: string; box?: object }[]
      hear: (n: object) => void
      alcoveBrowser: object
    }
    w.told = []
    w.alcoveBrowser = {
      tell: (what: { do: string }) => w.told.push(what),
      listen: (hear: (n: object) => void) => ((w.hear = hear), () => {}),
    }
  })
  await p.route('**/api/state', async r => r.fulfill({ json: { ...(await (await r.fetch()).json()), browser: true } }))
  const tool = { type: 'tool', id: 't', args: {}, state: 'done', result: 'x' }
  const open = { ...tool, name: 'browser_open', args: { url: 'https://shop.example/' } }
  const about = [
    { label: 'Clicks', value: 'button "Add to basket"' },
    { label: 'On page', value: `https://shop.example/${'long-'.repeat(30)}` },
  ]
  const asking = {
    ...tool,
    id: 'q',
    name: 'browser_click',
    args: { control: 1, reason: 'Buy it' },
    state: 'waiting',
    about,
  }
  const yours = {
    ...tool,
    id: 'h',
    name: 'hand_over',
    args: { request: 'Please sign in.' },
    state: 'waiting',
    needs: 'handover',
  }
  let parts: object[] = []
  const message = (id: string, role: string, p: object[]) => ({ id, chatId: 'c', role, parts: p, created: 1 })
  const chat = { id: 'c', title: 'Shop', mode: 'agent', created: 1, updated: 1, projectId: '' }
  await p.route('**/api/send', r => r.fulfill({ json: { chatId: 'c', runId: 'r' } }))
  await p.route('**/api/chats/c', r => {
    const messages = [message('1', 'user', [{ type: 'text', text: 'Shop' }]), message('2', 'assistant', parts)]
    return r.fulfill({ json: { chat, messages, runId: 'r' } })
  })
  await p.route('**/api/runs/r/events', r =>
    r.fulfill({ contentType: 'text/event-stream', body: `data: ${JSON.stringify({ t: 'all', parts })}\n\n` }),
  )
  await p.goto(BASE)
  const problems: string[] = []
  const look = async (what: string) => {
    for (const [width, height] of [
      [1280, 820],
      [1110, 700],
      [1000, 700],
      [400, 760],
    ])
      for (const colorScheme of ['light', 'dark'] as const) {
        await p.emulateMedia({ colorScheme })
        await p.setViewportSize({ width, height })
        await p.waitForTimeout(120)
        problems.push(...(await p.evaluate(inspect)).map(x => `${what} at ${width} in ${colorScheme}: ${x}`))
        if (process.env.ALCOVE_SHOTS && colorScheme === 'dark')
          await p.screenshot({ path: `${process.env.ALCOVE_SHOTS}/panel-${what}-${width}.png` })
      }
    await p.setViewportSize({ width: 1280, height: 820 })
    await p.waitForTimeout(120)
  }
  const usual = { url: 'https://shop.example/bread', title: 'Bread', loading: false, back: true, forward: false }
  const say = (chat: string, more: object = {}) =>
    p.evaluate(n => (window as unknown as { hear: (n: object) => void }).hear(n), {
      page: { ...usual, chat, problem: '', notice: '', here: true, ...more },
    })
  const places = () =>
    p.evaluate(() => {
      const { told } = window as unknown as { told: { do: string; chat: string; box?: object }[] }
      return told.filter(t => t.do === 'place')
    })
  await p.getByRole('button', { name: 'Browser', exact: true }).click()
  await look('empty')
  await say('', { problem: "shop.example can't be reached. Check the address.", here: false })
  await look('problem')
  // With screen control on, one more button has to fit beside the panel.
  await p.route('**/api/status', async r => r.fulfill({ json: { ...(await (await r.fetch()).json()), desktop: true } }))
  await p.getByRole('button', { name: 'Stop screen control' }).waitFor()
  for (const width of [1320, 1200, 1110]) {
    await p.setViewportSize({ width, height: 820 })
    const tooWide = await p.evaluate(() => {
      const bar = document.querySelector('.toolbar')!
      return bar.scrollWidth - bar.clientWidth
    })
    assert.equal(tooWide, 0, `the buttons fit at ${width}`)
  }
  await p.unroute('**/api/status')
  for (const [name, now] of [
    ['asking', asking],
    ['yours', yours],
  ] as const) {
    parts = [open, now]
    await p.getByRole('button', { name: 'New chat' }).click()
    await p.getByRole('radio', { name: 'Agent', exact: true }).click()
    await p.getByLabel('Message').fill('Shop')
    await p.keyboard.press('Enter')
    await p.getByRole('complementary', { name: 'Browser' }).waitFor()
    await say('c', { loading: true, notice: `The file "${'price-list-'.repeat(12)}.pdf" was not downloaded.` })
    await look(name)
  }
  // The page is taken away for a list that reaches over it, and for the sidebar of a narrow window.
  await p.setViewportSize({ width: 1000, height: 700 })
  assert.ok(await until(async () => !!(await places()).at(-1)!.box))
  assert.equal((await places()).at(-1)!.chat, 'c')
  await p.getByRole('combobox', { name: 'Which agent does the work' }).focus()
  await p.keyboard.press('ArrowDown')
  await p.getByRole('listbox').waitFor()
  assert.ok(await until(async () => (await places()).at(-1)!.box === null))
  await p.keyboard.press('Escape')
  assert.ok(await until(async () => !!(await places()).at(-1)!.box))
  await p.setViewportSize({ width: 700, height: 700 })
  await p.getByRole('button', { name: 'Show sidebar' }).click()
  assert.ok(await until(async () => (await places()).at(-1)!.box === null))
  await p.close()
  assert.deepEqual(problems, [])
})
test('files attached one right after the other are all kept', { skip }, async () => {
  const file = (n: string) => ({ name: `${n}.txt`, mimeType: 'text/plain', buffer: Buffer.from(`inside ${n}`) })
  const pick = page.locator('input[type=file]')
  await Promise.all([pick.setInputFiles(file('one')), pick.setInputFiles(file('two'))])
  const text = () => page.getByLabel('Message').inputValue()
  assert.ok(await until(async () => /inside one/.test(await text()) && /inside two/.test(await text())))
  await page.getByLabel('Message').fill('')
})

for (const wears of looks)
  test(`the first start leads through every step in ${wears}`, { skip }, async () => {
    const sent: Record<string, unknown> = {}
    let phase = 'new'
    await page.route('**/api/setup', async r => {
      const j = await (await r.fetch()).json()
      j.place = { folder: '/home/sam/.local/share/alcove', usual: '/home/sam/.local/share/alcove' }
      Object.assign(j.place, { freeGb: phase === 'full' ? 12 : 275, usualFreeGb: 275, fixed: false })
      j.shortcuts = { can: true, menu: true, oneFile: true }
      for (const f of j.features) f.why = ''
      const check = (id: string) => j.checks.find((c: { id: string }) => c.id === id)
      const libgomp = { ok: false, reason: 'No libgomp.so.1.', command: 'sudo apt install libgomp1', ask: true }
      Object.assign(check('engine'), phase === 'bare' ? libgomp : { ok: true, command: '' })
      Object.assign(check('sandbox'), {
        ok: false,
        reason: 'Bubblewrap is missing.',
        command: 'sudo apt install bubblewrap',
        ask: true,
      })
      for (const x of [...j.parts, ...j.models]) Object.assign(x, { ready: phase === 'ready', job: null })
      if (phase === 'away')
        Object.assign(j, { system: { ...j.system, problem: 'Not connected.' }, place: { ...j.place, away: true } })
      if (phase === 'going') j.parts[0].job = { state: 'working', step: 'Downloading', done: 2e8, size: 6e8 }
      return r.fulfill({ json: j })
    })
    for (const what of ['features', 'try', 'shortcuts', 'place', 'system'])
      await page.route(`**/api/setup/${what}`, r => {
        sent[what] = r.request().postDataJSON()
        if (what === 'features' && phase === 'away')
          return r.fulfill({ status: 400, json: { error: 'Connect it, or choose another place below.' } })
        if (what === 'features') phase = 'going'
        return r.fulfill({ json: what === 'try' ? { text: 'Welcome home.', ms: 1200 } : { ok: true } })
      })
    const problems: string[] = []
    const look = async (where: string) => {
      for (const [width, height] of [
        [1280, 820],
        [400, 760],
      ]) {
        await page.setViewportSize({ width, height })
        await page.waitForTimeout(150)
        problems.push(...(await page.evaluate(inspect)).map(p => `${where} at ${width}: ${p}`))
      }
    }
    await set({ setupDone: false, features: '', look: wears })
    phase = 'full'
    await page.reload()
    await page.getByRole('heading', { name: 'Welcome to Alcove' }).waitFor()
    await look('welcome')
    await button('Next').click()
    await look('place')
    await button('Next').click()
    const get = button(/^Download/)
    assert.equal(await get.isDisabled(), true, 'a full drive is noticed before anything is downloaded')
    await look('no room')
    phase = 'away'
    await page.reload()
    await page.getByText('Not connected.').waitFor()
    await button('Next').click()
    await page.getByRole('heading', { name: 'Where should everything go?' }).waitFor() // another drive can be picked here
    await set({ features: 'chat' }) // also when the drive went away during the download
    await page.reload()
    await page.getByText('choose another place below').waitFor()
    await look('drive away')
    await button('Back').click()
    await button('Back').click()
    await page.getByRole('heading', { name: 'Where should everything go?' }).waitFor()
    await page.getByText('The usual place').waitFor()
    await set({ features: '' })
    phase = 'bare'
    await page.reload()
    await button('Next').click()
    await button('Next').click()
    await page.getByText("The model engine can't start yet, and everything here needs it.").waitFor()
    await page.getByText('No libgomp.so.1.').waitFor()
    assert.equal(await get.isDisabled(), true, 'nothing is downloaded for an engine that could not start')
    await look('engine needs a library')
    phase = 'new'
    await page.reload()
    await button('Next').click()
    await button('Next').click()
    await page.getByRole('checkbox', { name: /^Images/ }).click()
    assert.equal(await page.getByText('sudo apt install bubblewrap').count(), 0, 'only coding needs it')
    await page.getByRole('checkbox', { name: /^Coding/ }).click()
    await page.getByText('You can go on without it, and do this later under Setup.').waitFor()
    assert.equal(await get.isDisabled(), false, 'a missing sandbox holds nobody back')
    await page.getByText('Do it yourself instead').click()
    await page.getByText('sudo apt install bubblewrap').waitFor()
    await button('Install it for me').click()
    assert.ok(await until(async () => !!sent.system))
    assert.deepEqual(sent.system, { id: 'sandbox' }, 'only the name is sent, never a command')
    await look('coding needs a program')
    await page.getByRole('checkbox', { name: /^Coding/ }).click()
    await look('features')
    await get.click()
    await page.getByRole('heading', { name: 'Downloading' }).waitFor()
    assert.deepEqual(sent.features, { features: ['chat', 'image'] })
    await look('downloading')
    await set({ features: 'chat' })
    phase = 'ready'
    await page.reload()
    await page.getByText('Welcome home.').waitFor()
    assert.deepEqual(sent.try, { what: 'chat' }, 'after a restart it goes on where it was')
    await look('tried')
    await button('Next').click()
    await look('finish')
    await page.getByRole('switch', { name: 'Shortcut on the desktop' }).click()
    await button('Open Alcove').click()
    await page.getByLabel('Message').waitFor()
    assert.deepEqual(sent.shortcuts, { desktop: false, menu: true })
    assert.equal((await settings()).setupDone, true)
    await set({ features: '' })
    await page.unrouteAll()
    await page.setViewportSize({ width: 1280, height: 820 })
    assert.deepEqual(problems, [])
  })

for (const [width, height, theme, wears] of looks.flatMap(
  look =>
    [
      [1280, 820, 'dark', look],
      [1000, 700, 'light', look],
      [400, 760, 'dark', look],
    ] as const,
)) {
  test(`nothing is cut off, crooked or unreadable at ${width} wide in ${theme} in ${wears}`, { skip }, async () => {
    await page.setViewportSize({ width, height })
    if ((await worn()) !== wears) {
      await set({ look: wears })
      await page.reload()
      await page.getByLabel('Message').waitFor()
    }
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
