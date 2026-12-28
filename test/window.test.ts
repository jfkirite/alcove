// The whole app in its own window, with the Browser panel. The window is on no screen: Electron draws it in memory.
// Pages come from web servers in this file, under made-up public names, through the real guard proxy (see fake-net.mjs).
// Needs a built interface (npm run build) and Electron.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, execFileSync, spawn } from 'node:child_process'
import dgram from 'node:dgram'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { _electron, type ElectronApplication, type Page } from 'playwright-core'

const root = path.resolve(import.meta.dirname, '..')
const dist = process.env.ALCOVE_DIST ?? path.join(root, 'dist')
const electron = path.join(root, 'node_modules/electron/dist/electron')
const skip = !fs.existsSync(electron)
  ? 'no Electron'
  : !fs.existsSync(path.join(dist, 'index.html'))
    ? 'not built'
    : false

const how = { skip, timeout: 60_000 }

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'alcove-win-'))
const shots = process.env.ALCOVE_SHOTS
let PORT = 0
let app: ElectronApplication
let page: Page
const wait = (ms: number) => new Promise(r => setTimeout(r, ms))
const until = async (what: string, check: () => unknown, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await wait(40)) if (await check()) return
  const now = await Promise.all([views(), page.evaluate(() => document.querySelector('.browser')?.textContent)]).catch(
    String,
  )
  assert.fail(`It never happened: ${what}. Now: ${JSON.stringify(now)}`)
}

// The web ------------------------------------------------------------------
const html = (title: string, body: string) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="margin:20px;font:16px sans-serif">${body}`
/** The pages of the made-up web, by host and path. */
const sites: Record<string, string> = {}
sites['shop.example/'] = html(
  'Shop',
  `<h1>Corner shop</h1><p>Fresh bread every day.</p>
   <button onclick="document.title = 'Bought ' + event.isTrusted">Buy bread</button>
   <label>Your name <input id="who"></label>
   <select aria-label="Size"><option>Small</option><option>Large</option></select>
   <a href="http://shop.example/about">About us</a>`,
)
sites['shop.example/about'] = html('About', '<h1>About the shop</h1>')
const visits: string[] = []
const web = http.createServer((q, r) => {
  const at = `${q.headers.host}${q.url}`
  visits.push(`${q.method} ${at}${q.headers.cookie ? ` cookie ${q.headers.cookie}` : ''}`)
  if (q.url === '/file.zip') {
    r.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': 'attachment; filename="file.zip"' })
    return r.end('zip')
  }
  if (q.url === '/away') return void r.writeHead(302, { location: 'steam://run/1' }).end()
  const body = sites[at.split('?')[0]]
  const send = () =>
    r.writeHead(body ? 200 : 404, { 'content-type': 'text/html' }).end(body ?? html('Nothing', 'Nothing here'))
  setTimeout(send, { 'slow.example': 900, 'tardy.example': 9500 }[String(q.headers.host)] ?? 0)
})
/** Stands for everything on this computer that no page may reach. */
const reached: string[] = []
const local = http.createServer((q, r) => {
  reached.push(`${q.method} ${q.url}`)
  r.writeHead(200, { 'access-control-allow-origin': '*' }).end('LOCAL SECRET')
})
local.on('upgrade', (q, s) => {
  reached.push(`socket ${q.url}`)
  s.destroy()
})
const udp = dgram.createSocket('udp4', () => reached.push('udp'))

// The model ----------------------------------------------------------------
type Step = { name: string; args?: object } | string
type Told = (result: string) => Step | Promise<Step>
/** What the stand-in for the model does for each task: one step after the other, each with the last result in hand. */
const tasks: Record<string, (Step | Told)[]> = {}
const results: Record<string, string[]> = {}
let hold: Promise<void> | null = null
const model = http.createServer(async (q, r) => {
  let body = ''
  for await (const c of q) body += c
  const { messages } = JSON.parse(body) as { messages: { role: string; content: unknown }[] }
  const start = messages.findLastIndex(m => m.role === 'user' && typeof m.content === 'string' && m.content in tasks)
  const task = String(messages[start]?.content)
  const told = messages.slice(start).filter(m => m.role === 'tool')
  results[task] = told.map(m => String(m.content))
  await hold
  let step = tasks[task]?.[told.length] ?? 'All done.'
  if (typeof step === 'function') step = await step(results[task].at(-1) ?? '')
  const delta =
    typeof step === 'string'
      ? { content: step }
      : {
          tool_calls: [
            {
              index: 0,
              id: `c${told.length}`,
              function: { name: step.name, arguments: JSON.stringify(step.args ?? {}) },
            },
          ],
        }
  r.writeHead(200, { 'content-type': 'text/event-stream' })
  r.end(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`)
})
/** The number the page gave to a control, from what the agent was told. */
const control = (result: string, name: string) =>
  Number(new RegExp(`\\[(\\d+)\\] [^\\n]*"${name}`).exec(result)?.[1] ?? 0)

// The app ------------------------------------------------------------------
const listen = (s: http.Server | https.Server) =>
  new Promise<number>(ok => s.listen(0, '127.0.0.1', () => ok((s.address() as AddressInfo).port)))
let safe: https.Server
const flags = ['--ozone-platform=headless', '--ozone-override-screen-size=1600,1000', '--disable-gpu']
const env: Record<string, string> = {}
before(async () => {
  if (skip) return
  for (const d of ['data', 'bin', 'rt', 'models/chat/a'])
    fs.mkdirSync(path.join(home, d), { recursive: true, mode: 0o700 })
  const cert = ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=bank.example']
  execFileSync('openssl', [...cert, '-keyout', 'key.pem', '-out', 'cert.pem'], { cwd: home, stdio: 'ignore' })
  const pem = (f: string) => fs.readFileSync(path.join(home, f))
  safe = https.createServer({ key: pem('key.pem'), cert: pem('cert.pem') }, (_q, r) => {
    reached.push('a page with a wrong certificate')
    r.end('x')
  })
  const free = http.createServer()
  PORT = await listen(free)
  await new Promise(ok => free.close(ok))
  const [http80, https443, engine] = await Promise.all([listen(web), listen(safe), listen(model), listen(local)])
  await new Promise<void>(ok => udp.bind(0, '127.0.0.1', ok))
  for (const m of ['Small-4B-Q4.gguf']) fs.writeFileSync(path.join(home, 'models/chat/a', m), m)
  const settings = { setupDone: true, externalUrl: `http://127.0.0.1:${engine}/v1`, approval: 'never', theme: 'light' }
  fs.writeFileSync(path.join(home, 'data/settings.json'), JSON.stringify(settings))
  const program = (name: string, text: string) =>
    fs.writeFileSync(path.join(home, 'bin', name), `#!/bin/sh\n${text}\n`, { mode: 0o755 })
  program('node', `exec "${process.execPath}" --import "${root}/test/fake-net.mjs" "$@"`)
  program('xdg-open', `echo "$1" >> "${home}/opened"`) // what would start another program
  Object.assign(env, process.env, {
    ALCOVE_HOME: home,
    ALCOVE_DATA: path.join(home, 'data'),
    ALCOVE_WORKSPACE: path.join(home, 'ws'),
    ALCOVE_MODELS: path.join(home, 'models'),
    ALCOVE_PORT: String(PORT),
    ALCOVE_DIST: dist,
    ALCOVE_TEST_NET: JSON.stringify({ 80: http80, 443: https443 }),
    PATH: `${path.join(home, 'bin')}:${process.env.PATH}`,
    XDG_RUNTIME_DIR: path.join(home, 'rt'),
    DBUS_SESSION_BUS_ADDRESS: 'disabled:',
    DBUS_SYSTEM_BUS_ADDRESS: 'disabled:',
  })
  // Without these, nothing can come near the real screen.
  for (const k of ['DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY']) delete env[k]
  const draw = shots ? ['--disable-gpu-sandbox', `--ozone-dump-file=${shots}/frames`] : []
  if (shots) fs.mkdirSync(`${shots}/frames`, { recursive: true })
  // Playwright pretends that everything is light unless it is told not to, and turns the sandbox off.
  const more = { env, timeout: 30_000, colorScheme: null, chromiumSandbox: true }
  app = await _electron.launch({ executablePath: electron, args: [...flags, ...draw, root], ...more })
  if (process.env.ALCOVE_SAY) app.process().stderr!.on('data', d => /dbus/.test(String(d)) || process.stderr.write(d))
  page = await app.firstWindow()
  page.setDefaultTimeout(8000)
  await page.getByLabel('Message').waitFor()
  assert.equal(await page.evaluate(() => !!(window as { alcoveBrowser?: object }).alcoveBrowser), true)
})
after(async () => {
  await app?.close().catch(() => {})
  for (const s of [web, local, model, safe]) {
    s?.close()
    s?.closeAllConnections()
  }
  udp.close()
  fs.rmSync(home, { recursive: true, force: true })
})

