// Sound and 3D models in the chat, in a hidden browser. Models are drawn by the processor here, not by the graphics card.
// Needs a built interface (npm run build) and Chrome or Chromium.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import net, { type AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { chromium, type Browser, type BrowserContextOptions, type Locator, type Page } from 'playwright-core'
import { everything, png, shapes, wav } from './samples.ts'
import { inspect } from './ui-inspect.ts'

const root = path.resolve(import.meta.dirname, '..')
const dist = process.env.ALCOVE_DIST ?? path.join(root, 'dist')
const chrome = ['google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser']
  .flatMap(n => ['/usr/bin', '/usr/local/bin'].map(d => path.join(d, n)))
  .find(f => fs.existsSync(f))
const skip = !chrome ? 'no Chrome or Chromium' : !fs.existsSync(path.join(dist, 'index.html')) ? 'not built' : false

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alcove-media-ui-'))
let app: ChildProcess
let browser: Browser
let base = ''
const faults: string[] = []
const asked: string[] = []

const LOADS = 5
before(async () => {
  if (skip) return
  const s = net.createServer()
  await new Promise<void>(ok => s.listen(0, '127.0.0.1', ok))
  const port = (s.address() as AddressInfo).port
  await new Promise(ok => s.close(ok))
  base = `http://127.0.0.1:${port}`
  for (const d of ['data/media', 'ws', 'models']) fs.mkdirSync(path.join(tmp, d), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'data/settings.json'), JSON.stringify({ setupDone: true, verbose: false }))
  const env = {
    ...process.env,
    ALCOVE_HOME: tmp,
    ALCOVE_DATA: path.join(tmp, 'data'),
    ALCOVE_WORKSPACE: path.join(tmp, 'ws'),
    ALCOVE_MODELS: path.join(tmp, 'models'),
    ALCOVE_PORT: String(port),
    ALCOVE_DIST: dist,
  }
  const files: Record<string, Buffer> = {
    'tone.wav': wav(2),
    'other.wav': wav(70),
    'broken.mp3': Buffer.from('ID3 nothing'),
    'shapes.glb': shapes(),
    'moving.glb': shapes(png(64), undefined, true),
    'everything.glb': everything(),
    'damaged.glb': shapes().subarray(0, 900),
    'outside.glb': shapes(undefined, j => (j.images = [{ uri: 'https://evil.example/a.png' }])),
    'packed.glb': shapes(undefined, j => (j.extensionsRequired = ['KHR_draco_mesh_compression'])),
    'greedy.glb': shapes(
      undefined,
      j => (j.accessors = [...(j.accessors as object[]), { count: 1e9, type: 'VEC3', componentType: 5126 }]),
    ),
  }
  for (let i = 0; i < LOADS; i++) files[`many${i}.glb`] = shapes(i % 2 ? png(64) : undefined)
  for (const [name, data] of Object.entries(files)) fs.writeFileSync(path.join(tmp, 'data/media', name), data)
  const chats = {
    Words: [],
    Sounds: ['tone.wav', 'other.wav', 'broken.mp3'],
    Shapes: ['shapes.glb'],
    Moving: ['moving.glb'],
    Everything: ['everything.glb'],
    Refused: ['damaged.glb', 'outside.glb', 'packed.glb', 'greedy.glb', 'gone.glb'],
    Many: Array.from({ length: LOADS }, (_, i) => `many${i}.glb`),
  }
  const seed = `const db = await import('./server/db.ts')
    for (const [name, media] of ${JSON.stringify(Object.entries(chats))}) {
      const c = db.createChat('agent', name)
      db.addMessage(c.id, 'user', [{ type: 'text', text: 'Please make it.' }])
      db.addMessage(c.id, 'assistant', [{ type: 'tool', id: 'k', name: 'service__make', state: 'done', ms: 9000,
        args: { text: 'A box, a CONE and a ball' }, result: 'Made it.', media }])
    }`
  execFileSync('node', ['--no-warnings', '--input-type=module', '-e', seed], { cwd: root, env })
  app = spawn('node', ['server/index.ts'], { cwd: root, env, stdio: ['ignore', 'pipe', 'inherit'] })
  await new Promise<void>((ok, no) => {
    app.stdout!.on('data', d => String(d).includes('running') && ok())
    app.on('exit', c => no(new Error(`The app ended with code ${c}`)))
  })
  browser = await chromium.launch({
    executablePath: chrome,
    args: ['--disable-gpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--mute-audio'],
  })
})
after(async () => {
  await browser?.close()
  if (app && app.exitCode === null && app.signalCode === null)
    await new Promise(ok => {
      app.once('exit', ok)
      app.kill()
    })
  fs.rmSync(tmp, { recursive: true, force: true })
})

