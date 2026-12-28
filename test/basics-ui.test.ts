// The basics of a chat in the real interface: names, finding, changing a message, asking again, copying, and deleting models.
// Needs a built interface (npm run build) and Chrome or Chromium. ALCOVE_LOOK measures it all in another look.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type Page } from 'playwright-core'
import { png, shapes, wav } from './samples.ts'
import { inspect } from './ui-inspect.ts'

const root = path.resolve(import.meta.dirname, '..')
const dist = process.env.ALCOVE_DIST ?? path.join(root, 'dist')
const chrome = ['google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser']
  .flatMap(n => ['/usr/bin', '/usr/local/bin'].map(d => path.join(d, n)))
  .find(f => fs.existsSync(f))
const skip = !chrome ? 'no Chrome or Chromium' : !fs.existsSync(path.join(dist, 'index.html')) ? 'not built' : false

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alcove-basics-'))
const PORT = 17361
const BASE = `http://127.0.0.1:${PORT}`
let app: ChildProcess, engine: http.Server, browser: Browser, page: Page
const faults: string[] = []
const asked: { model: string; messages: { role: string; content: unknown }[] }[] = []
let release = () => {}
let answers = 0

const REPLY = [
  '# Packing list',
  'Take **two** things:\n\n1. A coat\n2. Good shoes\n\n- maps\n- [tickets](https://example.com/t)',
  '```js\nconst a = 1\n```',
  '| Day | Place |\n|---|---|\n| Monday | Lisbon |',
  'Here it is: ![A drawing](made-1.png) ![Far away](https://example.com/p.png) [![A film](https://example.com/f.png)](https://example.com/film)',
].join('\n\n')
/** A stand-in for the language model. SLOW waits until it is released. */
async function answer(req: http.IncomingMessage, res: http.ServerResponse) {
  let body = ''
  for await (const c of req) body += c
  const q = JSON.parse(body)
  asked.push(q)
  const last = q.messages.at(-1)
  const words = String(Array.isArray(last.content) ? last.content.at(-1).text : last.content)
  const send = (delta: object) => res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`)
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  if (words.includes('SLOW')) {
    send({ content: 'Slowly ' })
    await new Promise<void>(ok => (release = ok))
  }
  if (last.role === 'user' && words.includes('COMMAND'))
    send({
      tool_calls: [
        { index: 0, id: 'c', function: { name: 'write_file', arguments: '{"path":"made.txt","content":"x"}' } },
      ],
    })
  else send({ content: words.includes('PACK') ? REPLY : `Answer number ${++answers}.` })
  res.end('data: [DONE]\n\n')
}
const MODELS = {
  'chat/a/Small-4B-Q4.gguf': 3,
  'chat/a/Large-35B-A3B-Q4.gguf': 15,
  'chat/a/mmproj-BF16.gguf': 1,
  'comfy/diffusion_models/z_image_turbo_int8_convrot.safetensors': 6,
  'comfy/text_encoders/qwen_3_4b_fp4_mixed.safetensors': 3.7,
  'comfy/vae/ae.safetensors': 0.3,
  'comfy/diffusion_models/z_image_turbo_bf16.safetensors': 12.3,
  'comfy/text_encoders/qwen_3_4b.safetensors': 8,
  'comfy/loras/half.safetensors.0123456789ab.part': 0.9,
}

before(async () => {
  if (skip) return
  engine = http.createServer((q, r) => void answer(q, r))
  await new Promise<void>(ok => engine.listen(0, '127.0.0.1', ok))
  for (const d of ['data/media', 'ws']) fs.mkdirSync(path.join(tmp, d), { recursive: true })
  for (const [f, gb] of Object.entries(MODELS)) {
    const at = path.join(tmp, 'models', f)
    fs.mkdirSync(path.dirname(at), { recursive: true })
    fs.closeSync(fs.openSync(at, 'w'))
    fs.truncateSync(at, gb * 1e9) // takes no room
  }
  const externalUrl = `http://127.0.0.1:${(engine.address() as AddressInfo).port}/v1`
  fs.writeFileSync(
    path.join(tmp, 'data/settings.json'),
    JSON.stringify({ externalUrl, setupDone: true, verbose: false, look: process.env.ALCOVE_LOOK ?? 'tide' }),
  )
  for (const [name, data] of [
    ['kite.png', png(96)],
    ['tone.wav', wav(1)],
    ['shape.glb', shapes()],
    ['kite.mp4', 'clip'],
  ] as const)
    fs.writeFileSync(path.join(tmp, 'data/media', name), data)
  const env = {
    ...process.env,
    ALCOVE_DATA: path.join(tmp, 'data'),
    ALCOVE_WORKSPACE: path.join(tmp, 'ws'),
    ALCOVE_MODELS: path.join(tmp, 'models'),
    ALCOVE_PORT: String(PORT),
    ALCOVE_DIST: dist,
  }
  const seed = `const db = await import('./server/db.ts')
    const text = t => [{ type: 'text', text: t }]
    const p = db.addProject('Holiday site', '${path.join(tmp, 'project')}')
    const c = db.createChat('code', 'Buttons for the menu', p.id)
    db.addMessage(c.id, 'user', text('Make the buttons round'))
    db.addMessage(c.id, 'assistant', text('The buttons are round now. A walrus would like them.'))
    const m = db.createChat('image', 'Kite')
    db.addMessage(m.id, 'user', [{ type: 'image', file: 'kite.png' }, ...text('A red kite')])
    db.addMessage(m.id, 'assistant', [
      { type: 'tool', id: 'k', name: 'generate_image', state: 'done', ms: 9000, args: { prompt: 'A red kite', width: 640, height: 480 }, result: 'Made it.', media: ['kite.png'] },
    ])
    db.addMessage(m.id, 'user', text('And a sound'))
    db.addMessage(m.id, 'assistant', [
      { type: 'tool', id: 's', name: 'box__sound', state: 'done', args: {}, media: ['tone.wav', 'shape.glb', 'kite.mp4'] },
      ...text('Here they are.'),
      { type: 'stats', model: 'M', tokens: 1, perSecond: 1, promptTokens: 1, ms: 1 },
    ])
    const flow = db.createChat('agent', 'Morning news')
    db.addMessage(flow.id, 'user', text('What happened?'))
    db.addMessage(flow.id, 'assistant', [{ type: 'step', title: 'Step 1 of 1: Research' }, ...text('It rained.')])
    const long = db.createChat('chat', 'Long story')
    for (let i = 0; i < 30; i++) {
      db.addMessage(long.id, 'user', text('Part ' + i))
      db.addMessage(long.id, 'assistant', text('Once upon a time. '.repeat(i === 12 ? 400 : 30) + (i === 12 ? 'Then a **flamingo** came. ' : '') + 'The end.'))
    }`
  execFileSync('node', ['--no-warnings', '--input-type=module', '-e', seed], { cwd: root, env })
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
    permissions: ['clipboard-read', 'clipboard-write'],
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
  if (app && app.exitCode === null && app.signalCode === null)
    await new Promise(ok => {
      app.once('exit', ok)
      app.kill()
    })
  fs.rmSync(tmp, { recursive: true, force: true })
})