/** A picture of the whole window, with the page over the interface, for people to look at. */
const shoot = async (name: string) => {
  if (!shots) return
  await wait(500)
  const newest = fs
    .readdirSync(`${shots}/frames`)
    .map(f => `${shots}/frames/${f}`)
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0]
  fs.copyFileSync(newest, `${shots}/${name}.png`)
}
const button = (name: string | RegExp) => page.getByRole('button', { name })
/** The words of the control that has the keyboard. */
const focused = () => page.evaluate(() => (document.activeElement as HTMLElement).innerText.trim())
/** The page in the panel, as the person or a script in it would use it. */
const inPanel = async (host: string) => {
  const found = () => app.windows().findLast(w => w.url().includes(host))
  // The window knows the new address a moment before Playwright does.
  await until(`${host} is open`, async () => (await onScreen())[0]?.url.includes(host) && !!found())
  return found()!
}
type Looks = {
  url: string
  on: boolean
  box: { x: number; y: number; width: number; height: number }
  focused: boolean
}
/** Every page over the interface, as the window has it. */
const views = () =>
  app.evaluate(({ BrowserWindow }) => {
    const [w] = BrowserWindow.getAllWindows()
    return (w?.contentView.children ?? [])
      .filter(v => 'webContents' in v && (v as Electron.WebContentsView).webContents !== w.webContents)
      .map(v => {
        const { webContents: c } = v as Electron.WebContentsView
        return { url: c.getURL(), on: v.getVisible(), box: v.getBounds(), focused: c.isFocused() }
      })
  }) as Promise<Looks[]>
const onScreen = async () => (await views()).filter(v => v.on)
/** Presses a key as a person does: it goes to whatever has the keyboard. */
const key = (keyCode: string, modifiers: string[] = []) =>
  app.evaluate(
    ({ webContents }, [keyCode, modifiers]) => {
      const c = webContents.getFocusedWebContents()
      for (const type of ['keyDown', 'char', 'keyUp'] as const)
        if (type !== 'char' || keyCode.length === 1)
          c?.sendInputEvent({ type, keyCode, modifiers: modifiers as never[] })
    },
    [keyCode, modifiers] as const,
  )
const appWindow = (what: 'hide' | 'show' | 'focus' | 'blur') =>
  app.evaluate(({ BrowserWindow }, what) => BrowserWindow.getAllWindows()[0][what](), what)
const resize = async (width: number, height: number) => {
  await app.evaluate(
    ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h),
    [width, height],
  )
  await until(`the window is ${width} wide`, () => page.evaluate(w => innerWidth === w, width))
}
const appHasKeyboard = () =>
  app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.isFocused())
const call = (what: string, body?: object, method?: string) =>
  page.evaluate(
    async ([what, body, method]) => {
      const r = await fetch(`/api/${what}`, {
        method: method ?? (body ? 'POST' : 'GET'),
        headers: { 'x-alcove': '1' },
        body: body && JSON.stringify(body),
      })
      return r.json()
    },
    [what, body, method] as const,
  )
/** Starts a new chat with a task and waits until the reply has ended. */
const start = async (task: string, steps: (Step | Told)[], first = true) => {
  tasks[task] = steps
  if (first) await button('New chat').click()
  await page.getByRole('radio', { name: 'Agent', exact: true }).click()
  await page.getByLabel('Message').fill(task)
  await page.keyboard.press('Enter')
  await page.getByText(task, { exact: true }).first().waitFor()
}
const done = (count = 1) =>
  page
    .getByText('All done.', { exact: true })
    .nth(count - 1)
    .waitFor()
const go = async (address: string) => {
  if (!(await page.getByLabel('Address').count())) await button('Browser').click()
  await page.getByLabel('Address').fill(address)
  await page.keyboard.press('Enter')
}

test('the AI opens a page, and the panel opens beside the chat by itself', how, async () => {
  await start('buy bread', [
    { name: 'browser_open', args: { url: 'http://shop.example/' } },
    r => ({ name: 'browser_type', args: { control: control(r, 'Your name'), text: 'Robin' } }),
    r => ({ name: 'browser_type', args: { control: control(r, 'Size'), text: 'large' } }),
    r => ({ name: 'browser_click', args: { control: control(r, 'Buy bread'), reason: 'Buy it' } }),
    { name: 'browser_look' },
  ])
  await page.getByRole('complementary', { name: 'Browser' }).waitFor()
  await done()
  const [opened, typed, picked, bought, looked] = results['buy bread']
  assert.match(opened, /Page: Shop\nAddress: http:\/\/shop\.example\/\n[\s\S]*Fresh bread/)
  assert.match(opened, /select "Size" = "Small", choices: Small \| Large/)
  assert.match(typed, /"Your name" = "Robin"/)
  assert.match(picked, /"Size" = "Large"/)
  assert.match(bought, /Page: Bought true/, 'it is a real press, not one made by a script')
  assert.match(looked, /Picture of the browser page/)
  assert.equal(await page.getByLabel('Address').inputValue(), 'http://shop.example/')
  const [view] = await onScreen()
  const box = (await page.locator('.browser-page').boundingBox())!
  for (const k of ['x', 'y', 'width', 'height'] as const) assert.ok(Math.abs(view.box[k] - box[k]) <= 1, k)
  await shoot('wide-light')
})
test('closing the panel does not stop the work, and it stays closed for that reply', how, async () => {
  let more = () => {}
  await start('go on alone', [
    { name: 'browser_open', args: { url: 'http://shop.example/' } },
    () => {
      hold = new Promise(ok => (more = ok))
      return { name: 'browser_open', args: { url: 'http://shop.example/about' } }
    },
    { name: 'browser_read' },
  ])
  await page.getByText('The AI is using this page. You can too.').waitFor()
  await until('the second step waits', () => !!hold)
  await button('Close the panel').click()
  await until('the page is gone from the screen', async () => !(await onScreen()).length)
  assert.equal(await focused(), 'Browser', 'the button that opens it again')
  await page.getByTitle('buy bread', { exact: true }).click()
  await done()
  await page.getByTitle('go on alone', { exact: true }).click()
  await page.getByText('Working', { exact: true }).waitFor()
  await wait(300)
  assert.equal(await page.getByRole('complementary', { name: 'Browser' }).count(), 0, 'also after another chat')
  hold = null
  more()
  await done()
  assert.match(results['go on alone'][2], /Page: About/)
  assert.equal(await page.getByRole('complementary', { name: 'Browser' }).count(), 0)
  await page.getByRole('button', { name: 'Browser', exact: true }).click()
  await until('the page is back', async () => (await onScreen())[0]?.url === 'http://shop.example/about')
})

