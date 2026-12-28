// The agent's browser in the app window. The window started this server and shares a private channel with it, which no
// page, program or agent can reach. Only the few requests below go over it, and the window carries them out.
import type { Driver, Target } from './browser.ts'
import type { Reading } from './page.ts'

type Answer = { id: number; error?: string; value?: unknown }
const waiting = new Map<number, { ok: (v: never) => void; no: (e: Error) => void }>()
let seq = 0
let started = false
/** The window says so when it starts the server. A server that was started in another way has no panel. */
const here = () => process.env.ALCOVE_PANEL === '1' && !!process.connected

function ask<T = void>(what: string, more: object = {}): Promise<T> {
  if (!here()) return Promise.reject(new Error('The Alcove window is closed, so its browser is too.'))
  const id = ++seq
  return new Promise((ok, no) => {
    waiting.set(id, { ok, no })
    process.send!({ id, do: what, ...more }, undefined, undefined, e => {
      if (e && waiting.delete(id)) no(e)
    })
  })
}
const tell = (what: string, more: object = {}) => void ask(what, more).catch(() => {})

/** Tells the window where the guard proxy is. Before that, no page can open there. */
export async function startPanel(proxyPort: number) {
  if (started || !here()) return
  started = true
  process.on('message', (a: Answer) => {
    const w = waiting.get(a?.id)
    if (!w) return
    waiting.delete(a.id)
    if (a.error) w.no(new Error(a.error))
    else w.ok(a.value as never)
  })
  process.on('disconnect', () => {
    for (const w of waiting.values()) w.no(new Error('The Alcove window closed.'))
    waiting.clear()
  })
  await ask('start', { proxyPort })
}
/** The page of the start screen goes with the chat that begins there. */
export const adoptPage = (chat: string) => here() && tell('adopt', { chat })
/** The question about a control is answered, so the mark on it goes. */
export const unmarkPage = (chat: string) => here() && tell('unmark', { chat })
/** Closes pages that nobody has used for so long, except those on screen and those of chats that are at work. */
export const restPages = (idleMs: number, keep: string[]) => here() && tell('rest', { idleMs, keep })

export const panel: Driver & { here: () => boolean } = {
  here,
  open: (chat, url) => ask('open', { chat, url }),
  read: chat => ask<Reading & { url: string; notes: string[] }>('read', { chat }),
  find: (chat, n) => ask<Target | null>('find', { chat, n }),
  click: (chat, t) => ask('click', { chat, target: t }),
  type: (chat, t, text, enter) => ask('type', { chat, target: t, text, enter }),
  picture: async chat => {
    const jpeg = await ask<string | null>('picture', { chat })
    return jpeg === null ? null : Buffer.from(jpeg, 'base64')
  },
  stop: chat => tell('stop', { chat }),
  drop: chat => tell('drop', { chat }),
  clear: () => ask('clear'),
  close: async () => {},
}
