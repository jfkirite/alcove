// The agent's browser without the app window: the separate Chrome, driven for real. And the parts both browsers share.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
const home = (process.env.ALCOVE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'alcove-brw-')))
process.env.ALCOVE_DATA = path.join(home, 'data')
process.env.ALCOVE_HEADLESS = '1'
const {
  browserClick,
  browserOpen,
  browserRead,
  browserScreenshot,
  browserTarget,
  browserType,
  clearBrowser,
  closeBrowser,
  dropPage,
} = await import('../server/browser.ts')
const { setBrowserProxy } = await import('../server/browser-chrome.ts')
const { panel, startPanel } = await import('../server/browser-panel.ts')
const { addressFor } = await import('../server/page.ts')
const { hasBrowser } = await import('../server/system.ts')
const { setupState } = await import('../server/setup.ts')
const skip = hasBrowser() ? false : 'no Chrome or Chromium'
const on = new AbortController().signal

const page = (title: string, body: string) => `<!doctype html><title>${title}</title><body>${body}`
const move = 'document.querySelector("iframe").focus()'
const card = '<input autocomplete="cc-number" value="4111">'
const sites: Record<string, string> = {
  'http://frame.example/': page('Frame', '<iframe src="http://card.example/"></iframe>'),
  'http://part.example/': page(
    'Part',
    `<div id="a"></div><script>a.attachShadow({ mode: 'open' }).innerHTML = '<p>${card}'</script>`,
  ),
  'http://card.example/': page('Card', `<form action="/sent">${card}</form>`),
  'http://c.example/': page(
    'C',
    `<a href="http://a.example:${'x'.repeat(400)}@b.example/">Go on</a><iframe src="http://card.example/"></iframe>
     <input aria-label="Search" oninput='setTimeout(() => ${move})'>`,
  ),
  'http://a.example/': page('A', '<h1>Page A</h1><button onclick="document.title = `pressed`">Press</button>'),
  'http://b.example/': page(
    'B',
    `<h1>Page B</h1><a href="http://a.example/" target="_blank">Open A</a><input aria-label="Name">
     <select aria-label="Size"><option>Small<option>Large</select><button onclick="alert('Hi')">Greet</button>
     <input name="password_shown" value="hunter2">`,
  ),
}
/** Stands in for the guard proxy, and answers for every site itself. */
const proxy = http.createServer((q, r) => {
  const body = sites[q.url ?? '']
  r.writeHead(body ? 200 : 404, { 'content-type': 'text/html' }).end(body ?? 'nothing')
})
before(async () => {
  await new Promise<void>(ok => proxy.listen(0, '127.0.0.1', ok))
  setBrowserProxy((proxy.address() as AddressInfo).port)
})
after(async () => {
  await closeBrowser()
  proxy.close()
  proxy.closeAllConnections()
  fs.rmSync(home, { recursive: true, force: true })
})