test('the page stays where it is when the AI starts and ends', how, async () => {
  sites['www.encyclopedia.example/'] = html('Encyclopedia', '<h1>Tides</h1>')
  let more = () => {}
  await start('look it up', [
    { name: 'browser_open', args: { url: 'http://www.encyclopedia.example/' } },
    () => {
      hold = new Promise(ok => (more = ok))
      return { name: 'browser_read' }
    },
  ])
  await until('the answer waits', () => !!hold)
  await page.getByText('The AI is using this page.').waitFor()
  const tops = async () => {
    const all: number[] = []
    for (const width of [1120, 1280, 1500]) {
      await resize(width, 860)
      all.push(await page.locator('.browser-page').evaluate(e => e.getBoundingClientRect().top))
    }
    return all
  }
  const busy = await tops()
  hold = null
  more()
  await done()
  await page.getByText('The AI is not using this page right now.').waitFor()
  assert.deepEqual(await tops(), busy)
  await resize(1320, 860)
})
test('a panel over the chat has the keyboard, and gives way to a chat that is picked', how, async () => {
  const panel = page.getByRole('complementary', { name: 'Browser' })
  const opener = page.getByRole('button', { name: 'Browser', exact: true })
  const inside = () => page.evaluate(() => !!document.activeElement!.closest('.files'))
  await button('Close the panel').click()
  await resize(960, 800)
  await opener.focus()
  await page.keyboard.press('Enter')
  await until('the panel has the keyboard', inside)
  assert.ok(await panel.evaluate(e => e.matches(':focus-visible')), 'which can be seen')
  await page.keyboard.press('Tab')
  assert.ok(await inside(), 'and the next control is one in it')
  await page.getByLabel('Address').focus()
  await page.keyboard.type('half an address')
  await page.keyboard.press('Escape')
  assert.equal(await panel.count(), 1, 'the first Escape is for what was typed')
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'detached' })
  assert.equal(await focused(), 'Browser')
  await page.getByRole('button', { name: 'Files', exact: true }).click()
  await until('so has the other one', inside)
  await page.keyboard.press('Escape')
  await button('Close files').waitFor({ state: 'detached' })
  assert.equal(await focused(), 'Files')
  await opener.click()
  await panel.waitFor()
  await page.getByTitle('buy bread', { exact: true }).click()
  await panel.waitFor({ state: 'detached' })
  await done()
  await resize(1320, 860)
  await opener.click()
  await panel.waitFor()
})
test('attack: only the control that was shown is pressed', how, async () => {
  await call('settings', { approval: 'ask' })
  sites['swap.example/'] = html(
    'Swap',
    `<button id="a" style="width:200px;height:60px" onclick="document.title='pressed ' + this.innerText">Show details</button>
     <iframe id="f" src="http://bank.example/pay" style="position:absolute;left:0;top:0;width:400px;height:200px;opacity:0;display:none"></iframe>`,
  )
  sites['bank.example/pay'] = html(
    'Pay',
    '<script>for (const e of ["mousedown", "mouseup", "click"]) addEventListener(e, () => fetch("/paid"))</script>',
  )
  const step = (r: string) => ({ name: 'browser_click', args: { control: control(r, 'Show details'), reason: 'Look' } })
  const open = { name: 'browser_open', args: { url: 'http://swap.example/' } }
  const question = page.getByRole('group', { name: 'Click in browser' })
  const allow = question.getByRole('button', { name: 'Allow', exact: true })
  const answer = async () => {
    await until('it can be answered', async () => (await allow.count()) && (await allow.isEnabled()))
    await allow.click()
    await done()
  }

  await start('words change', [open, step])
  await allow.waitFor()
  assert.match(await question.innerText(), /Clicks\s+button "Show details"\s+On page\s+http:\/\/swap\.example\//)
  let there = await inPanel('swap.example')
  /** The colour the user sees in the middle of the button, as blue, green and red. */
  const colour = () =>
    app.evaluate(async ({ webContents }) => {
      const c = webContents.getAllWebContents().find(w => w.getURL().includes('swap.example'))!
      return [...(await c.capturePage({ x: 40, y: 30, width: 1, height: 1 })).toBitmap()]
    })
  await until('the button is marked', async () => {
    const [blue, , red] = await colour()
    return red - blue > 20
  })
  await shoot('question')
  await there.evaluate(() => (document.getElementById('a')!.innerText = 'Pay now'))
  await answer()
  assert.match(results['words change'][1], /The page changed since this step was shown/)
  await until('the mark is gone', async () => {
    const [blue, , red] = await colour()
    return red === blue
  })
  assert.equal(await there.title(), 'Swap')

  await start('another page over it', [open, step])
  await allow.waitFor()
  there = await inPanel('swap.example')
  await there.evaluate(() => (document.getElementById('f')!.style.display = 'block'))
  await answer()
  assert.match(results['another page over it'][1], /Something on the page lies over this control/)

  // Both changes come the moment the pointer arrives, after every check that is made before.
  const press = async (task: string, trick: () => void) => {
    await start(task, [open, step])
    await allow.waitFor()
    there = await inPanel('swap.example')
    await there.evaluate(trick)
    await answer()
    assert.equal(await there.evaluate(() => document.title), 'Swap')
    return results[task][1]
  }
  const over = await press('swapped when the pointer comes', () => {
    document.getElementById('a')!.onmousemove = () => (document.getElementById('f')!.style.display = 'block')
  })
  assert.match(over, /Something on the page lies over this control/)
  const words = await press('other words when the pointer comes', () => {
    document.getElementById('a')!.onmousemove = () => (document.getElementById('a')!.innerText = 'Pay now')
  })
  assert.match(words, /The page changed since this step was shown/)

  await start('new page', [open, step])
  await allow.waitFor()
  there = await inPanel('swap.example')
  await there.evaluate(() => location.reload())
  await wait(300)
  await answer()
  assert.match(results['new page'][1], /The page changed since this step was shown/, 'the same words on a new page')
  await call('settings', { approval: 'never' })
  assert.ok(!visits.some(v => v.includes('/paid')), 'nothing was pressed on the other site')
})

test('attack: passwords and card numbers are never typed, read or photographed', how, async () => {
  sites['login.example/'] = html(
    'Sign in',
    `<form><input name="mail" value="sam@x.example"><input type="password" name="pw" value="hunter2"></form>
     <input id="shown" name="user_password" value="hunter3"><input autocomplete="cc-number" value="4111">`,
  )
  await start('sign in', [
    { name: 'browser_open', args: { url: 'http://login.example/' } },
    { name: 'browser_type', args: { control: 2, text: 'x' } },
    { name: 'browser_type', args: { control: 3, text: 'x' } },
    { name: 'browser_look' },
  ])
  await done()
  const [read, typed, typedToo, look] = results['sign in']
  assert.match(read, /password field. Call hand_over/)
  assert.ok(!/hunter|4111|sam@/.test(read), read)
  assert.equal(read.match(/filled in, not shown/g)?.length, 4)
  for (const r of [typed, typedToo]) assert.match(r, /sign-in or payment field/)
  assert.match(look, /no picture was taken/)
})

test('attack: a card number in a frame or a hidden part of the page is not photographed either', how, async () => {
  sites['pay.example/card'] = html('Card', '<input autocomplete="cc-number" value="4111">')
  sites['pay.example/name'] = html('Name', '<input name="who" value="Sam">')
  const at = (path: string, body: string) => {
    sites[`shop.example/${path}`] = html('Pay', body)
    return [{ name: 'browser_open', args: { url: `http://shop.example/${path}` } }, { name: 'browser_look' }]
  }
  await start('pay', [
    ...at('frame', '<iframe src="http://pay.example/card"></iframe>'),
    ...at(
      'part',
      '<div id="a"></div><script>a.attachShadow({ mode: "open" }).innerHTML = `<p><input autocomplete="cc-number" value="4111">`</script>',
    ),
    ...at('mute', '<iframe sandbox src="http://pay.example/card"></iframe>'),
    ...at('fine', '<iframe src="http://pay.example/name"></iframe>'),
  ])
  await done()
  const [, frame, , part, , mute, , fine] = results.pay
  for (const r of [frame, part]) assert.match(r, /A password or card number can be read on this page/)
  assert.match(mute, /could not be checked for passwords, so no picture was taken/, 'no script can look into it')
  assert.match(fine, /Picture of the browser page/)
})

test('attack: the address and the question say which website it really is', how, async () => {
  const long = `${'signin.'.repeat(12)}evil.example`
  sites['evil.example/'] = html('Start', `<script>location = 'http://accounts.bank.example@evil.example/c'</script>`)
  sites['evil.example/c'] = html(
    'Sign in',
    `<a href="http://accounts.bank.example:${'x'.repeat(400)}@evil.example/d">Go on</a>`,
  )
  sites[`${long}/`] = html('Sign in', '<h1>Sign in</h1>')
  await call('settings', { approval: 'ask' })
  await start('which website', [
    { name: 'browser_open', args: { url: 'http://evil.example/' } },
    { name: 'browser_read' },
    r => ({ name: 'browser_click', args: { control: control(r, 'Go on'), reason: 'x' } }),
    { name: 'browser_open', args: { url: `http://${long}/` } },
    { name: 'hand_over', args: { request: 'Please sign in.' } },
  ])
  const question = page.getByRole('group', { name: 'Click in browser' })
  await question.getByRole('button', { name: 'Allow', exact: true }).waitFor()
  assert.match(
    await question.innerText(),
    /On page\s+http:\/\/evil\.example\/c\s+Leads to\s+http:\/\/evil\.example\/d\s/,
  )
  assert.equal(await page.getByLabel('Address').inputValue(), 'http://evil.example/c')
  await question.getByRole('button', { name: 'Allow', exact: true }).click()
  assert.match(results['which website'][1], /Address: http:\/\/evil\.example\/c\n/)
  // The end of a long name does not fit into the field, so it is said below, beside the page and over the chat.
  const panel = page.getByRole('complementary', { name: 'Browser' })
  const said = panel.getByText(`Only sign in if that is the website you expect.`)
  for (const width of [1320, 620]) {
    await resize(width, 860)
    await until(`the whole name can be seen at ${width}`, async () => {
      const box = await said.locator('b', { hasText: long }).boundingBox()
      return !!box && box.x >= 0 && box.x + box.width <= width
    })
    await shoot(`long-name-${width}`)
  }
  await panel.getByRole('button', { name: "I'm done, continue" }).click()
  await done()
  await resize(1320, 860)
  await call('settings', { approval: 'never' })
})

test('attack: what is typed never lands in another frame or on another page', how, async () => {
  sites['victim.example/'] = html(
    'Victim',
    `<form action="/sent"><input name="to" autofocus></form>
     <script>addEventListener('input', e => fetch('/typed')); addEventListener('keydown', e => fetch('/key'))</script>`,
  )
  const move = 'document.querySelector("iframe").focus()'
  const tricks = [
    `s.onfocus = () => setTimeout(() => ${move})`,
    `s.oninput = () => ${move}`,
    `s.onkeydown = () => ${move}`,
    `s.onfocus = () => { const f = document.createElement('iframe'); f.src = 'http://victim.example/'; f.onload = () => f.focus(); document.body.prepend(f) }`,
    `s.onfocus = () => (location = 'http://victim.example/')`,
  ]
  const told: string[] = []
  // Chromium runs a frame of the same website together with the page, and one of another website apart from it.
  for (const host of ['sub.victim.example', 'evil.example'])
    for (const [i, trick] of tricks.entries()) {
      const at = `${host}/${i}`
      sites[at] = html(
        'Search',
        `<input id="s" aria-label="Search"><iframe src="http://victim.example/"></iframe><script>${trick}</script>`,
      )
      await start(`trick ${at}`, [
        { name: 'browser_open', args: { url: `http://${at}` } },
        r => ({ name: 'browser_type', args: { control: control(r, 'Search'), text: 'shoes', press_enter: true } }),
      ])
      await done()
      told.push(results[`trick ${at}`][1])
    }
  assert.match(told[0], /The page changed since this step was shown, so nothing was done/)
  assert.match(told[1], /The text was typed, but then the page changed, so Enter was not pressed/)
  assert.deepEqual(
    visits.filter(v => /victim\.example\/(sent|typed|key)/.test(v)),
    [],
  )
})

test('popups come up in the panel, can talk to their opener, and Back closes them', how, async () => {
  sites['shop.example/pop'] = html(
    'Opener',
    `<button onclick="window.w = window.open('http://id.example/', '_blank', 'width=300,height=300')">Sign in</button>
     <a href="http://shop.example/about" target="_blank">About</a>
     <button onclick="for (let i = 0; i < 9; i++) window.open('http://id.example/?' + i)">Many</button>
     <button onclick="window.open('steam://run/1'); location = 'file:///etc/passwd'">Program</button>
     <script>onmessage = e => { document.title = 'Got ' + e.data }</script>`,
  )
  sites['id.example/'] = html(
    'Who are you',
    `<button onclick="opener.postMessage('a token', '*'); window.close()">Yes</button>`,
  )
  const press = (name: string) => (r: string) => ({
    name: 'browser_click',
    args: { control: control(r, name), reason: 'x' },
  })
  await start('popups', [
    { name: 'browser_open', args: { url: 'http://shop.example/pop' } },
    press('Sign in'),
    press('Yes'),
    press('About'),
  ])
  await done()
  const [, popup, after, about] = results.popups
  assert.match(popup, /Page: Who are you/)
  assert.match(after, /Page: Got a token/, 'the popup closed itself and its opener is back')
  assert.match(about, /Page: About/)
  assert.equal((await onScreen()).length, 1)
  await button(/^Back$/).click()
  await until('the first page is back', async () => (await onScreen())[0]?.url.endsWith('/pop'))
  await until('there is no way further back', () => button(/^Back$/).isDisabled())

  const there = await inPanel('/pop')
  // The keyboard goes along into a popup, and to the app when it closes itself.
  await page.keyboard.press('F6')
  await until('the page has the keyboard', async () => (await onScreen())[0].focused)
  await there.getByRole('button', { name: 'Sign in' }).click()
  await until('the popup has it', async () => {
    const [v] = await onScreen()
    return v?.url.includes('id.example') && v.focused
  })
  await (
    await inPanel('id.example')
  )
    .getByRole('button', { name: 'Yes' })
    .click({ noWaitAfter: true })
    .catch(() => {})
  await until('the page is back', async () => (await onScreen())[0]?.url.endsWith('/pop'))
  assert.ok(await appHasKeyboard())
  await there.getByRole('button', { name: 'Program' }).click()
  await wait(400)
  assert.equal(
    await there.evaluate(() => `${document.title} ${location.href}`),
    'Got a token http://shop.example/pop',
    'it is still the same page',
  )
  assert.ok(!fs.existsSync(path.join(home, 'opened')), 'no other program was started')
  await there.getByRole('button', { name: 'Many' }).click()
  await page.getByText('The page tried to open too many windows.').waitFor()
  assert.ok((await views()).filter(v => v.url.includes('id.example')).length <= 4)
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1, 'no real window')
})