/** A window of the app with one chat open. */
async function open(chat: string, look: BrowserContextOptions = {}, first?: () => void) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce', ...look })
  if (first) await context.addInitScript(first)
  const page = await context.newPage()
  page.setDefaultTimeout(20_000)
  page.on('pageerror', e => faults.push(e.message))
  page.on('console', m => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && faults.push(m.text()))
  page.on('request', r => asked.push(r.url()))
  await page.goto(fs.readFileSync(path.join(tmp, 'data/run/link'), 'utf8'))
  await page.getByLabel('Message').waitFor()
  if ((look.viewport?.width ?? 1280) < 860) await page.getByRole('button', { name: 'Show sidebar' }).click()
  await page.getByText(chat, { exact: true }).first().click()
  await page.getByText('Please make it.').waitFor()
  return page
}
const done = (page: Page) => page.context().close()
const model = (page: Page) => page.getByRole('application')
/** What the middle of the drawing looks like now, once it rests. The edges fade where the chat scrolls. */
async function look(l: Locator) {
  await l.page().waitForTimeout(400)
  const { x, y, width, height } = (await l.boundingBox())!
  const clip = { x: x + width / 4, y: y + height / 4, width: width / 2, height: height / 2 }
  return (await l.page().screenshot({ clip })).toString('base64')
}

test('the code for 3D models loads only when there is one', { skip }, async () => {
  const page = await open('Words')
  await page.waitForTimeout(300)
  assert.ok(!asked.some(u => /model-stage/.test(u)))
  await page.getByText('Shapes', { exact: true }).first().click()
  await model(page).waitFor()
  assert.ok(asked.some(u => /model-stage/.test(u)))
  await done(page)
})
test('a model is drawn, turns, zooms and goes back, by pointer and by keyboard', { skip }, async () => {
  const page = await open('Shapes')
  const m = model(page)
  await m.waitFor()
  const first = await look(m)
  const box = (await m.boundingBox())!
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 3]
  await page.mouse.move(x, y)
  await page.mouse.wheel(0, -200)
  assert.equal(await look(m), first, 'the wheel scrolls the page until the model is pressed')
  await page.mouse.down()
  await page.mouse.move(x + 90, y + 20, { steps: 4 })
  await page.mouse.up()
  const turned = await look(m)
  assert.notEqual(turned, first)
  await page.mouse.wheel(0, -200)
  assert.notEqual(await look(m), turned, 'now the wheel zooms')
  await page.keyboard.press('0')
  assert.equal(await look(m), first)
  let before = first
  for (const key of ['ArrowLeft', 'ArrowUp', '+', 'Shift+ArrowRight', '-']) {
    await page.keyboard.press(key)
    const now = await look(m)
    assert.notEqual(now, before, key)
    before = now
  }
  await page.getByRole('button', { name: 'Back to the first view' }).click()
  await page.mouse.move(2, 2)
  await page.getByRole('button', { name: 'Zoom in' }).click()
  await page.getByRole('button', { name: 'Zoom out' }).click()
  assert.notEqual(await look(m), before)
  const saved = page.waitForEvent('download')
  await page.getByRole('link', { name: 'Download' }).click()
  assert.equal((await saved).suggestedFilename(), 'a-box-a-cone-and-a-ball.glb')
  await done(page)
})
test('the full window shows the same model without loading it again', { skip }, async () => {
  const page = await open('Shapes')
  await model(page).waitFor()
  await model(page).press('ArrowLeft')
  const before = asked.length
  await page.getByRole('button', { name: 'Full window' }).click()
  const dialog = page.getByRole('dialog', { name: '3D model' })
  await dialog.getByRole('application').waitFor()
  await page.waitForTimeout(300)
  assert.equal(await page.locator('.model canvas').count(), 1)
  assert.deepEqual(await page.evaluate(inspect), [])
  const wide = (await dialog.locator('canvas').boundingBox())!.width
  assert.ok(wide > 1000, `${wide}`)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  assert.equal(await page.locator('.thread canvas').count(), 1)
  assert.ok((await page.locator('.thread canvas').boundingBox())!.width < 800)
  assert.ok(!asked.slice(before).some(u => u.includes('.glb')))
  await done(page)
})
test('a model with movement rests until it is asked to move', { skip }, async () => {
  // The second one also has bones, copies, a shape that changes and every kind of piece.
  for (const chat of ['Moving', 'Everything']) {
    const page = await open(chat)
    await model(page).waitFor()
    const first = await look(model(page))
    assert.equal(await look(model(page)), first)
    await page.getByRole('button', { name: 'Play movement' }).click()
    assert.notEqual(await look(model(page)), first)
    await page.getByRole('button', { name: 'Pause movement' }).click()
    assert.equal(await look(model(page)), await look(model(page)))
    await done(page)
  }
})
test('a model that rests is not drawn again and again', { skip }, async () => {
  const page = await open('Shapes', { reducedMotion: 'no-preference' }, () => {
    const real = requestAnimationFrame
    Object.assign(window, { frames: 0 })
    window.requestAnimationFrame = f => {
      ;(window as unknown as { frames: number }).frames++
      return real(f)
    }
  })
  const frames = () => page.evaluate(() => (window as unknown as { frames: number }).frames)
  await model(page).waitFor()
  const start = await frames()
  await model(page).press('ArrowLeft')
  await page.waitForTimeout(3000)
  const still = await frames()
  assert.ok(still > start + 5, 'it turned smoothly')
  await page.waitForTimeout(600)
  assert.equal(await frames(), still)
  await done(page)
})
test('only a few models are awake, and one far away leaves a picture', { skip }, async () => {
  const page = await open('Many')
  const all = page.locator('.thread .model')
  const awake = () => page.locator('.model canvas').count()
  for (let i = LOADS - 1; i >= 0; i--) {
    await all.nth(i).scrollIntoViewIfNeeded()
    await all.nth(i).locator('canvas').waitFor()
    assert.ok((await awake()) <= 3)
  }
  assert.equal(
    await all
      .nth(LOADS - 1)
      .locator('canvas')
      .count(),
    0,
  )
  await all
    .nth(LOADS - 1)
    .locator('img')
    .waitFor()
  await all.nth(LOADS - 1).scrollIntoViewIfNeeded()
  await all
    .nth(LOADS - 1)
    .locator('canvas')
    .waitFor()
  await page.getByText('Words', { exact: true }).first().click()
  await page.waitForTimeout(200)
  assert.equal(await awake(), 0)
  await done(page)
})
test('many models on one screen: the ones that rest wake when pressed', { skip }, async () => {
  const page = await open('Many', { viewport: { width: 700, height: 4200 } })
  const wake = page.getByRole('button', { name: 'Show in 3D' })
  await wake.first().waitFor()
  await page.waitForFunction(() => document.querySelectorAll('.model canvas').length === 3)
  await page.waitForFunction(n => document.querySelectorAll('.model > .button').length === n, LOADS - 3)
  assert.equal(await page.locator('.thread .model > img').count(), LOADS - 3)
  await wake.first().click()
  await page.waitForFunction(n => document.querySelectorAll('.model > .button').length === n, LOADS - 3)
  await page.waitForFunction(() => document.querySelectorAll('.model canvas').length === 3)
  await done(page)
})
test('a model that can not be shown says why, and can still be downloaded', { skip }, async () => {
  const page = await open('Refused', { viewport: { width: 1000, height: 1600 } })
  for (const why of [/is damaged/, /at other addresses/, /is compressed/, /too large to show/, /no longer exists/])
    await page.getByRole('alert').filter({ hasText: why }).waitFor()
  assert.equal(await page.getByRole('link', { name: 'Download' }).count(), 5)
  assert.deepEqual(await page.evaluate(inspect), [])
  await done(page)
})
test('without 3D drawing there is a clear message', { skip }, async () => {
  const page = await open('Shapes', {}, () => {
    HTMLCanvasElement.prototype.getContext = () => null
  })
  await page.getByRole('alert').filter({ hasText: 'switched off in this window' }).waitFor()
  await page.getByRole('link', { name: 'Download' }).waitFor()
  await done(page)
})
test('when the graphics card gives up, the model can be shown again', { skip }, async () => {
  const page = await open('Shapes')
  await model(page).waitFor()
  await page.locator('.model canvas').evaluate((c: HTMLCanvasElement) => {
    c.getContext('webgl2')!.getExtension('WEBGL_lose_context')!.loseContext()
  })
  await page.getByRole('button', { name: 'Show in 3D' }).click()
  await model(page).waitFor()
  await done(page)
})