const button = (name: string | RegExp) => page.getByRole('button', { name })
const until = async (check: () => Promise<boolean>) => {
  for (let i = 0; i < 60; i++) {
    if (await check()) return true
    await page.waitForTimeout(50)
  }
  return false
}
const api = async (p: string, data?: object) => {
  const o = { headers: { 'x-alcove': '1' }, ...(data && { data }) }
  return (await (data ? page.request.post(`${BASE}/api/${p}`, o) : page.request.get(`${BASE}/api/${p}`, o))).json()
}
const send = async (text: string, mode = 'Chat') => {
  await page.getByRole('radio', { name: mode, exact: true }).click()
  await page.getByLabel('Message').fill(text)
  await page.keyboard.press('Enter')
}
const newChat = () => button('New chat').click()
/** The words of the chat as they are on screen. */
const chat = () => page.locator('.asked p, .prose').allInnerTexts()
const answered = (n: number) => page.locator('.prose', { hasText: `Answer number ${n}.` }).waitFor()
const done = () => until(async () => (await page.locator('.working').count()) === 0)
const copied = async () => {
  await page.getByText('Copied', { exact: true }).first().waitFor()
  return page.evaluate(async () => {
    const [item] = await navigator.clipboard.read()
    const get = async (type: string) => (item.types.includes(type) ? (await item.getType(type)).text() : '')
    return { text: await get('text/plain'), html: await get('text/html') }
  })
}
/** Measures what is on screen in wide and narrow windows, light and dark, and keeps pictures of it when asked. */
const measure = async (where: string, ready = async () => {}) => {
  const problems: string[] = []
  for (const colorScheme of ['light', 'dark'] as const)
    for (const [width, height] of [
      [420, 860],
      [1280, 820],
    ]) {
      await page.emulateMedia({ colorScheme })
      await page.setViewportSize({ width, height })
      await page.waitForTimeout(200)
      await ready()
      const shots = process.env.ALCOVE_SHOTS
      if (shots) await page.screenshot({ path: `${shots}/${where.replace(/ /g, '-')}-${width}-${colorScheme}.png` })
      problems.push(...(await page.evaluate(inspect)).map(p => `${where} at ${width} in ${colorScheme}: ${p}`))
    }
  assert.deepEqual(problems, [])
}