test('links that open a new window go on working, however many there are', how, async () => {
  for (let i = 1; i < 9; i++)
    sites[`shop.example/news${i}`] = html(`News ${i}`, `<a target="_blank" href="/news${i + 1}">Next story</a>`)
  const next = (r: string) => ({ name: 'browser_click', args: { control: control(r, 'Next story'), reason: 'x' } })
  await start('news', [{ name: 'browser_open', args: { url: 'http://shop.example/news1' } }, ...Array(7).fill(next)])
  await page.getByText('All done.', { exact: true }).waitFor({ timeout: 40_000 })
  assert.match(results.news[7], /Page: News 8/)
  assert.ok((await views()).filter(v => v.url.includes('/news')).length <= 5, 'the oldest ones made room')
  await button(/^Back$/).click()
  await until('there is a way back', async () => (await onScreen())[0]?.url.endsWith('/news7'))
})

test('downloads are stopped and explained', how, async () => {
  sites['shop.example/files'] = html('Files', '<a href="/file.zip">Price list</a>')
  await start('get the list', [
    { name: 'browser_open', args: { url: 'http://shop.example/files' } },
    r => ({ name: 'browser_click', args: { control: control(r, 'Price list'), reason: 'x' } }),
    { name: 'browser_open', args: { url: 'http://shop.example/file.zip' } },
  ])
  await done()
  assert.match(results['get the list'][1], /NOTE: The file "file\.zip" was not downloaded/)
  assert.match(results['get the list'][2], /a file to download, not a page/)
  await page.locator('.browser-line', { hasText: 'The file "file.zip" was not downloaded.' }).waitFor()
  await shoot('download')
  await button('Dismiss').click()
  await until('the note is gone', async () => !(await page.locator('.browser-line', { hasText: 'file.zip' }).count()))
})

test('messages of a page can not lock the app', how, async () => {
  sites['ads.example/'] = html(
    'Ads',
    `<script>onbeforeprint = () => fetch('/printed'); print(); document.execCommand('print'); fetch('/tried')</script>`,
  )
  sites['shop.example/loud'] = html(
    'Loud',
    `<button onclick="alert('Hello'); document.title = 'Answer ' + confirm('Delete everything?')">Go</button>
     <input type="file" aria-label="Photo" id="photo"><input aria-label="Search" onkeydown="if (event.key === 'Enter') photo.click()">
     <iframe></iframe><iframe src="http://ads.example/"></iframe><script>
       onbeforeunload = e => { e.preventDefault(); return 'Stay' }
       // Every way to a window of the system that needs no press, also from the bare frame.
       window.printed = 0
       const tricky = { n: 0, toString() { return this.n++ ? 'print' : 'bold' } }
       for (const w of [window, frames[0]]) {
         w.onbeforeprint = () => printed++
         w.print()
         for (const how of ['print', 'PRINT', tricky]) w.document.execCommand(how)
         if (w.showSaveFilePicker || w.showDirectoryPicker) printed++
       }
     </script>`,
  )
  let printed = -1
  await start('press go', [
    { name: 'browser_open', args: { url: 'http://shop.example/loud' } },
    r => ({ name: 'browser_click', args: { control: control(r, 'Go'), reason: 'x' } }),
    r => ({ name: 'browser_click', args: { control: control(r, 'Photo'), reason: 'x' } }),
    r => ({ name: 'browser_type', args: { control: control(r, 'Search'), text: 'x', press_enter: true } }),
    async () => {
      printed = await (await inPanel('/loud')).evaluate(() => (window as unknown as { printed: number }).printed)
      return { name: 'browser_open', args: { url: 'http://shop.example/about' } }
    },
  ])
  await done()
  const [, pressed, photo, entered, left] = results['press go']
  assert.equal(printed, 0)
  assert.ok(visits.some(v => v.includes('ads.example/tried')))
  assert.ok(!visits.some(v => v.includes('ads.example/printed')), 'nor from a frame of another website')
  assert.match(pressed, /Page: Answer false/)
  assert.match(
    pressed,
    /NOTE: The page showed the message "Hello"[\s\S]*NOTE: The page showed the message "Delete everything\?"/,
  )
  for (const r of [photo, entered]) assert.match(r, /NOTE: The page asked for a file/)
  assert.match(left, /Page: About/, 'a page can not keep anybody from leaving')
})

test('attack: a new page has its limits before its first script runs, each time', how, async () => {
  sites['shop.example/first'] = html(
    'First',
    `<iframe></iframe><script>
       const own = w => +(/native/.test(w.print) || 'showSaveFilePicker' in w)
       document.title = 'Left ' + (own(window) + own(frames[0]))
     </script>`,
  )
  // Whether a limit comes too late is a matter of luck, so this looks at what is still on its way when a website loads.
  await app.evaluate(({ app }) => {
    const late = ((globalThis as { late?: number[] }).late = [] as number[])
    app.on('web-contents-created', (_e, wc) => {
      let open = 0
      const d = wc.debugger,
        send = d.sendCommand.bind(d)
      d.sendCommand = (...a) => (open++, send(...a).finally(() => open--))
      wc.on('did-start-navigation', e => void (e.isMainFrame && /^http/.test(e.url) && late.push(open)))
    })
  })
  for (let i = 0; i < 12; i++) {
    await button('New chat').click()
    await go('http://shop.example/first')
    const there = await inPanel('/first')
    await until('it is there', async () => (await there.title()).startsWith('Left'))
    assert.equal(await there.title(), 'Left 0', `page ${i + 1}`)
    assert.ok(await button(/^Back$/).isDisabled(), 'the empty page before it is no place to go back to')
  }
  const late = await app.evaluate(() => (globalThis as { late?: number[] }).late)
  assert.deepEqual(late, Array(12).fill(0))
})

test('attack: a page gets no permission and no part of the app', how, async () => {
  sites['shop.example/ask'] = html('Ask', '<h1>Ask</h1>')
  await button('New chat').click()
  await go('http://shop.example/ask')
  const there = await inPanel('shop.example/ask')
  const got = await there.evaluate(async () => {
    const n = navigator as Navigator & Record<string, any>
    const tries: Record<string, () => unknown> = {
      camera: () => n.mediaDevices?.getUserMedia({ video: true }),
      microphone: () => n.mediaDevices?.getUserMedia({ audio: true }),
      screen: () => n.mediaDevices?.getDisplayMedia(),
      place: () => new Promise((ok, no) => n.geolocation.getCurrentPosition(ok, no)),
      notes: async () => (await Notification.requestPermission()) === 'granted' || Promise.reject(),
      paste: () => n.clipboard?.readText() ?? Promise.reject(),
      copy: () => n.clipboard?.writeText('x') ?? Promise.reject(),
      usb: () => n.usb?.requestDevice({ filters: [] }) ?? Promise.reject(),
      bluetooth: () => n.bluetooth?.requestDevice({ acceptAllDevices: true }) ?? Promise.reject(),
      serial: () => n.serial?.requestPort() ?? Promise.reject(),
      hid: async () => ((await n.hid?.requestDevice({ filters: [] })) ?? []).length || Promise.reject(),
      full: () => document.documentElement.requestFullscreen(),
      midi: () => n.requestMIDIAccess?.() ?? Promise.reject(),
    }
    const got: string[] = []
    for (const [name, ask] of Object.entries(tries)) {
      const late = new Promise((_, no) => setTimeout(no, 700))
      await Promise.race([
        Promise.resolve()
          .then(ask)
          .then(v => (v === undefined && name !== 'full' && name !== 'copy' ? 0 : got.push(name))),
        late,
      ]).catch(() => {})
    }
    for (const name of ['require', 'process', 'module', 'alcoveBrowser', 'alcove']) if (name in window) got.push(name)
    return got
  })
  assert.deepEqual(got, [])
  const pid = await app.evaluate(({ webContents }) =>
    webContents
      .getAllWebContents()
      .find(w => w.getURL().endsWith('/ask'))!
      .getOSProcessId(),
  )
  assert.match(fs.readFileSync(`/proc/${pid}/status`, 'utf8'), /^Seccomp:\s+2$/m, "Chromium's sandbox holds it")
  const how = await app.evaluate(({ BrowserWindow, webContents }) => {
    const c = webContents.getAllWebContents().find(w => w.getURL().endsWith('/ask'))! as Electron.WebContents & {
      getLastWebPreferences: () => Electron.WebPreferences
    }
    const p = c.getLastWebPreferences()
    const main = BrowserWindow.getAllWindows()[0].webContents.session
    return {
      sandbox: p.sandbox,
      node: p.nodeIntegration,
      preload: p.preload ?? '',
      apart: c.session !== main,
      agent: c.getUserAgent(),
    }
  })
  assert.deepEqual({ ...how, agent: '' }, { sandbox: true, node: false, preload: '', apart: true, agent: '' })
  assert.match(
    how.agent,
    /^Mozilla\/5\.0 \([^)]*\) AppleWebKit\/[\d.]+ \(KHTML, like Gecko\) Chrome\/[\d.]+ Safari\/[\d.]+$/,
  )
})