test('a sound plays, jumps, pauses, and makes room for another', { skip }, async () => {
  const page = await open('Sounds')
  const place = page.getByRole('slider', { name: 'Position in the sound' })
  await page.getByText('0:00 / 0:02').waitFor()
  await page.getByText('0:00 / 1:10').waitFor()
  await page.getByRole('button', { name: 'Play', exact: true }).nth(1).click()
  await page.getByRole('button', { name: 'Pause', exact: true }).waitFor()
  await place.nth(1).focus()
  await page.keyboard.press('PageUp')
  assert.match((await place.nth(1).getAttribute('aria-valuetext'))!, /^0:0[78] of 1:10$/)
  await page.getByRole('button', { name: 'Play', exact: true }).first().press('Enter')
  await page.waitForTimeout(300)
  assert.equal(await page.getByRole('button', { name: 'Pause', exact: true }).count(), 1, 'one at a time')
  await page.getByRole('button', { name: 'Pause', exact: true }).waitFor({ state: 'detached' })
  await page.getByText("This sound can't be played here.").waitFor()
  assert.equal(await page.getByRole('link', { name: 'Download' }).count(), 3)
  await done(page)
})
test('nothing is cut off, crooked or hard to read', { skip }, async () => {
  for (const colorScheme of ['light', 'dark'] as const)
    for (const width of [400, 1280])
      for (const chat of ['Sounds', 'Moving']) {
        const page = await open(chat, { colorScheme, viewport: { width, height: 820 } })
        if (chat === 'Moving') await model(page).waitFor()
        else await page.getByText('0:00 / 1:10').waitFor()
        await page.waitForTimeout(200)
        assert.deepEqual(await page.evaluate(inspect), [], `${chat}, ${colorScheme}, ${width}`)
        await done(page)
      }
})
test('nothing went wrong unseen, and nothing was asked from outside', { skip }, () => {
  assert.deepEqual(faults, [])
  assert.deepEqual(
    asked.filter(u => !u.startsWith(base) && !u.startsWith('blob:') && !u.startsWith('data:')),
    [],
  )
})