test('trying again gives another answer, and the arrows go back to the first', { skip }, async () => {
  await send('Which is best?')
  await answered(1)
  await done()
  assert.equal(await page.getByRole('group', { name: 'Versions' }).count(), 0)
  await button('Try again').click()
  await answered(2)
  await done()
  const versions = page.getByRole('group', { name: 'Versions' })
  assert.match(await versions.innerText(), /2 of 2/)
  assert.equal(await button('Later version').isDisabled(), true)
  await button('Earlier version').click()
  await answered(1)
  assert.match(await versions.innerText(), /1 of 2/)
  assert.deepEqual(await chat(), ['Which is best?', 'Answer number 1.'])
  assert.deepEqual(
    asked.at(-1)!.messages.map(m => m.role),
    ['system', 'user'],
  )
  await measure('versions')
})
test('another model can be picked for one answer, and it is named beside the arrows', { skip }, async () => {
  const other = page.getByRole('combobox', { name: 'Try again with another model' })
  await other.click()
  const list = page.getByRole('listbox', { name: 'Try again with another model' })
  assert.equal(await list.getByRole('option').count(), 1, 'the one that wrote this answer is not offered')
  await measure('other model', async () => {
    if (!(await list.count())) await other.click()
  })
  await list.getByRole('option').click()
  await answered(3)
  await done()
  assert.match(asked.at(-1)!.model, /Large/)
  assert.match(await page.getByRole('group', { name: 'Versions' }).innerText(), /3 of 3\s*Large 35B/)
  await button('Earlier version').click()
  await answered(2)
})
test('a sent message is changed where it stands, and the old one stays', { skip }, async () => {
  await send('And why?')
  await answered(4)
  await done()
  await button('Change what you wrote').first().click()
  const box = page.getByLabel('What you wrote', { exact: true })
  assert.equal(await box.inputValue(), 'Which is best?')
  assert.equal(await box.evaluate(e => e === document.activeElement), true)
  await measure('change message')
  await box.press('Escape')
  assert.equal(await box.count(), 0)
  assert.ok(
    await until(() =>
      button('Change what you wrote')
        .first()
        .evaluate(e => e === document.activeElement),
    ),
  )
  await page.keyboard.press('Enter')
  await box.fill('Which is worst?')
  await box.press('Escape')
  assert.equal(await box.count(), 1, 'typed words are not lost by one key')
  await page.keyboard.press('Enter')
  await answered(5)
  await done()
  assert.deepEqual(await chat(), ['Which is worst?', 'Answer number 5.'])
  const gap = await page.locator('.turn.mine').evaluate(e => {
    const [message, arrows] = ['.asked', '.versions'].map(s => e.querySelector(s)!.getBoundingClientRect())
    return arrows.top - message.bottom
  })
  assert.ok(gap >= 5, `the arrows stand apart from the message: ${gap}`)
  await button('Earlier version').click()
  await answered(4)
  assert.deepEqual(await chat(), ['Which is best?', 'Answer number 2.', 'And why?', 'Answer number 4.'])
})
test('an answer in the middle says what happens to the rest before it is replaced', { skip }, async () => {
  const first = page.locator('.answered').first()
  await first.hover()
  await first.getByRole('button', { name: 'Try again' }).click()
  const dialog = page.getByRole('dialog', { name: 'Try again?' })
  assert.match(await dialog.innerText(), /messages after this answer are kept/)
  await measure('try again question')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  assert.equal((await chat()).length, 4)
})
test('files that the AI changed are not undone, and this is said', { skip }, async () => {
  await newChat()
  await send('COMMAND please', 'Code')
  await answered(6)
  await done()
  await button('Try again').click()
  const dialog = page.getByRole('dialog', { name: 'Try again?' })
  assert.match(
    await dialog.innerText(),
    /starts with everything as it is now\..*press Cancel, and then Undo below this answer/,
  )
  await dialog.getByRole('button', { name: 'Try again' }).click()
  await answered(7)
  assert.ok(fs.existsSync(path.join(tmp, 'ws/made.txt')))
  await done()
  const files = button('Close files') // the panel opens by itself when the new file is noticed in time
  if (await files.count()) await files.click()
})
test('while an answer is written nothing can be replaced, but earlier words can be copied', { skip }, async () => {
  await newChat()
  await send('Quick one')
  await answered(8)
  await done()
  await send('SLOW one')
  await page.getByText('Slowly').waitFor()
  for (const b of await button(/^(Try again|Change what you wrote)$/).all()) assert.equal(await b.isDisabled(), true)
  assert.equal(await page.locator('.turn-tools').count(), 3, 'the answer being written has none yet')
  await page.locator('.answered').first().hover()
  await button('Copy this answer').first().click()
  assert.equal((await copied()).text, 'Answer number 8.')
  await measure('while writing')
  release()
  await done()
  assert.equal(await button('Try again').last().isDisabled(), false)
})
test('an answer is copied as it is read, or as Markdown', { skip }, async () => {
  await newChat()
  await send('PACK for me')
  await page.getByRole('heading', { name: 'Packing list' }).waitFor()
  await done()
  // A picture that the AI only names can't be shown, and must not look broken.
  assert.equal(await page.locator('.prose img').count(), 0)
  assert.equal(await page.getByText('A drawing').count(), 0)
  const leads = (name: string) => page.getByRole('link', { name, exact: true }).getAttribute('href')
  assert.equal(await leads('Far away'), 'https://example.com/p.png')
  assert.equal(await leads('A film'), 'https://example.com/film')
  await button('Copy this answer').first().click()
  const { text, html } = await copied()
  assert.match(
    text,
    /^Packing list\n+Take two things:\n+1\. A coat\n2\. Good shoes\n+• maps\n• tickets\n+const a = 1\n+Day\tPlace/,
  )
  assert.ok(!/[*#`|]|Copy/.test(text), text)
  assert.match(html, /<h1[^>]*>Packing list<\/h1>.*<strong[^>]*>two<\/strong>.*<li[^>]*>A coat.*<table/s)
  assert.ok(!/<button|figcaption/.test(html))
  await button(/^Copy this answer as Markdown/).click()
  assert.equal((await copied()).text, REPLY)
  await page.locator('.asked').hover()
  await button('Copy what you wrote').click()
  assert.equal((await copied()).text, 'PACK for me')
  await measure('answer')
})
test('a message with a picture opens with it, and a picture is made again with its size', { skip }, async () => {
  await page.getByTitle('Kite', { exact: true }).click()
  await page.getByText('Here they are.').waitFor()
  await measure('all kinds')
  await page.locator('.turn.mine').first().hover()
  await button('Change what you wrote').first().click()
  assert.equal(await page.getByAltText('Attached picture 1').count(), 1)
  await measure('change picture', () => page.getByLabel('What you wrote', { exact: true }).scrollIntoViewIfNeeded())
  let body: Record<string, unknown> = {}
  await page.route('**/again', r => {
    body = r.request().postDataJSON()
    return r.fulfill({ status: 400, json: { error: 'Not now.' } })
  })
  await page.getByLabel('What you wrote', { exact: true }).fill('A blue kite')
  await button('Send').first().click()
  await page.getByText('Not now.').waitFor()
  assert.deepEqual([body.text, body.images], ['A blue kite', ['kite.png']])
  assert.equal(
    await page.getByLabel('What you wrote', { exact: true }).inputValue(),
    'A blue kite',
    'the words are kept',
  )
  await page.unroute('**/again')
  await button('Dismiss').click()
  await button('Send').first().click()
  await page.locator('.asked p', { hasText: 'A blue kite' }).waitFor()
  await done()
  const { messages } = await api(
    `chats/${(await api('state')).chats.find((c: { title: string }) => c.title === 'Kite').id}`,
  )
  assert.equal(messages.length, 2)
  assert.deepEqual(messages[1].parts[0].args, { prompt: 'A blue kite', width: 640, height: 480, image: 'kite.png' })
  assert.equal(await page.getByRole('combobox', { name: 'Try again with another model' }).count(), 0)
  await button('Earlier version').click()
  await page.getByText('Here they are.').waitFor()
})
test('what was sent to a flow is changed without pictures, which a flow can not take', { skip }, async () => {
  const attach = button('Attach pictures or text files')
  await page.getByTitle('Kite', { exact: true }).click()
  await page.getByText('Here they are.').waitFor()
  await page.locator('.turn.mine').last().hover()
  await button('Change what you wrote').last().click()
  assert.equal(await attach.count(), 2, 'one here, and one in the prompt box')
  await page.getByTitle('Morning news', { exact: true }).click()
  await page.getByText('It rained.').waitFor()
  await page.locator('.turn.mine').hover()
  await button('Change what you wrote').click()
  assert.equal(await attach.count(), 1, 'only in the prompt box')
  await page.getByLabel('What you wrote', { exact: true }).evaluate(box => {
    const clipboardData = new DataTransfer()
    clipboardData.items.add(new File(['x'], 'kite.png', { type: 'image/png' }))
    box.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
  })
  await page.getByText('A flow can only take text.').waitFor()
  await measure('change in a flow')
  await button('Cancel').click()
})
test('a chat gets a new name, by mouse and by keyboard', { skip }, async () => {
  const field = page.getByLabel('Name of the chat')
  const rename = async () => {
    if (!(await page.locator('.sidebar').count())) await button('Show sidebar').click()
    const row = page.locator('.side-item', { hasText: 'PACK for me' })
    if (await field.count()) return
    await row.hover()
    await row.getByRole('button', { name: /^Rename/ }).click()
  }
  await measure('rename', rename) // looking at it moves the focus, which ends it without a change
  await rename()
  await field.fill('Things  to\tpack')
  await field.press('Enter')
  const open = page.getByTitle('Things to pack', { exact: true })
  await open.waitFor()
  await open.focus()
  await page.keyboard.press('F2')
  await field.fill('Wrong')
  await page.keyboard.press('Escape')
  assert.ok(await until(() => open.evaluate(e => e === document.activeElement)), 'Escape keeps the old name')
  await page.keyboard.press('F2')
  await field.fill('  ')
  await page.keyboard.press('Enter')
  assert.equal(await open.count(), 1, 'an empty name changes nothing')
  assert.equal(await page.getByTitle('Wrong', { exact: true }).count(), 0)
})
test('a chat is found by what was said, also in a project, and opens at that place', { skip }, async () => {
  const find = page.getByLabel('Find a chat')
  await find.fill('walrus')
  const place = page.locator('.found-place')
  await place.waitFor()
  assert.equal(await place.locator('mark').innerText(), 'walrus')
  assert.match(await page.locator('.found-chat').innerText(), /Buttons for the menu\s+Holiday site/)
  await find.fill('flamigno') // misspelled on purpose
  await page.getByText('Showing "flamingo" instead').waitFor()
  await measure('search', async () => {
    if (!(await page.locator('.sidebar').count())) await button('Show sidebar').click()
    if (!(await find.inputValue())) await find.fill('flamigno')
    await place.waitFor()
  })
  await find.focus()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  const words = page.locator('.prose strong', { hasText: 'flamingo' })
  await words.waitFor()
  const seen = () =>
    words.evaluate(e => {
      const box = e.getBoundingClientRect()
      return box.top > 60 && box.bottom < innerHeight - 200
    })
  assert.ok(await until(seen))
  await page.waitForTimeout(400)
  assert.ok(await seen(), 'it stays there')
  assert.equal(await page.evaluate(() => CSS.highlights.get('found')?.size), 1)
  await measure('opened at a place', async () => {
    if (await page.locator('.backdrop').count()) await button('Hide sidebar').click()
  })
  if (!(await page.locator('.sidebar').count())) await button('Show sidebar').click()
  await find.fill('xqzwvj')
  await page.getByText('Nothing found.').waitFor()
  await find.press('Escape')
  await page.getByRole('heading', { name: 'Projects' }).waitFor()
})
test('a version that is not shown is found and shown', { skip }, async () => {
  await page.getByLabel('Find a chat').fill('number 5')
  await page.locator('.found-place', { hasText: 'Answer number 5.' }).click()
  await answered(5)
  assert.deepEqual(await chat(), ['Which is worst?', 'Answer number 5.'])
  await button('Clear the search').click()
})
test('what was searched for stays while the sidebar is away', { skip }, async () => {
  const find = page.getByLabel('Find a chat')
  await page.setViewportSize({ width: 700, height: 820 })
  await button('Show sidebar').click()
  await find.fill('flamingo')
  await page.locator('.found-place').click()
  await page.locator('.sidebar').waitFor({ state: 'detached' })
  await button('Show sidebar').click()
  assert.equal(await find.inputValue(), 'flamingo')
  await page.locator('.found-place').waitFor()
  await button('Clear the search').click()
  await page.setViewportSize({ width: 1280, height: 820 })
})
test('a change that was not sent is still there after a look at another page', { skip }, async () => {
  await newChat()
  await send('Half a thought')
  await done()
  const box = page.getByLabel('What you wrote', { exact: true })
  const row = page.getByTitle('Half a thought', { exact: true })
  await button('Change what you wrote').click()
  await box.fill('A whole thought')
  await button('Settings').click()
  await row.click()
  await box.waitFor()
  assert.equal(await box.inputValue(), 'A whole thought')
  assert.equal(await box.evaluate(e => e === document.activeElement), false, 'it does not take the keyboard')
  await button('Cancel').click()
  await button('Settings').click()
  await row.click()
  await button('Change what you wrote').click()
  assert.equal(await box.inputValue(), 'Half a thought', 'Cancel lets go of it')
  await box.press('Escape')
})
test('a second press on Try again asks only once', { skip }, async () => {
  let times = 0
  await page.route('**/again', async r => {
    times++
    await new Promise(ok => setTimeout(ok, 400))
    await r.continue()
  })
  await button('Try again').click()
  await button('Try again').click()
  await page.getByText('2 of 2', { exact: true }).waitFor()
  await done()
  assert.equal(times, 1)
  assert.equal(await page.getByRole('alert').count(), 0)
  await page.unroute('**/again')
  await button('Try again').click()
  await page.getByText('3 of 3', { exact: true }).waitFor()
  await done()
})
test(
  'a changed message says that it goes to a service, although the prompt box is set to this computer',
  { skip },
  async () => {
    const url = `http://127.0.0.1:${(engine.address() as AddressInfo).port}/v1`
    const { id } = await api('providers', { name: 'Acme', url, key: 'k', models: [{ id: 'big', name: 'Big' }] })
    // The stand-in runs here. The interface is told that it is far away, as a real one would be.
    await page.route('**/api/state', async r => {
      const answer = await r.fetch()
      const state = await answer.json()
      for (const m of state.cloud) Object.assign(m, { where: 'cloud', vision: true })
      await r.fulfill({ response: answer, json: state })
    })
    await api('send', { mode: 'chat', text: 'For the service', model: `cloud:${id}/big`, web: false })
    await page.reload()
    await page.getByTitle('For the service', { exact: true }).click()
    await done()
    const sent = /This chat, and the files and tool results it uses, are sent to Acme\./
    assert.doesNotMatch(await page.locator('.composer').innerText(), sent)
    assert.match((await button('Try again').getAttribute('title')) ?? '', sent)
    const form = page.getByRole('form', { name: 'Change what you wrote' })
    const open = async () => {
      await page.locator('.turn.mine').first().hover()
      await button('Change what you wrote').first().click()
    }
    await open()
    assert.match(await form.innerText(), sent)
    await measure('change for a service')
    await page.getByLabel('What you wrote', { exact: true }).fill('My diary')
    await page.keyboard.press('Enter')
    await page.locator('.asked p', { hasText: 'My diary' }).waitFor()
    await done()
    assert.equal(asked.at(-1)!.model, 'big', 'and this is true')
    // An answer of a model on this computer says nothing of the kind.
    await page.getByRole('combobox', { name: 'Try again with another model' }).click()
    await page.getByRole('option', { name: /^Small/ }).click()
    await page.getByText('2 of 2', { exact: true }).nth(1).waitFor()
    await done()
    await open()
    assert.doesNotMatch(await form.innerText(), /sent to/)
    await page.getByRole('button', { name: 'Cancel' }).click()
    await page.getByRole('combobox', { name: 'Try again with another model' }).last().click()
    assert.match(await page.getByRole('option', { name: /^Big/ }).innerText(), /are sent to Acme\. Sees pictures\.$/)
    await page.keyboard.press('Escape')
    await page.unroute('**/api/state')
    await page.request.delete(`${BASE}/api/providers/${id}`, { headers: { 'x-alcove': '1' } })
    await page.reload()
  },
)
test('a model is deleted after a question that says what it frees and what stops', { skip }, async () => {
  await button('Models').click()
  await button('Delete Large-35B-A3B-Q4').waitFor()
  await measure('models', () => page.getByRole('heading', { name: 'For pictures and videos' }).scrollIntoViewIfNeeded())
  for (const width of [420, 600]) {
    await page.setViewportSize({ width, height: 820 })
    const beside = await page.locator('.item-main.wraps').evaluateAll(rows =>
      rows.map(row => {
        const [arch, name] = ['svg', '.item-text'].map(s => row.querySelector(s)!.getBoundingClientRect())
        return arch.right < name.left && arch.top < name.bottom
      }),
    )
    assert.deepEqual(beside, [true, true], `the arch stands beside the name at ${width}`)
  }
  await page.setViewportSize({ width: 1280, height: 820 })
  await page.locator('.sidebar').waitFor() // it comes back by itself
  await page.getByRole('button', { name: 'Delete Z-Image Turbo', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Delete Z-Image Turbo?' })
  assert.match(
    await dialog.innerText(),
    /This frees 9\.7 GB\. 300 MB stays, because Z-Image Turbo, full quality needs it too\..*download it again under Setup/s,
  )
  await measure('delete model question')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  const files = () =>
    (fs.readdirSync(path.join(tmp, 'models'), { recursive: true }) as string[]).filter(f => /\.\w+$/.test(f))
  assert.equal(files().length, Object.keys(MODELS).length)
  await page.getByRole('button', { name: 'Delete Z-Image Turbo', exact: true }).click()
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
  assert.ok(await until(async () => files().length === Object.keys(MODELS).length - 2))
  assert.ok(files().includes('comfy/vae/ae.safetensors'))
  await page.getByRole('button', { name: 'Delete Z-Image Turbo', exact: true }).waitFor({ state: 'detached' })
  await button('Delete Large-35B-A3B-Q4').click()
  assert.match(await page.getByRole('dialog').innerText(), /This frees 15\.0 GB.*Code and agents use Small/s)
  await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click()
  assert.ok(await until(async () => (await api('state')).models.length === 1))
})
test('a model that is answering is not deleted, and the reason stands beside it', { skip }, async () => {
  await newChat()
  await send('SLOW please')
  await page.getByText('Slowly').waitFor()
  await button('Models').click()
  await button('Delete Small-4B-Q4').click()
  await page.getByText('This model is writing an answer now.').waitFor()
  assert.equal(await page.getByRole('dialog').count(), 0)
  await measure('model in use')
  release()
})
test('the browser reported no errors', { skip }, () => assert.deepEqual(faults, []))