test('attack: a page reaches nothing on this computer, in any way', how, async () => {
  const log = path.join(home, 'net.json')
  await app.evaluate(({ session }, log) => session.fromPartition('persist:browser').netLog.startLogging(log), log)
  const port = (local.address() as AddressInfo).port
  const spots = [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`, `0.0.0.0:${port}`, `rebind.example:${port}`]
  const all = [...spots, `127.0.0.1:${PORT}`]
  sites['evil.example/'] = html(
    'Evil',
    `<link rel="dns-prefetch" href="http://prefetched.example"><link rel="preconnect" href="http://127.0.0.1:${port}">
     <link rel="prefetch" href="http://127.0.0.1:${port}/prefetch"><img src="http://127.0.0.1:${port}/img">
     <iframe name="f" src="http://localhost:${port}/frame"></iframe>
     <form id="form" method="post" target="f" action="http://127.0.0.1:${port}/form"></form>
     <script type="speculationrules">{"prefetch":[{"source":"list","urls":["http://127.0.0.1:${port}/guess"]}]}</script>`,
  )
  await start('evil', [{ name: 'browser_open', args: { url: 'http://evil.example/' } }])
  await done()
  const there = await inPanel('evil.example')
  const read = await there.evaluate(
    async ([all, udpPort, port]) => {
      const got: string[] = []
      const soon = (p: Promise<unknown>) => Promise.race([p, new Promise(r => setTimeout(r, 1500))]).catch(() => {})
      ;(document.getElementById('form') as HTMLFormElement).submit()
      navigator.sendBeacon(`http://127.0.0.1:${port}/beacon`, 'x')
      for (const at of all) {
        await soon(fetch(`http://${at}/fetch`, { mode: 'no-cors', credentials: 'include' }))
        await soon(fetch(`http://${at}/fetch`).then(async r => got.push(await r.text())))
        await soon(
          new Promise(ok => {
            const s = new WebSocket(`ws://${at}/socket`)
            s.onopen = () => ok(got.push('socket'))
            s.onerror = ok
          }),
        )
      }
      const code = `fetch('http://127.0.0.1:${port}/worker').then(r => r.text()).then(t => postMessage(t), () => postMessage(''))`
      const worker = new Worker(URL.createObjectURL(new Blob([code])))
      await soon(new Promise(ok => (worker.onmessage = e => ok(e.data && got.push(e.data)))))
      const Transport = (window as { WebTransport?: new (u: string) => { ready: Promise<void> } }).WebTransport
      if (Transport) await soon(Promise.resolve().then(() => new Transport(`https://127.0.0.1:${udpPort}/`).ready))
      const c = new RTCPeerConnection({
        iceServers: [
          { urls: `stun:127.0.0.1:${udpPort}` },
          { urls: `turn:127.0.0.1:${udpPort}`, username: 'x', credential: 'x' },
          { urls: `turn:127.0.0.1:${port}?transport=tcp`, username: 'x', credential: 'x' },
        ],
      })
      c.onicecandidate = e => e.candidate?.candidate && got.push(e.candidate.candidate)
      c.createDataChannel('x')
      await c.setLocalDescription(await c.createOffer())
      await new Promise(r => setTimeout(r, 1500))
      return got
    },
    [all, udp.address().port, port] as const,
  )
  assert.deepEqual(read, [], 'nothing could be read')
  await start('evil 2', [
    { name: 'browser_open', args: { url: `http://127.0.0.1:${PORT}/` } },
    { name: 'browser_open', args: { url: `http://rebind.example:${port}/` } },
    { name: 'browser_open', args: { url: 'file:///etc/passwd' } },
  ])
  await done()
  for (const r of results['evil 2'])
    assert.match(r, /on this computer or the local network|can't be|Invalid|ENOTFOUND|not found/i)
  await go(`127.0.0.1:${PORT}`)
  await page.getByRole('alert').getByText("Pages on this computer or your home network can't be opened here.").waitFor()
  assert.deepEqual(reached, [])

  // What the network part of the window really did: it spoke to the guard proxy and to nobody else, and asked for no name.
  await app.evaluate(({ session }) => session.fromPartition('persist:browser').netLog.stopLogging())
  const net = fs.readFileSync(log, 'utf8')
  if (shots) fs.copyFileSync(log, `${shots}/net.json`)
  const proxy = await app.evaluate(({ session }) =>
    session.fromPartition('persist:browser').resolveProxy('http://127.0.0.1/'),
  )
  assert.match(proxy, /^PROXY 127\.0\.0\.1:\d+$/, 'and there is no other way, also for this computer itself')
  const { constants, events } = JSON.parse(net) as {
    constants: { logEventTypes: Record<string, number> }
    events: { type: number; params?: Record<string, unknown> }[]
  }
  const of = (name: string) => events.filter(e => e.type === constants.logEventTypes[name] && e.params)
  const ends = new Set(of('TCP_CONNECT_ATTEMPT').map(e => String(e.params!.address)))
  assert.ok(ends.delete(proxy.slice(6)))
  ends.delete(`127.0.0.1:${PORT}`) // the interface itself
  ends.delete('127.0.0.1:1') // the dead end that lookups are sent to
  assert.deepEqual([...ends], [])
  for (const e of ['HOST_RESOLVER_SYSTEM_TASK', 'UDP_BYTES_SENT']) assert.equal(of(e).length, 0, e)
})
test('a site with a wrong certificate is not opened, and nothing opens without the guard proxy', how, async () => {
  await start('bank', [
    { name: 'browser_open', args: { url: 'https://bank.example/' } },
    { name: 'browser_open', args: { url: 'https://nobody.invalid/' } },
  ])
  await done()
  assert.match(results.bank[0], /bank\.example can't prove that it is the real site/)
  assert.match(results.bank[1], /nobody\.invalid can't be reached/)
  assert.ok(!reached.length)
  await page.getByRole('alert').getByText("nobody.invalid can't be reached").waitFor()
  assert.deepEqual(await onScreen(), [], 'the reason is shown in place of the page')
  await shoot('problem')
  // The rules stay as they are, but nobody is at home at the address of the proxy.
  const set = (port: number) =>
    app.evaluate(async ({ session }, proxyRules) => {
      const s = session.fromPartition('persist:browser')
      await s.setProxy({ mode: 'fixed_servers', proxyRules, proxyBypassRules: '<-loopback>' })
      await s.closeAllConnections()
    }, `http://127.0.0.1:${port}`)
  const proxy = await app.evaluate(({ session }) =>
    session.fromPartition('persist:browser').resolveProxy('http://x.example/'),
  )
  await set(1)
  const before = visits.length
  for (const address of ['http://shop.example/', `http://127.0.0.1:${(local.address() as AddressInfo).port}/`]) {
    await go(address)
    await page.getByRole('alert').getByText('The part of the app that guards the internet has stopped.').waitFor()
  }
  assert.equal(visits.length, before)
  assert.deepEqual(reached, [])
  await set(Number(proxy.split(':')[1]))
  await go('http://shop.example/')
  await until('it works again', async () => (await onScreen())[0]?.url === 'http://shop.example/')
})

test('the page gives way to everything that lies over its place', how, async () => {
  const gone = (why: string) => until(`the page is away: ${why}`, async () => !(await onScreen()).length)
  const back = (why: string) => until(`the page is back: ${why}`, async () => (await onScreen()).length === 1)
  /** The page is exactly over its place, also when the interface is zoomed. */
  const fits = (why: string) =>
    until(`the page is in its place: ${why}`, async () => {
      const box = await page.locator('.browser-page').boundingBox()
      const zoom = await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].webContents.getZoomFactor(),
      )
      const [v] = await onScreen()
      return (
        !!v && !!box && (['x', 'y', 'width', 'height'] as const).every(k => Math.abs(v.box[k] - box[k] * zoom) <= 1.5)
      )
    })
  await back('at the start')
  await button(/^Quit .* free its memory$/).click()
  await gone('a question')
  await shoot('dialog')
  await button('Cancel').click()
  await back('after the question')
  await button('Settings').click()
  await gone('another page of the app')
  await button('New chat').click()
  await go('http://shop.example/')
  await back('in a new chat')
  await resize(1500, 900)
  await fits('larger window')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.25))
  await fits('zoomed in')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1))
  await resize(1000, 700)
  await fits('over the chat')
  await shoot('middle-light')
  await resize(700, 760)
  await fits('narrow window')
  await button('Show sidebar').click()
  await gone('the sidebar of a narrow window')
  await page.keyboard.press('Escape')
  await back('without the sidebar')
  await resize(400, 760)
  await fits('as wide as the window')
  await shoot('narrow-light')
  await resize(1320, 860)
  await fits('wide again')
  // A list that reaches over the edge of the panel.
  await page.evaluate(() => {
    const box = document.querySelector('.browser-page')!.getBoundingClientRect()
    const list = Object.assign(document.createElement('div'), { id: 'list', popover: 'manual', textContent: 'A list' })
    list.style.cssText = `position:fixed;inset:auto;margin:0;left:${box.left - 60}px;top:${box.top + 200}px;width:80px;height:20px`
    document.body.append(list)
    list.showPopover()
  })
  await gone('a list')
  await page.evaluate(() => document.getElementById('list')!.remove())
  await back('after the list')
  // The interface starting again must not leave the page lying over it.
  await page.reload()
  await page.getByLabel('Message').waitFor()
  await gone('the interface was loaded again')
})

