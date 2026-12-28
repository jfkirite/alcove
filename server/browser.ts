// The agent's own browser. In the app window it is the Browser panel. Without that window it is a separate Chrome.
// Both have their own sign-ins and never see those of your normal browser, and the rules here are the same for both.
import fs from 'node:fs'
import path from 'node:path'
import { chrome } from './browser-chrome.ts'
import { panel, unmarkPage } from './browser-panel.ts'
import { DATA } from './config.ts'
import { assertHost } from './net.ts'
import type { About, Reading } from './page.ts'

/** One real control, as it was shown to the user. `ref` is how the browser finds it again. */
export type Target = About & { url: string; ref: unknown }
/** What each of the two browsers can do. Every chat has a page of its own, so chats never mix pages. */
export type Driver = {
  open: (chat: string, url: string) => Promise<void>
  /** `notes` tell what happened on its own, such as a message of the page or a download that was stopped. */
  read: (chat: string) => Promise<Reading & { url: string; notes: string[] }>
  /** Fixes on one control, so the page can't swap in another while the user is deciding. */
  find: (chat: string, n: number) => Promise<Target | null>
  /** Presses exactly this control, or throws CHANGED. */
  click: (chat: string, t: Target) => Promise<void>
  type: (chat: string, t: Target, text: string, enter: boolean) => Promise<void>
  /** A JPEG of what can be seen, or null when a password can be read on it. */
  picture: (chat: string) => Promise<Buffer | null>
  /** Ends what the page is loading. */
  stop: (chat: string) => void
  drop: (chat: string) => void
  /** Closes every page and forgets all sign-ins. */
  clear: () => Promise<void>
  close: () => Promise<void>
}

const now = (): Driver => (panel.here() ? panel : chrome)

/** Waits for the browser, but not longer than the user wants to. */
async function during<T>(chat: string, signal: AbortSignal, work: Promise<T>): Promise<T> {
  signal.throwIfAborted()
  let stop = () => {}
  const stopped = new Promise<never>((_, no) => {
    stop = () => {
      now().stop(chat)
      no(signal.reason)
    }
    signal.addEventListener('abort', stop, { once: true })
  })
  work.catch(() => {}) // it may end after nobody waits for it any more
  try {
    return await Promise.race([work, stopped])
  } finally {
    signal.removeEventListener('abort', stop)
  }
}

export async function browserOpen(chat: string, url: string, signal: AbortSignal) {
  const u = new URL(/^https?:/i.test(url) ? url : 'https://' + url)
  if (!/^https?:$/.test(u.protocol)) throw new Error('Only http and https pages can be opened.')
  assertHost(u.hostname)
  await during(chat, signal, now().open(chat, u.href))
  return browserRead(chat, signal)
}
export async function browserRead(chat: string, signal: AbortSignal): Promise<string> {
  const r = await during(chat, signal, now().read(chat))
  return [
    `Page: ${r.title}\nAddress: ${r.url}`,
    r.password &&
      'NOTE: this page has a password field. Call hand_over so the user can sign in. Never fill it in yourself.',
    ...r.notes.map(n => `NOTE: ${n}`),
    `\n${r.text}\n\nControls:\n${r.items.join('\n') || '(none)'}`,
  ]
    .filter(Boolean)
    .join('\n')
}
export async function browserTarget(chat: string, n: unknown): Promise<Target> {
  const t = Number.isInteger(Number(n)) ? await now().find(chat, Number(n)) : null
  if (!t) throw new Error(`There is no control number ${n}. Call browser_read to get the current list.`)
  return t
}
export async function browserClick(chat: string, t: Target, signal: AbortSignal) {
  await during(chat, signal, now().click(chat, t))
  return browserRead(chat, signal)
}
export async function browserType(chat: string, t: Target, text: string, enter: boolean, signal: AbortSignal) {
  if (t.secret) {
    unmarkPage(chat) // nothing is asked, so nothing else would remove the mark
    throw new Error('This is a sign-in or payment field. Call hand_over so the user can fill it in.')
  }
  await during(chat, signal, now().type(chat, t, text, enter))
  return browserRead(chat, signal)
}
export async function browserScreenshot(chat: string, signal: AbortSignal): Promise<Buffer> {
  const picture = await during(chat, signal, now().picture(chat))
  if (!picture)
    throw new Error(
      'A password or card number can be read on this page, so no picture was taken. Use browser_read, or call hand_over so the user can finish that step.',
    )
  return picture
}

/** A chat that was deleted takes its page with it. */
export const dropPage = (chat: string) => now().drop(chat)
/** Closes the pages and forgets every sign-in made in them, also those of the separate window from before. */
export async function clearBrowser() {
  await now().clear()
  fs.rmSync(path.join(DATA, 'browser-profile'), { recursive: true, force: true })
}
export const closeBrowser = () => now().close()