test('what is typed in the address field', () => {
  for (const [typed, url] of [
    ['example.com', 'https://example.com/'],
    [' http://example.com/a b ', 'http://example.com/a%20b'],
    ['example.com:8080/x', 'https://example.com:8080/x'],
    ['localhost:3000', 'https://localhost:3000/'],
    ['bread', 'https://duckduckgo.com/?q=bread'],
    ['how to bake bread. fast', 'https://duckduckgo.com/?q=how%20to%20bake%20bread.%20fast'],
    ['what is 3:4?', 'https://duckduckgo.com/?q=what%20is%203%3A4%3F'],
  ])
    assert.equal(addressFor(typed), url)
  for (const typed of [
    'file:///etc/passwd',
    'javascript:alert(1)',
    'steam://run/1',
    'data:text/html,x',
    'chrome:gpu',
    'http://',
  ])
    assert.throws(() => addressFor(typed), Error, typed)
})
test('every chat has a page of its own', { skip }, async () => {
  assert.equal(panel.here(), false, 'this test was not started by the app window')
  await startPanel(1) // does nothing without the window
  await assert.rejects(browserRead('one', on), /No page is open in this chat/)
  assert.match(
    await browserOpen('one', 'http://a.example/', on),
    /Page: A\nAddress: http:\/\/a\.example\/\n[\s\S]*\[1\] button "Press"/,
  )
  assert.match(await browserOpen('two', 'http://b.example/', on), /Page: B/)
  assert.match(await browserRead('one', on), /Page A/)
  const t = await browserTarget('one', 1)
  assert.deepEqual([t.label, t.url, t.secret], ['button "Press"', 'http://a.example/', false])
  assert.match(await browserClick('one', t, on), /Page: pressed/)
  await assert.rejects(browserClick('two', t, on), /The page changed since this step was shown/, 'not in another chat')
  dropPage('one')
  await assert.rejects(browserRead('one', on), /No page is open/)
  assert.match(await browserRead('two', on), /Page B/)
})
test('the same rules as in the app window', { skip }, async () => {
  const at = async (name: string) => {
    const n = /\[(\d+)\][^\n]*?"NAME"/.source.replace('NAME', name)
    return browserTarget('two', new RegExp(n).exec(await browserRead('two', on))?.[1])
  }
  assert.match(await browserRead('two', on), /"password_shown" = \(filled in, not shown\)/)
  await assert.rejects(browserScreenshot('two', on), /A password or card number can be read/)
  await assert.rejects(browserType('two', await at('password_shown'), 'x', false, on), /Call hand_over/)
  assert.match(await browserType('two', await at('Name'), 'Sam', false, on), /"Name" = "Sam"/)
  assert.match(await browserType('two', await at('Size'), 'Large', false, on), /"Size" = "Large"/)
  await assert.rejects(browserType('two', await at('Size'), 'Huge', false, on), /not one of the choices/)
  assert.match(await browserClick('two', await at('Greet'), on), /NOTE: The page showed the message "Hi"/)
  assert.match(await browserClick('two', await at('Open A'), on), /Page: A/, 'the page that was opened lies on top')
  assert.equal((await browserScreenshot('two', on)).subarray(0, 2).toString('hex'), 'ffd8')
  await assert.rejects(browserTarget('two', 99), /There is no control number 99/)
  await assert.rejects(browserTarget('two', 'x'), /There is no control number x/)
  for (const url of ['http://127.0.0.1:1/', 'localhost', 'http://192.168.1.1/'])
    await assert.rejects(browserOpen('two', url, on), /local network/)
  const stop = new AbortController()
  const opening = browserOpen('two', 'http://b.example/', stop.signal)
  stop.abort()
  await assert.rejects(opening, { name: 'AbortError' })
})
test('frames, hidden parts and misleading addresses are seen through here too', { skip }, async () => {
  for (const url of ['http://frame.example/', 'http://part.example/']) {
    await browserOpen('three', url, on)
    await assert.rejects(browserScreenshot('three', on), /A password or card number can be read/, url)
  }
  assert.match(await browserOpen('three', 'http://a.example@c.example/', on), /Address: http:\/\/c\.example\/\n/)
  const link = await browserTarget('three', 1)
  assert.deepEqual([link.url, link.link], ['http://c.example/', 'http://b.example/'])
  const search = await browserTarget('three', 2)
  await assert.rejects(browserType('three', search, 'shoes', true, on), /the page changed, so Enter was not pressed/)
})
test('clearing forgets the profile, and setup offers a browser here', { skip }, async () => {
  assert.ok(fs.existsSync(path.join(home, 'data/browser-profile')))
  await clearBrowser()
  assert.ok(!fs.existsSync(path.join(home, 'data/browser-profile')))
  await assert.rejects(browserRead('two', on), /No page is open/)
  assert.ok((await setupState()).parts.some(p => p.id === 'browser'))
})