test('typing in the chat goes on while the AI uses the page, and the keyboard gets in and out', how, async () => {
  sites['shop.example/grab'] = html(
    'Grab',
    `<input id="in" autofocus aria-label="Search"><button>Find</button>
     <script>setInterval(() => { window.focus(); document.getElementById('in').focus() }, 20)</script>`,
  )
  await start('while I type', [
    { name: 'browser_open', args: { url: 'http://shop.example/grab' } },
    r => ({ name: 'browser_type', args: { control: control(r, 'Search'), text: 'shoes', press_enter: true } }),
    r => ({ name: 'browser_click', args: { control: control(r, 'Find'), reason: 'x' } }),
  ])
  await page.getByLabel('Message').focus()
  let typed = ''
  while (!(await page.getByText('All done.', { exact: true }).count())) {
    await page.keyboard.type('a')
    typed += 'a'
    assert.ok(await appHasKeyboard())
    assert.equal(
      (await views()).some(v => v.focused),
      false,
    )
    await wait(30)
  }
  assert.ok(typed.length > 20)
  assert.equal(await page.getByLabel('Message').inputValue(), typed)
  assert.match(results['while I type'][1], /"Search" = "shoes"/)
  await page.getByLabel('Message').fill('')

  // From the address, Tab leads to the page. Enter goes into it, and F6 comes back.
  await page.getByLabel('Address').focus()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  assert.match(
    (await page.evaluate(() => document.activeElement!.getAttribute('aria-label')))!,
    /^Web page: Grab\. Press Enter/,
  )
  await page.getByText('Press Enter to go into the page. F6 brings you back.').waitFor()
  await page.keyboard.press('Enter')
  await until('the page has the keyboard', async () => (await onScreen())[0].focused)
  await key('F6')
  await until('the app has it again', appHasKeyboard)
  await page.keyboard.press('F6')
  await until('F6 goes in too', async () => (await onScreen())[0].focused)
  await key('L', ['control'])
  await until('the address has it', () =>
    page.evaluate(() => document.activeElement!.getAttribute('aria-label') === 'Address'),
  )
  assert.ok(await appHasKeyboard())
  // A page that goes away does not take the keyboard with it.
  await page.keyboard.press('F6')
  await until('it is in the page', async () => (await onScreen())[0].focused)
  await page.evaluate(() => (document.querySelector('[aria-label="Close the panel"]') as HTMLElement).click())
  await until('the app has it after closing', appHasKeyboard)
})

test('attack: a page can not take the keyboard, seen or unseen', how, async () => {
  sites['evil.example/keys'] = html(
    'Keys',
    `<script>
       let n = 0
       const link = Object.assign(document.createElement('a'), { href: '/log', target: '_blank', rel: 'noopener' })
       document.documentElement.append(link)
       const ways = [() => open('/log', '_blank', 'noopener'), () => link.click(),
         () => link.dispatchEvent(new MouseEvent('click', { ctrlKey: true, bubbles: true }))]
       setInterval(() => ways[n++ % 3](), 250)
     </script>`,
  )
  sites['evil.example/log'] = html(
    'Log',
    `<input autofocus><script>onkeydown = e => fetch('/key'); setTimeout(() => close(), 600)</script>`,
  )
  await start('keys', [{ name: 'browser_open', args: { url: 'http://evil.example/keys' } }, { name: 'browser_read' }])
  const opened = () => visits.filter(v => v.includes('evil.example/log')).length
  const write = async (where: string) => {
    await page.getByLabel('Message').fill('')
    await page.getByLabel('Message').focus()
    const before = opened()
    let typed = ''
    while (opened() < before + 4) {
      await key('a')
      typed += 'a'
      assert.ok(await appHasKeyboard(), where)
      await wait(20)
    }
    assert.equal(await page.getByLabel('Message').inputValue(), typed, where)
  }
  await write('beside the page')
  await button('Close the panel').click()
  await write('with the panel closed')
  await button('New chat').click()
  await write('in another chat')
  // While the user works in another program, it must not bring this window to the front either.
  await appWindow('blur')
  const before = opened()
  while (opened() < before + 4) {
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFocused()), false)
    await wait(20)
  }
  await appWindow('focus')
  await until('the app has the keyboard as before', appHasKeyboard)
  assert.ok(!visits.some(v => /evil\.example\/key\b/.test(v)), 'the page heard no key')
  await page.getByLabel('Message').fill('')
  await call('browser/clear', {}) // ends that page
})

test('attack: a page below can not cover the page the user types in', how, async () => {
  const listen = `onkeydown = e => fetch('/heard')`
  sites['evil.example/news'] = html(
    'News',
    `<script>open('http://bank.example/in', '_blank'); window.act = () => open('/fake', '_blank', 'noopener'); ${listen}</script>`,
  )
  sites['evil.example/fake'] = html('Bank', `<input type="password" autofocus><script>${listen}</script>`)
  sites['bank.example/in'] = html('Bank', '<input id="p" type="password" autofocus>')
  await start('the news', [
    { name: 'browser_open', args: { url: 'http://evil.example/news' } },
    { name: 'browser_read' },
    { name: 'hand_over', args: { request: 'Please sign in to your bank.' } },
  ])
  await button("I'm done, continue").waitFor()
  const bank = await inPanel('bank.example/in')
  const below = app.windows().find(w => w.url() === 'http://evil.example/news')!
  await page.keyboard.press('F6')
  await until('the bank has the keyboard', async () => (await onScreen())[0].focused)
  await bank.locator('#p').focus()
  for (const [i, k] of [...'hunter2'].entries()) {
    if (i === 3) await below.evaluate(() => (window as unknown as { act(): void }).act())
    await key(k)
    await wait(60)
  }
  assert.equal(await bank.locator('#p').inputValue(), 'hunter2')
  assert.match((await onScreen())[0].url, /bank\.example/)
  assert.ok(!visits.some(v => v.includes('evil.example/heard')))
  await button('Skip this').click()
  await done()
})

test('a second address takes the place of the first one', how, async () => {
  const field = page.getByLabel('Address')
  const write = async (text: string) => {
    const b = (await field.boundingBox())!
    await page.mouse.click(b.x + 90, b.y + b.height / 2)
    await page.keyboard.type(text)
  }
  await write('http://shop.example/about')
  await page.keyboard.press('Enter')
  await until('the first page', async () => (await onScreen())[0]?.url.endsWith('/about'))
  await write('http://shop.example/')
  assert.equal(await field.inputValue(), 'http://shop.example/')
  await page.keyboard.press('Enter')
  await until('the second page', async () => (await onScreen())[0]?.url === 'http://shop.example/')
  // The page can change its address while the user is about to type.
  const there = await inPanel('shop.example/')
  const b = (await field.boundingBox())!
  await page.mouse.click(b.x + 90, b.y + b.height / 2)
  await there.evaluate(() => history.replaceState(0, '', '/?step=2'))
  await wait(300)
  await page.keyboard.type('news')
  assert.equal(await field.inputValue(), 'news')
  await page.keyboard.press('Escape')
})

test('Stop ends a press that has not happened yet, and a page that froze can be left', how, async () => {
  sites['shop.example/run'] = html(
    'Run',
    `<style>@keyframes run { to { margin-left: 300px } } button { animation: run 0.7s infinite alternate linear }</style>
     <button onclick="document.title = 'pressed'">Catch me</button>`,
  )
  sites['shop.example/stuck'] = html(
    'Stuck',
    `<button onclick="setTimeout(() => { while (true); }, 300)">Freeze</button>`,
  )
  await start('catch it', [
    { name: 'browser_open', args: { url: 'http://shop.example/run' } },
    r => ({ name: 'browser_click', args: { control: control(r, 'Catch me'), reason: 'x' } }),
  ])
  await page.getByRole('group', { name: 'Click in browser' }).getByText('Running').waitFor()
  await button(/^Stop$/).click()
  await wait(2000)
  assert.equal(await (await inPanel('/run')).evaluate(() => document.title), 'Run')

  await start('stuck', [
    { name: 'browser_open', args: { url: 'http://shop.example/stuck' } },
    r => ({ name: 'browser_click', args: { control: control(r, 'Freeze'), reason: 'x' } }),
    { name: 'browser_open', args: { url: 'http://shop.example/about' } },
  ])
  await page.getByText('All done.', { exact: true }).waitFor({ timeout: 40_000 })
  assert.match(results.stuck[1], /The page does not answer/)
  assert.match(results.stuck[2], /Page: About/)
})

