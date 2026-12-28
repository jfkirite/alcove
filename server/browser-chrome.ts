// The agent's browser when there is no app window: a Chrome window of its own with a separate profile.
import path from 'node:path'
import { chromium, type BrowserContext, type ElementHandle, type JSHandle, type Page } from 'playwright-core'
import type { Driver, Target } from './browser.ts'
import { DATA } from './config.ts'
import { CHANGED, NO_ENTER, UNCHECKED, pageTools, plain, type PageTools } from './page.ts'
import { browserPath } from './system.ts'

let ctx: Promise<BrowserContext> | null = null
let proxyPort = 0
export const setBrowserProxy = (p: number) => {
  proxyPort = p
}
/** The pages of each chat. A page that a page opened lies on top, and is the one that is used. */
const pages = new Map<string, Page[]>()
const notes = new WeakMap<Page, string[]>()

async function context(): Promise<BrowserContext> {
  if (!ctx) {
    const p = chromium.launchPersistentContext(path.join(DATA, 'browser-profile'), {
      executablePath: browserPath(),
      headless: process.env.ALCOVE_HEADLESS === '1',
      chromiumSandbox: true,
      viewport: { width: 1280, height: 860 },
      acceptDownloads: false,
      proxy: { server: `http://127.0.0.1:${proxyPort}`, bypass: '<-loopback>' },
      args: ['--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--disable-quic'],
    })
    ctx = p // stored before it is ready, so two chats never start two browsers on one profile
    const gone = () => {
      if (ctx !== p) return
      ctx = null
      pages.clear()
    }
    p.then(c => c.on('close', gone), gone)
  }
  return ctx
}
const top = (chat: string) => pages.get(chat)?.findLast(p => !p.isClosed())
/** Belongs to this chat from now on, and so does everything it opens. */
function own(chat: string, p: Page) {
  pages.set(chat, [...(pages.get(chat) ?? []).filter(x => !x.isClosed()), p])
  const say = (text: string) => notes.set(p, [...(notes.get(p) ?? []), text])
  p.on('popup', next => own(chat, next))
  p.on('download', d => say(`The page offered the file "${d.suggestedFilename()}". Downloads are stopped here.`))
  p.on('dialog', d => {
    say(`The page showed the message "${d.message().slice(0, 300)}". It was closed without a yes.`)
    void d.dismiss().catch(() => {})
  })
  return p
}
function page(chat: string): Page {
  const p = top(chat)
  if (!p) throw new Error('No page is open in this chat. Open one with browser_open first.')
  return p
}
type Held = { page: Page; handle: ElementHandle<HTMLElement>; tools: JSHandle<PageTools> }
const tools = new WeakMap<Page, JSHandle<PageTools>>()
async function unchanged(chat: string, t: Target): Promise<Held> {
  const held = t.ref as Held
  const d = await held.tools
    .evaluate((x, e) => ({ ...x.describe(e), here: e.isConnected }), held.handle)
    .catch(() => null)
  const same = d?.here && d.label === t.label && d.link === t.link && d.secret === t.secret
  if (!same || top(chat) !== held.page || plain(held.page.url()) !== t.url) throw new Error(CHANGED)
  return held
}
const wait = (ms: number) => new Promise(r => setTimeout(r, ms))

export const chrome: Driver = {
  async open(chat, url) {
    const c = await context()
    // The window starts with an empty page of its own, which the first chat takes.
    const taken = new Set([...pages.values()].flat())
    const p =
      top(chat) ?? own(chat, c.pages().find(x => !taken.has(x) && x.url() === 'about:blank') ?? (await c.newPage()))
    await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 40_000 })
    await p.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => {})
  },
  async read(chat) {
    const p = page(chat),
      t = await p.evaluateHandle(pageTools)
    tools.set(p, t)
    const said = notes.get(p) ?? []
    notes.delete(p)
    return { ...(await t.evaluate(x => x.number())), url: plain(p.url()), notes: said }
  },
  async find(chat, n) {
    const p = page(chat),
      t = tools.get(p),
      handle = (await t?.evaluateHandle((x, i) => x.get(i), n).catch(() => null))?.asElement()
    if (!t || !handle) return null
    const about = await t.evaluate((x, e) => x.describe(e as HTMLElement), handle)
    return { ...about, url: plain(p.url()), ref: { page: p, handle, tools: t } }
  },
  async click(chat, t) {
    const { page: p, handle } = await unchanged(chat, t)
    await handle.click({ timeout: 8000 })
    await p.waitForLoadState('domcontentloaded', { timeout: 8000 }).catch(() => {})
    await wait(500)
  },
  async type(chat, t, text, enter) {
    const { page: p, handle, tools: x } = await unchanged(chat, t)
    if (await handle.evaluate(e => e.tagName === 'SELECT')) {
      const done = await x.evaluate((x, [e, s]) => x.prepare(e, s), [handle, text] as const)
      if (done !== 'set') throw new Error(done)
    } else await handle.fill(text, { timeout: 8000 })
    if (!enter) return
    // The page can move the keyboard, for example into a frame of another website.
    const there = await handle.evaluate(e => document.activeElement === e || !!document.activeElement?.contains(e))
    if (!there) throw new Error(NO_ENTER)
    await p.keyboard.press('Enter')
    await wait(1200)
  },
  async picture(chat) {
    const p = page(chat)
    const asked = p.frames().map(f => f.evaluate<boolean>(`(${pageTools})().exposed()`)),
      late = wait(8000).then(() => Promise.reject(new Error())),
      found = await Promise.race([Promise.all(asked), late]).catch(() => {
        throw new Error(UNCHECKED)
      })
    if (found.includes(true)) return null
    return p.screenshot({ type: 'jpeg', quality: 75 })
  },
  stop() {},
  drop(chat) {
    for (const p of pages.get(chat) ?? []) void p.close().catch(() => {})
    pages.delete(chat)
  },
  async clear() {
    await this.close()
  },
  async close() {
    const p = ctx
    ctx = null
    pages.clear()
    await p?.then(c => c.close()).catch(() => {})
  },
}
