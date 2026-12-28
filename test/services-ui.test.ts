// The interface for models of other services and for connections: adding them, and saying where a chat goes.
// Needs a built interface (npm run build) and Chrome or Chromium.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alcove-services-'))
const PORT = 17349
const KEY = 'sk-test-0123456789'
let app: ChildProcess, service: http.Server, browser: Browser, page: Page
let url = ''
const faults: string[] = []
/** An address that only answers when the test says so. */
let release = () => {}
const released = new Promise<void>(ok => (release = ok))
const zoo = () => {
  const securitySchemes = { k: { type: 'apiKey', in: 'header', name: 'x-zoo-key' } }
  const paths = Object.fromEntries(['a', 'b', 'c'].map(n => [`/${n}`, { get: { operationId: `get_${n}` } }]))
  const api = { openapi: '3.0.0', info: { title: 'Zoo API' }, components: { securitySchemes }, paths }
  return { ...api, servers: [{ url }], security: [{ k: [] }] }
}
const keys: unknown[] = []

before(async () => {
  if (skip) return
  service = http.createServer(async (req, res) => {
    keys.push(req.headers.authorization)
    for await (const _ of req);
    if (req.url === '/v1/mcp') return void res.writeHead(403).end()
    if (req.url === '/api.json') return void res.end(JSON.stringify(zoo()))
    if (req.url === '/slow.json') {
      await released
      return void res.end(JSON.stringify({ ...zoo(), info: { title: 'Slowpoke' } }))
    }
    if (req.method === 'GET') {
      if (req.headers.authorization !== `Bearer ${KEY}`) return void res.writeHead(401).end('{}')
      const many = Array.from({ length: 30 }, (_, i) => ({ id: `acme/extra-${i}`, context_length: 32000 }))
      const sees = { id: 'acme/big', name: 'Acme Big', context_length: 200000, input_modalities: ['text', 'image'] }
      res.writeHead(200, { 'content-type': 'application/json' })
      return void res.end(JSON.stringify({ data: [sees, { id: 'acme-small' }, ...many] }))
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'From afar.' } }], usage: { prompt_tokens: 9, completion_tokens: 3 } })}\n\ndata: [DONE]\n\n`,
    )
  })
  await new Promise<void>(ok => service.listen(0, '127.0.0.1', ok))
  url = `http://127.0.0.1:${(service.address() as AddressInfo).port}/v1`
  for (const d of ['data', 'models/chat/a', 'bin']) fs.mkdirSync(path.join(tmp, d), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'models/chat/a/Small-4B-Q4.gguf'), 'x')
  fs.writeFileSync(path.join(tmp, 'data/settings.json'), JSON.stringify({ externalUrl: url, setupDone: true }))
  fs.writeFileSync(path.join(tmp, 'bin/codex'), '#!/bin/sh\n', { mode: 0o755 }) // only to be listed
  // As if the stand-in were on the internet, which a test can't have.
  const models = [{ id: 'far', name: 'Far Model', vision: false, context: 64000 }]
  const stored = { id: 'p1', name: 'Faraway', url, key: KEY, where: 'cloud', models }
  fs.writeFileSync(path.join(tmp, 'data/providers.json'), JSON.stringify([stored]))
  app = spawn('node', ['server/index.ts'], {
    cwd: root,
    env: {
      ...process.env,
      PATH: `${path.join(tmp, 'bin')}:${process.env.PATH}`,
      ALCOVE_HOME: path.join(tmp, 'home'),
      ALCOVE_DATA: path.join(tmp, 'data'),
      ALCOVE_WORKSPACE: path.join(tmp, 'ws'),
      ALCOVE_MODELS: path.join(tmp, 'models'),
      ALCOVE_PORT: String(PORT),
      ALCOVE_DIST: dist,
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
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
  service?.close()
  service?.closeAllConnections()
  if (app && app.exitCode === null && app.signalCode === null)
    await new Promise(ok => {
      app.once('exit', ok)
      app.kill()
    })
  fs.rmSync(tmp, { recursive: true, force: true })
})
const button = (name: string | RegExp) => page.getByRole('button', { name })
const model = () => page.getByRole('combobox', { name: 'Language model' })
/** Measures the screen in a wide and a narrow window, and keeps pictures of it when asked to. */
const look = async (where: string) => {
  const problems: string[] = []
  for (const [width, height, colorScheme] of [
    [1280, 820, 'dark'],
    [400, 760, 'light'],
  ] as const) {
    await page.setViewportSize({ width, height })
    await page.emulateMedia({ colorScheme })
    await page.waitForTimeout(200)
    problems.push(...(await page.evaluate(inspect)).map(p => `${where} at ${width}: ${p}`))
    if (process.env.ALCOVE_SHOTS) await page.screenshot({ path: `${process.env.ALCOVE_SHOTS}/${where}-${width}.png` })
  }
  await page.setViewportSize({ width: 1280, height: 820 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.waitForTimeout(200)
  assert.deepEqual(problems, [])
}

test('a service is added with its key, and its models are ticked', { skip }, async () => {
  await button('Models').first().click()
  await page.getByRole('heading', { name: 'Models from other services' }).scrollIntoViewIfNeeded()
  await look('services')
  await button('Add a service').click()
  assert.equal(await page.getByLabel('Name', { exact: true }).count(), 0, 'first a service is chosen')
  await page.getByRole('combobox', { name: 'Service' }).click()
  await page.getByRole('option', { name: 'OpenRouter' }).click()
  assert.equal(await page.getByLabel('Address').inputValue(), 'https://openrouter.ai/api/v1')
  await page.getByRole('combobox', { name: 'Service' }).click()
  await page.getByRole('option', { name: /^Another service/ }).click()
  await page.getByLabel('Name', { exact: true }).fill('Acme')
  await page.getByLabel('Address').fill('http://192.168.77.5/v1')
  await page.getByText('This address is not encrypted').waitFor()
  await page.getByLabel('Address').fill(url)
  await page.getByLabel('Key', { exact: true }).fill('wrong')
  await button('Show its models').click()
  await page.getByText('Acme did not accept the key').waitFor()
  await look('wrong-key')
  await page.getByLabel('Key', { exact: true }).fill(KEY)
  await button('Show its models').click()
  await page.getByRole('switch', { name: /^Acme Big/ }).check()
  await page.getByRole('switch', { name: /^acme-small/ }).check()
  await button('Sees pictures').click()
  await page.getByRole('spinbutton').fill('16000')
  await page.getByLabel('Name of a model').fill('hidden-model')
  await page.keyboard.press('Enter')
  await page.getByText('Models to use, 3 picked').scrollIntoViewIfNeeded()
  await look('models')
  await page.getByLabel('Search its models').fill('extra-2 acme')
  assert.equal(await page.getByRole('switch').count(), 11)
  await button('Save').click()
  await page.getByText('On this computer. Acme Big, acme-small, hidden-model').waitFor()
  const state = await (
    await page.request.get(`http://127.0.0.1:${PORT}/api/state`, { headers: { 'x-alcove': '1' } })
  ).json()
  const acme = state.cloud.filter((m: { provider: string }) => m.provider === 'Acme')
  assert.deepEqual(
    acme.map((m: { name: string; vision: boolean; context: number }) => [m.name, m.vision, m.context]),
    [
      ['Acme Big', true, 200000],
      ['acme-small', true, 16000],
      ['hidden-model', false, 128000],
    ],
  )
})
test('changing a service keeps its key', { skip }, async () => {
  const row = page.locator('.item', { hasText: 'Acme Big, acme-small' })
  await row.getByRole('button', { name: 'Change' }).click()
  await page.getByRole('switch', { name: /^acme-small/ }).uncheck()
  assert.equal(await page.getByLabel('Key', { exact: true }).inputValue(), '')
  await button('Save').click()
  await page.getByText('On this computer. Acme Big, hidden-model').waitFor()
  assert.equal(keys.at(-1), `Bearer ${KEY}`)
})
test('the prompt box says where a chat goes', { skip }, async () => {
  await button('New chat').click()
  const note = page.getByText('This chat, and the files and tool results it uses, are sent to Faraway.')
  await page.getByText('Everything runs on this computer').waitFor()
  await model().click()
  await look('model-list')
  if (!(await page.getByRole('listbox').count())) await model().click()
  assert.match(await page.getByRole('option', { name: /^Far Model/ }).innerText(), /cloud\s+Faraway/)
  assert.doesNotMatch(await page.getByRole('option', { name: /^Acme Big/ }).innerText(), /cloud/)
  await page.getByRole('option', { name: /^Far Model/ }).click()
  await note.waitFor()
  assert.equal(await page.getByText('Everything runs on this computer').count(), 0)
  await look('cloud-picked')
  await page.getByRole('radio', { name: 'Code', exact: true }).click()
  assert.equal(await note.count(), 0, 'code keeps its own model')
  await page.getByRole('radio', { name: 'Image', exact: true }).click()
  assert.equal(await note.count(), 0, 'pictures are always made here')
  await page.getByRole('radio', { name: 'Chat', exact: true }).click()
  await page.getByLabel('Message').fill('Hello')
  await page.keyboard.press('Enter')
  await page.getByText('From afar.').waitFor()
  await page.getByText(/^Far Model \(Faraway\)/).waitFor()
  await model().click()
  await page.getByRole('option', { name: /^Acme Big/ }).click()
  assert.equal(await note.count(), 0, 'a server on this computer keeps it here')
})
test('a removed service leaves the list, and its model is no longer used', { skip }, async () => {
  await model().click()
  await page.getByRole('option', { name: /^Far Model/ }).click()
  await button('Models').first().click()
  await button('Remove Faraway').click()
  await button('Remove').last().click()
  // What it cost this month is still counted, under Spending.
  await page.getByText('Faraway', { exact: true }).waitFor({ state: 'detached' })
  await button('New chat').click()
  assert.match(await model().innerText(), /Small/)
})
test('the start page follows the agent that is picked, and helps when only a service is there', { skip }, async () => {
  const lead = page.locator('.home .lead')
  await page.getByRole('radio', { name: 'Agent', exact: true }).click()
  const agent = page.getByRole('combobox', { name: 'Which agent does the work' })
  await agent.click()
  await page.getByRole('option', { name: /^Codex/ }).click()
  await page.getByText(/^Codex sends this chat/).waitFor()
  assert.equal(await lead.innerText(), 'What are we making?')
  await look('codex')
  await page.getByRole('radio', { name: 'Image', exact: true }).click()
  assert.match(await lead.innerText(), /^Everything runs on this computer/)

  fs.rmSync(path.join(tmp, 'models/chat/a'), { recursive: true })
  await button('Connections').first().click()
  await button('New chat').click()
  await page.getByText('finish setup').waitFor()
  await page.getByRole('radio', { name: 'Agent', exact: true }).click()
  assert.equal(await lead.innerText(), 'What are we making?', 'Codex needs no model here')
  await page.getByRole('radio', { name: 'Chat', exact: true }).click()
  assert.match(await lead.innerText(), /^Press "Pick a model"/)
  assert.equal(await model().innerText(), 'Pick a model')
})
test('the form for a connection says so when a key would not be used', { skip }, async () => {
  await button('Connections').first().click()
  await button('Add connection').click()
  await page.getByLabel('Name', { exact: true }).fill('Keyed')
  await page.getByLabel('Address', { exact: true }).fill(`${url}/mcp`)
  await page.getByLabel('Value of key 1').fill(KEY)
  await kindOfKey(/^Key with a name/)
  await button(/^Connect$/).click()
  await page.getByText('Your key is not saved yet.').waitFor()
  await look('key-without-name')
  await kindOfKey(/^Usual key/)
  await button(/^Connect$/).click()
  await page.getByText('Could not connect: The address answered 403.').waitFor()
  assert.equal(keys.at(-1), `Bearer ${KEY}`)
  await button('Remove Keyed').click()
  await page.getByText('a key works until you delete it there').waitFor()
  await button('Remove').last().click()
  await page.getByText('No connections yet.').waitFor()
})
test('an API without its key is stopped once, and its row is in sight afterwards', { skip }, async () => {
  await button('Add connection').click()
  await page.getByRole('combobox', { name: 'Type' }).click()
  await page.getByRole('option', { name: /^Web service with an API/ }).click()
  await page.getByLabel('Address of the API description').fill(new URL('/api.json', url).href)
  await button('Next').click()
  assert.equal(await page.getByLabel('Name of key 1').inputValue(), 'x-zoo-key')
  await look('api-form')
  await button(/^Connect$/).click()
  await page.getByText('This service seems to want a key.').waitFor()
  await button(/^Connect$/).click()
  const row = page.locator('.item', { hasText: 'Added, 3 tools: get_a, get_b, get_c. It has no key.' })
  await row.waitFor()
  // Scrolling stops at whole pixels, so the edge may be off by a part of one.
  await page.waitForFunction(e => e!.getBoundingClientRect().top > -1, await row.elementHandle())
  await row.getByRole('button', { name: 'Edit Zoo' }).click()
  await page.getByText('Found Zoo API.').waitFor()
  assert.equal(await page.getByLabel('Name of key 1').inputValue(), 'x-zoo-key', 'still says which key is wanted')
  await page.getByLabel('Value of key 1').fill('zoo-secret-1')
  await button('Save and connect').click()
  await page.getByText('The key is tried the first time a tool is used.').waitFor()
})
const stored = () => JSON.parse(fs.readFileSync(path.join(tmp, 'data/connections.json'), 'utf8'))
const kindOfKey = async (name: RegExp) => {
  await page.getByRole('combobox', { name: 'Kind of key 1' }).click()
  await page.getByRole('option', { name }).click()
}
test('an answer that comes late is not written into the form of another connection', { skip }, async () => {
  await button('Add connection').click()
  await page.getByRole('combobox', { name: 'Type' }).click()
  await page.getByRole('option', { name: /^Web service with an API/ }).click()
  await page.getByLabel('Address of the API description').fill(new URL('/slow.json', url).href)
  await button('Next').click()
  await button('Edit Zoo').click()
  const name = page.getByLabel('Name', { exact: true })
  await name.waitFor()
  const late = page.waitForResponse('**/api/connections/describe')
  release()
  await (await late).finished()
  await page.waitForTimeout(200)
  assert.equal(await name.inputValue(), 'Zoo')
  assert.equal(await page.getByText('Slowpoke').count(), 0)
})
test('a stored key is never dropped without a word', { skip }, async () => {
  await kindOfKey(/^Usual key/)
  await button('Save and connect').click()
  await page.getByText('Paste the key again, because you changed its name or kind.').waitFor()
  await look('changed-key')
  assert.deepEqual(stored()[0].secrets, { 'x-zoo-key': 'zoo-secret-1' })
  await kindOfKey(/^Key with a name/)
  assert.equal(await page.getByLabel('Name of key 1').inputValue(), 'x-zoo-key')
  assert.equal(await page.getByLabel('Value of key 1').getAttribute('placeholder'), 'Stored. Leave empty to keep it')
  await button('Save and connect').click()
  await button('Edit Zoo').waitFor()
  assert.deepEqual(stored()[0].secrets, { 'x-zoo-key': 'zoo-secret-1' })
})
test('a pasted description still says which key it wants', { skip }, async () => {
  await button('Add connection').click()
  await page.getByRole('combobox', { name: 'Type' }).click()
  await page.getByRole('option', { name: /^Web service with an API/ }).click()
  await button('Paste the description instead').click()
  await page.getByLabel('Description of the API').fill(JSON.stringify(zoo()))
  await button('Next').click()
  await page.getByLabel('Name', { exact: true }).fill('Pasted')
  await button(/^Connect$/).click()
  await page.getByText('This service seems to want a key.').waitFor()
  await button(/^Connect$/).click()
  await button('Edit Pasted').dblclick() // the second press must not start over
  await page.getByText('Found Zoo API.').waitFor()
  assert.equal(await page.getByLabel('Name of key 1').inputValue(), 'x-zoo-key')
  await page.getByLabel('Value of key 1').fill('zoo-secret-2')
  await button('Save and connect').click()
  await button('Edit Pasted').waitFor()
  const { secrets, places } = stored()[1]
  assert.deepEqual([secrets, places], [{ 'x-zoo-key': 'zoo-secret-2' }, { 'x-zoo-key': 'header' }])
})
test('an example with a sign-in asks for no key', { skip }, async () => {
  await button('Add Meshy').click()
  await page.getByText('You need no key here.').waitFor()
  const key = page.getByLabel('Value of key 1')
  assert.equal(await key.isVisible(), false)
  await look('meshy')
  await page.getByText('Use a key instead of signing in').click()
  await key.fill(KEY)
  await look('meshy-key')
  // A name that was typed for another kind of key asks for nothing.
  await key.fill('')
  await kindOfKey(/^Key with a name/)
  await page.getByLabel('Name of key 1').fill('X-API-Key')
  await kindOfKey(/^Usual key/)
  await page.getByLabel('Name', { exact: true }).fill('Away')
  await page.getByLabel('Address', { exact: true }).fill(`${url}/mcp`)
  await button(/^Connect$/).click()
  await page.getByText('Could not connect: The address answered 403.').waitFor()
  assert.deepEqual(stored()[2].secrets, {})
})
test('the link for signing in goes once it was used', { skip }, async () => {
  const c = { id: 'c1', name: 'Shop', kind: 'address', url: 'https://shop.example/mcp', enabled: true, total: 0 }
  const waits = { ...c, secrets: [], tools: [], state: 'signin', signIn: { at: 'shop.example', accepts: true } }
  let now: object = { ...waits, signIn: { ...waits.signIn, receiver: 'till.example' } }
  await page.route('**/api/connections', r => r.fulfill({ json: { list: [now], signInAddress: '', serve: null } }))
  await page.route('**/api/connections/c1/*', r => r.fulfill({ json: { url: 'about:blank' } }))
  const note = page.getByText('Sign in on the page that opened'),
    both = page.getByText('You sign in at shop.example, but till.example receives the access.')
  await both.waitFor()
  await look('two-sites')
  now = waits
  await page.getByText('Waiting for you to sign in at shop.example').waitFor()
  assert.equal(await both.count(), 0, 'one site needs no warning')
  await button('Sign in').click()
  await note.waitFor()
  now = { ...waits, state: 'connected', signIn: undefined, signedIn: true }
  await button('Sign out').waitFor()
  now = waits
  await button('Sign out').click()
  await button('Sign in').waitFor()
  assert.equal(await note.count(), 0)
  await page.unrouteAll()
  assert.deepEqual(faults, [])
})