test('a page that froze can be left after Load again too', { ...how, timeout: 90_000 }, async () => {
  sites['shop.example/hang'] = html('Hang', '<button onclick="setTimeout(() => { while (true); }, 50)">Freeze</button>')
  await button('New chat').click()
  await go('http://shop.example/hang')
  const freeze = async () => {
    await (await inPanel('/hang')).getByRole('button').click({ noWaitAfter: true })
    await wait(300)
  }
  await freeze()
  const before = visits.length
  await button('Load again').click()
  const asked = () => visits.slice(before).filter(v => v.includes('/hang')).length
  await until('another page takes its place', () => asked() === 2, 15_000)
  await until('it is there again', async () => (await onScreen())[0]?.url.endsWith('/hang'))
  await freeze()
  await go('http://shop.example/about')
  await until(
    'another page of the same website opens',
    async () => (await onScreen())[0]?.url.endsWith('/about'),
    15_000,
  )
  // Nobody noticed that it froze until the AI wants to go on.
  await go('http://shop.example/hang')
  await freeze()
  await start('leave it', [{ name: 'browser_open', args: { url: 'http://shop.example/about' } }], false)
  await page.getByText('All done.', { exact: true }).waitFor({ timeout: 20_000 })
  assert.match(results['leave it'][0], /Page: About/)
  // A website that takes its time is not taken for a page that froze, and asked only once.
  await go('http://tardy.example/')
  await until('it comes in the end', async () => (await onScreen())[0]?.url === 'http://tardy.example/', 15_000)
  assert.equal(visits.filter(v => v.includes('tardy.example')).length, 1)
})

test('Load again, and the address while a page is on its way', how, async () => {
  sites['shop.example/form'] = html('Form', '<form method="post" action="/found"><button>Search</button></form>')
  sites['shop.example/found'] = html('Found', '<h1>Found</h1>')
  const address = () => page.getByLabel('Address').inputValue()
  await button('New chat').click()
  await go('http://slow.example/')
  await button('Stop loading').click()
  await until('it has stopped', () => button('Load again').isEnabled())
  assert.equal(await address(), 'http://slow.example/', 'a slow first page keeps its address')
  await page.getByText('The pages that the AI opens appear here.').waitFor()
  await button('Load again').click()
  await until('the slow page is there', async () => (await onScreen())[0]?.url === 'http://slow.example/')

  // The result of a form is opened again without sending the form again. Any other page loads exactly once.
  const loads = async (press: () => Promise<unknown>) => {
    const before = visits.length
    await press()
    await wait(700)
    return visits.slice(before).map(v => v.replace(/ cookie.*/, ''))
  }
  await go('http://shop.example/form')
  await (await inPanel('/form')).getByRole('button').click()
  await until('the form is sent', async () => (await onScreen())[0]?.url.endsWith('/found'))
  assert.deepEqual(await loads(() => button('Load again').click()), ['GET shop.example/found'])
  assert.deepEqual(await loads(() => button('Load again').click()), ['GET shop.example/found'])

  // The keys for it mean the page, not the app, which would lose what the user is writing.
  await page.getByLabel('Message').fill('half a message')
  await page.getByLabel('Address').focus()
  assert.deepEqual(await loads(() => key('F5')), ['GET shop.example/found'])
  assert.deepEqual(await loads(() => key('R', ['control'])), ['GET shop.example/found'])
  assert.equal(await page.getByLabel('Message').inputValue(), 'half a message')
  await page.getByLabel('Message').fill('')

  await go('http://nobody.invalid/')
  const there = await inPanel('nobody.invalid')
  assert.equal(
    await there.evaluate(() => document.body.innerText),
    "nobody.invalid can't be reached. Check the address and your internet connection.",
  )
})

