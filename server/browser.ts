// The agent's own Chrome window. It has a separate profile, so it never sees your normal browser's sign-ins.
import path from 'node:path'
import { chromium, type BrowserContext, type ElementHandle, type Page } from 'playwright-core'
import { DATA } from './config.ts'
import { browserPath } from './system.ts'
import { assertHost } from './net.ts'

let ctx: Promise<BrowserContext> | null = null
let proxyPort = 0
export const setBrowserProxy = (p: number) => {
  proxyPort = p
}

async function page(): Promise<Page> {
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
      if (ctx === p) ctx = null
    }
    p.then(c => c.on('close', gone), gone)
  }
  const c = await ctx
  return c.pages().at(-1) ?? c.newPage()
}
export const closeBrowser = async () => {
  const p = ctx
  ctx = null
  await p?.then(c => c.close()).catch(() => {})
}

export async function browserOpen(url: string) {
  const u = new URL(/^https?:/i.test(url) ? url : 'https://' + url)
  if (!/^https?:$/.test(u.protocol)) throw new Error('Only http and https pages can be opened.')
  assertHost(u.hostname)
  const p = await page()
  await p.goto(u.href, { waitUntil: 'domcontentloaded', timeout: 40_000 })
  await p.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => {})
  return browserRead()
}

/** Numbers every control on the page so the model can point at one. */
export async function browserRead(): Promise<string> {
  const p = await page()
  const r = await p.evaluate(() => {
    document.querySelectorAll('[data-alcove]').forEach(e => e.removeAttribute('data-alcove'))
    const items: string[] = []
    const seen = [
      ...document.querySelectorAll<HTMLElement>(
        'a[href],button,input,select,textarea,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[contenteditable=true]',
      ),
    ]
    for (const e of seen) {
      const b = e.getBoundingClientRect(),
        s = getComputedStyle(e)
      if (!b.width || !b.height || s.visibility === 'hidden' || s.display === 'none' || items.length >= 90) continue
      const i = e as HTMLInputElement
      if (i.type === 'hidden') continue
      const label = (e.getAttribute('aria-label') || i.placeholder || e.innerText || i.name || e.title || '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 70)
      if (!label && e.tagName === 'A') continue
      e.setAttribute('data-alcove', String(items.length + 1))
      items.push(
        `[${items.length + 1}] ${e.tagName === 'INPUT' ? `input:${i.type}` : e.getAttribute('role') || e.tagName.toLowerCase()} "${label}"${e.tagName === 'INPUT' && i.type !== 'password' && i.value ? ` = "${i.value.slice(0, 50)}"` : ''}`,
      )
    }
    const main = document.querySelector<HTMLElement>('main,article') ?? document.body
    return {
      title: document.title,
      text: (main?.innerText ?? '').replace(/\n{3,}/g, '\n\n').slice(0, 5000),
      items,
      password: !!document.querySelector('input[type=password]'),
    }
  })
  return `Page: ${r.title}\nAddress: ${p.url()}\n${r.password ? 'NOTE: this page has a password field. Call hand_over so the user can sign in. Never fill it in yourself.\n' : ''}\n${r.text}\n\nControls:\n${r.items.join('\n') || '(none)'}`
}

export type Target = { handle: ElementHandle; label: string; url: string; link: string; secret: boolean }
const describe = (e: Node) => {
  const i = e as HTMLInputElement,
    said = (i.getAttribute('aria-label') ?? '').trim(),
    shown = (
      i.innerText ||
      (i.value && i.type !== 'password' && /button|submit/.test(i.type) && i.value) ||
      i.placeholder ||
      i.name ||
      i.title ||
      ''
    )
      .replace(/\s+/g, ' ')
      .trim()
  return {
    label: `${i.getAttribute('role') || i.tagName.toLowerCase()} "${(shown || said || 'no visible text').slice(0, 120)}"${said && shown && said !== shown ? `, described as "${said.slice(0, 120)}"` : ''}`,
    link: (i as unknown as HTMLAnchorElement).href
      ? String((i as unknown as HTMLAnchorElement).href).slice(0, 300)
      : '',
    connected: i.isConnected,
    secret:
      i.type === 'password' ||
      /password|one-time-code|cc-/.test(i.autocomplete || '') ||
      !!i.form?.querySelector('input[type=password]'),
  }
}
/** Fixes on one real control, so the page can't swap in another while the user is deciding. */
export async function browserTarget(n: unknown): Promise<Target> {
  const p = await page(),
    found = Number.isInteger(Number(n)) ? await p.$$(`[data-alcove="${Number(n)}"]`) : []
  if (found.length !== 1) throw new Error(`There is no control number ${n}. Call browser_read to get the current list.`)
  const d = await found[0].evaluate(describe)
  return { handle: found[0], label: d.label, link: d.link, secret: d.secret, url: p.url() }
}
async function unchanged(t: Target) {
  const d = await t.handle.evaluate(describe).catch(() => null)
  if (!d?.connected || d.label !== t.label || d.link !== t.link || (await page()).url() !== t.url)
    throw new Error('The page changed since this step was shown, so nothing was done. Call browser_read and try again.')
}
export async function browserClick(t: Target) {
  await unchanged(t)
  await t.handle.click({ timeout: 8000 })
  await (await page()).waitForLoadState('domcontentloaded', { timeout: 8000 }).catch(() => {})
  await new Promise(r => setTimeout(r, 500))
  return browserRead()
}
export async function browserType(t: Target, text: string, enter: boolean) {
  if (t.secret) throw new Error('This is a sign-in or payment field. Call hand_over so the user can fill it in.')
  await unchanged(t)
  await t.handle.fill(text, { timeout: 8000 })
  if (enter) {
    await t.handle.press('Enter')
    await new Promise(r => setTimeout(r, 1200))
  }
  return browserRead()
}
export const browserScreenshot = async () => (await page()).screenshot({ type: 'jpeg', quality: 75 })