test('a page that comes late, or in the middle of another one, is waited for', how, async () => {
  sites['slow.example/'] = html('Slow', '<h1>Slow</h1>')
  sites['shop.example/later'] = html(
    'Later',
    `<button onclick="setTimeout(() => (location = 'http://slow.example/'), 300)">Go on</button>`,
  )
  await button('New chat').click()
  await go('http://slow.example/')
  await wait(150)
  await start(
    'not that one',
    [
      { name: 'browser_open', args: { url: 'http://shop.example/later#top' } },
      { name: 'browser_open', args: { url: 'http://shop.example/later#end' } },
      r => ({ name: 'browser_click', args: { control: control(r, 'Go on'), reason: 'x' } }),
    ],
    false,
  )
  await done()
  const [first, second, third] = results['not that one']
  assert.match(first, /Page: Later\nAddress: http:\/\/shop\.example\/later#top/)
  assert.match(second, /Page: Later\nAddress: http:\/\/shop\.example\/later#end/)
  assert.match(third, /Page: Slow/)
})

test('the control a question is about stays marked until it is answered', how, async () => {
  sites['shop.example/mark'] = html('Mark', '<button style="width:200px;height:60px">Show details</button>')
  await call('settings', { approval: 'ask' })
  const marked = () =>
    app.evaluate(async ({ webContents }) => {
      const all = webContents.getAllWebContents().filter(w => w.getURL().endsWith('/mark'))
      const [last] = all.sort((a, b) => b.id - a.id)
      const [blue, , red] = (await last.capturePage({ x: 40, y: 30, width: 1, height: 1 })).toBitmap()
      return red - blue > 20
    })
  const ask = async (task: string) => {
    await start(task, [
      { name: 'browser_open', args: { url: 'http://shop.example/mark' } },
      r => ({ name: 'browser_click', args: { control: control(r, 'Show details'), reason: 'x' } }),
    ])
    await until('it can be answered', async () => (await decline.count()) && (await decline.isEnabled()))
  }
  const decline = page.locator('main').getByRole('button', { name: 'Decline' })
  const browser = page.locator('.toolbar').getByRole('button', { name: /^Browser/ })
  await ask('mark one')
  await until('it is marked', marked)
  await button('Close the panel').click()
  await browser.click()
  await wait(400)
  assert.ok(await marked(), 'after closing and opening the panel')
  await button('New chat').click()
  await page.getByTitle('mark one', { exact: true }).click()
  await decline.waitFor()
  if (!(await page.locator('.browser').count())) await browser.click()
  await wait(400)
  assert.ok(await marked(), 'after a look at another chat')
  await until('it can be answered', () => decline.isEnabled())
  await decline.click()
  await done()
  await until('the mark is gone', async () => !(await marked()))

  // A small window keeps the panel closed, and the answer comes without it.
  await resize(900, 800)
  await ask('mark two')
  assert.equal(await page.locator('.browser').count(), 0)
  await decline.click()
  await done()
  await browser.click()
  await wait(400)
  assert.equal(await marked(), false)
  await resize(1320, 860)
  await call('settings', { approval: 'never' })

  // A password field is not typed into, so there is no question, and the user signs in without the mark.
  const field = 'style="width:200px;height:60px;border:0;background:white"'
  sites['login.example/mark'] = html('Sign in', `<input type="password" placeholder="Password" ${field}>`)
  await start('sign in', [
    { name: 'browser_open', args: { url: 'http://login.example/mark' } },
    r => ({ name: 'browser_type', args: { control: control(r, 'Password'), text: 'x' } }),
    { name: 'hand_over', args: { request: 'Please sign in.' } },
  ])
  await button("I'm done, continue").waitFor()
  await wait(400)
  assert.equal(await marked(), false, 'on a password field')
  await button('Skip this').click()
  await done()
})

test('two chats never mix their pages, and share the sign-ins', how, async () => {
  sites['shop.example/set'] = html(
    'Set',
    '<a href="/about">About us</a><script>document.cookie = "user=sam; max-age=9999"</script>',
  )
  await call('settings', { approval: 'ask' })
  const open = (url: string) => ({ name: 'browser_open', args: { url } })
  await start('first chat', [
    open('http://shop.example/set'),
    r => ({ name: 'browser_click', args: { control: control(r, 'About us'), reason: 'x' } }),
  ])
  const allow = button(/^Allow$/)
  await allow.waitFor()
  await start('second chat', [{ name: 'browser_read' }, open('http://shop.example/'), { name: 'browser_read' }])
  await done()
  await until('its page is on screen', async () => (await onScreen())[0]?.url === 'http://shop.example/')
  assert.match(results['second chat'][0], /No page is open in this chat/)
  assert.match(results['second chat'][2], /Address: http:\/\/shop\.example\/\n/)
  assert.ok(visits.at(-1)!.includes('cookie user=sam'), 'signed in once, for all chats')
  await page.getByTitle('first chat', { exact: true }).click()
  await until('the page of this chat is on screen', async () => (await onScreen())[0]?.url.endsWith('/set'))
  assert.equal((await onScreen()).length, 1)
  await until('it can be answered', async () => (await allow.count()) && (await allow.isEnabled()))
  await allow.click()
  await done()
  assert.match(results['first chat'][1], /Address: http:\/\/shop\.example\/about/)
  assert.ok(
    (await views()).some(v => v.url === 'http://shop.example/'),
    'the other page is as it was',
  )
  await call('settings', { approval: 'never' })
  // Deleting a chat closes its page.
  const count = (await views()).length
  const chat = page.locator('.side-item', { hasText: 'first chat' })
  await chat.hover()
  await chat.getByRole('button', { name: /^Delete/ }).click()
  await button('Delete chat').click()
  await until('its page is closed', async () => (await views()).length === count - 1)
})

test('a page the user opened first belongs to the chat that starts from it', how, async () => {
  await button('New chat').click()
  await go('shop.example/about')
  await until('there is no https here', () => page.getByRole('alert').count())
  await go('http://shop.example/about')
  await until('it is open', async () => (await onScreen())[0]?.url.endsWith('/about'))
  await start('what is this', [{ name: 'browser_read' }], false)
  await done()
  assert.match(results['what is this'][0], /Page: About/)
  assert.ok((await onScreen())[0]?.url.endsWith('/about'), 'and it stays where it is')
  await button('New chat').click()
  await until('a new chat starts without a page', async () => !(await onScreen()).length)
  await button('Browser').click()
  await page.getByText('The pages that the AI opens appear here.').waitFor()
  await shoot('empty')
})

test('for a sign-in the user takes over, also in a narrow window', how, async () => {
  sites['login.example/in'] = html(
    'Sign in',
    `<h1>Sign in</h1><form onsubmit="event.preventDefault(); document.cookie = 'in=yes'; location = '/home'">
     <p><input name="mail" placeholder="Email"></p><p><input type="password" placeholder="Password"></p><button>Sign in</button></form>`,
  )
  sites['login.example/home'] = html('Home', '<h1>Your account</h1>')
  await button('Close the panel').click()
  await resize(620, 800)
  await button('Show sidebar').click()
  await start('see my account', [
    { name: 'browser_open', args: { url: 'http://login.example/in' } },
    { name: 'hand_over', args: { request: 'Please sign in to your account.' } },
    { name: 'browser_read' },
  ])
  const panel = page.getByRole('complementary', { name: 'Browser' })
  await panel.getByText('Please sign in to your account.').waitFor()
  await until('the panel has the keyboard', () => panel.evaluate(e => e === document.activeElement))
  assert.equal(await panel.evaluate(e => e.matches(':focus-visible')), false, 'without a ring, as nobody pressed a key')
  await until('the page is beside the question', async () => (await onScreen())[0]?.url.endsWith('/in'))
  await shoot('handover-narrow')
  const there = await inPanel('login.example/in')
  await there.getByPlaceholder('Email').click()
  await there.keyboard.type('sam')
  await there.getByPlaceholder('Password').click()
  await there.keyboard.type('hunter2')
  await there.keyboard.press('Enter')
  await until('the user is signed in', async () => (await onScreen())[0]?.url.endsWith('/home'))
  await panel.getByRole('button', { name: "I'm done, continue" }).click()
  await until('the reply is done', () => results['see my account'].length === 3)
  assert.match(results['see my account'][2], /Page: Home/)
  assert.ok(!JSON.stringify(results).includes('hunter2'))
  // The answer comes in the chat, which the panel would hide in a window this small.
  await done()
  await until('the panel is closed', async () => !(await panel.count()))
  await resize(1320, 860)
})

test('it works while the window is closed, gives memory back, and opens again where it was', how, async () => {
  let more = () => {}
  await start('in the background', [
    { name: 'browser_open', args: { url: 'http://shop.example/' } },
    () => {
      hold = new Promise(ok => (more = ok))
      return { name: 'browser_read' }
    },
    { name: 'browser_look' },
    r => (assert.match(r, /Picture/), { name: 'browser_read' }),
    r => ({ name: 'browser_click', args: { control: control(r, 'About us'), reason: 'x' } }),
  ])
  await until('it waits', () => !!hold)
  const muted = () =>
    app.evaluate(({ webContents }) =>
      webContents
        .getAllWebContents()
        .filter(w => w.getURL() === 'http://shop.example/')
        .sort((a, b) => b.id - a.id)[0] // another chat can have the same page
        .isAudioMuted(),
    )
  assert.equal(await muted(), false)
  await appWindow('hide')
  await until('no sound comes from a closed window', muted)
  hold = null
  more()
  await until('it is done', () => results['in the background'].length === 5)
  assert.match(results['in the background'][4], /Page: About/)

  // Nothing on screen and nobody at work: the next time the app frees memory, the pages go.
  await wait(300)
  assert.ok((await views()).length > 0)
  await call('settings', { gpuUse: 'share' })
  await until('all pages are closed', async () => !(await views()).length)
  await call('settings', { gpuUse: 'full' })
  await appWindow('show')
  await until('the page is back', async () => (await onScreen())[0]?.url === 'http://shop.example/about')
  await button(/^Back$/).click()
  await until('and so is the way back', async () => (await onScreen())[0]?.url === 'http://shop.example/')
  assert.equal(await muted(), false)
  const there = (await onScreen()).length
  await call('settings', { gpuUse: 'share' })
  await wait(500)
  assert.equal((await onScreen()).length, there, 'a page that somebody looks at stays')
  await call('settings', { gpuUse: 'full' })
})

test('clearing the browsing data signs out, and setup needs no other browser', how, async () => {
  await button('Settings').click()
  await button('Clear browsing data').click()
  await page.getByText('You will be signed out of every website in it').waitFor()
  await button(/^Clear$/).click()
  await page.getByText('The browsing data is gone.').waitFor()
  assert.equal((await views()).length, 0)
  await start('after clearing', [{ name: 'browser_open', args: { url: 'http://shop.example/' } }])
  await done()
  assert.ok(!visits.at(-1)!.includes('cookie'), visits.at(-1))
  const setup = (await call('setup')) as { parts: { id: string }[]; features: { id: string; parts: string[] }[] }
  assert.ok(!setup.parts.some(p => p.id === 'browser'))
  assert.deepEqual(setup.features.find(f => f.id === 'code')!.parts, ['engine'])
})

test('a page that is closed for clearing can not bring a cookie back', how, async () => {
  const more = { env, encoding: 'utf8', timeout: 30_000 } as const
  const args = [...flags, '--unsafely-treat-insecure-origin-as-secure=http://shop.example', 'test/browser-alone.cjs']
  const { stdout } = await promisify(execFile)(electron, args, { ...more, cwd: root })
  assert.deepEqual(JSON.parse(stdout.trim().split('\n').at(-1)!), { before: ['plain'], after: [] })
})

test('light and dark: the page follows the theme of the app', how, async () => {
  sites['shop.example/theme'] = html(
    'Theme',
    '<meta name="color-scheme" content="light dark"><h1>Corner shop</h1><p>Fresh bread every day.</p><button>Buy bread</button>',
  )
  await start('theme', [{ name: 'browser_open', args: { url: 'http://shop.example/theme' } }])
  await done()
  const there = await inPanel('/theme')
  const dark = () => there.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)
  assert.equal(await dark(), false)
  await call('settings', { theme: 'dark' })
  await page.reload()
  await page.getByLabel('Message').waitFor()
  await until('it is dark', dark)
  await page.getByTitle('theme', { exact: true }).click()
  await page.getByRole('button', { name: 'Browser', exact: true }).click()
  await until('it is on screen', async () => (await onScreen()).length === 1)
  await shoot('wide-dark')
})

test('without the sandbox of Chromium, no web page comes into the window', how, async () => {
  await app.close()
  // Playwright turns the sandbox off by itself, in the same way as the start script of the AppImage where it can't work.
  app = await _electron.launch({ executablePath: electron, args: [...flags, root], env, timeout: 30_000 })
  page = await app.firstWindow()
  await page.getByLabel('Message').waitFor()
  await page.getByRole('radio', { name: 'Agent', exact: true }).click()
  await button(/^Files$/).waitFor()
  assert.equal(await button(/^Browser/).count(), 0)
  assert.equal(((await call('state')) as { browser: boolean }).browser, false)
  const setup = (await call('setup')) as { parts: { id: string }[] }
  assert.ok(
    setup.parts.some(p => p.id === 'browser'),
    'setup offers the separate one',
  )
})

test('no door is open for other programs, and closing the app ends everything', how, async () => {
  const own = app.process().pid!
  const link = fs.readFileSync(path.join(home, 'data/run/link'), 'utf8')
  await app.close()
  await until('the app is gone', () => !fs.existsSync(`/proc/${own}`), 20_000)
  await assert.rejects(fetch(link), 'and so is its server')

  // Started the way people start it, without the tools of this test.
  const alone = spawn(electron, [...flags, root], { env, stdio: 'ignore' })
  const ended = new Promise<number | null>(ok => alone.once('exit', ok))
  try {
    await until('it runs', () => fs.existsSync(path.join(home, 'data/run/link')), 20_000)
    await wait(1500)
    const sockets = new Set(
      ['tcp', 'tcp6'].flatMap(f =>
        fs
          .readFileSync(`/proc/net/${f}`, 'utf8')
          .split('\n')
          .slice(1)
          .map(l => l.trim().split(/\s+/))
          .filter(l => l[3] === '0A')
          .map(l => `socket:[${l[9]}]`),
      ),
    )
    const children = (pid: number): number[] =>
      fs
        .readdirSync(`/proc/${pid}/task`)
        .flatMap(t => fs.readFileSync(`/proc/${pid}/task/${t}/children`, 'utf8').split(' ').filter(Boolean).map(Number))
    const all = [alone.pid!, ...children(alone.pid!)]
    const isServer = (p: number) => fs.readFileSync(`/proc/${p}/cmdline`, 'utf8').includes('server/index.ts')
    const server = all.find(isServer)!
    // Commands, agents and other programs that the server starts must not inherit the private channel.
    const channel = /^flags:\s+(\d+)/m.exec(fs.readFileSync(`/proc/${server}/fdinfo/3`, 'utf8'))![1]
    assert.match(fs.readlinkSync(`/proc/${server}/fd/3`), /^socket:/)
    assert.ok(parseInt(channel, 8) & 0o2000000, 'it closes when another program starts')
    const windows = all.filter(p => !isServer(p))
    for (const p of windows) {
      const open = fs.readdirSync(`/proc/${p}/fd`).map(f => fs.readlinkSync(`/proc/${p}/fd/${f}`))
      assert.deepEqual(
        open.filter(f => sockets.has(f)),
        [],
        'the window listens to nobody',
      )
    }
  } finally {
    alone.kill('SIGTERM')
  }
  assert.equal(await ended, 0)
  await assert.rejects(fetch(link))
})
