// State shared by the pages: live updates, status and small helpers.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api, follow, type How, type Message, type Mode, type Part, type Settings, type Status } from './api.ts'
import type { Effects } from './looks/look.tsx'

/** Asks the server how things are every two seconds, and notices when it is gone or back. */
export function useStatus(onBack: () => void) {
  const [status, setStatus] = useState<Status | null>(null)
  const [offline, setOffline] = useState(false)
  const back = useRef(onBack)
  back.current = onBack
  useEffect(() => {
    let timer = 0
    let on = true
    let wasOffline = false
    const tick = async () => {
      if (!document.hidden) {
        try {
          setStatus(await api<Status>('status'))
          if (wasOffline) back.current()
          wasOffline = false
        } catch {
          wasOffline = true
        }
        setOffline(wasOffline)
      }
      if (on) timer = window.setTimeout(tick, 2000)
    }
    void tick()
    return () => {
      on = false
      clearTimeout(timer)
    }
  }, [])
  return { status, offline }
}

/** Follows the user's choice, or the computer's when it is set to match. */
export function useTheme(theme: 'system' | 'light' | 'dark' | undefined) {
  useLayoutEffect(() => {
    if (!theme) return // until the settings are here, the page is as the server has marked it
    if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme
    else delete document.documentElement.dataset.theme
  }, [theme])
}

/**
 * How much moves on screen: the user's choice, or what the computer asks for until they make one. The styles read it from
 * the page, and also when things should rest: while a picture or video needs the graphics card, while a question waits for
 * the user, and while nobody can see the window.
 */
export function useEffects(chosen: Settings['effects'] | undefined, making: boolean, waiting: boolean): Effects {
  const [less, setLess] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
  const effects = !chosen || chosen === 'auto' ? (less ? 'off' : 'full') : chosen
  useEffect(() => {
    const asks = matchMedia('(prefers-reduced-motion: reduce)')
    const change = () => setLess(asks.matches)
    const hidden = () => document.documentElement.toggleAttribute('data-hidden', document.hidden)
    asks.addEventListener('change', change)
    document.addEventListener('visibilitychange', hidden)
    return () => {
      asks.removeEventListener('change', change)
      document.removeEventListener('visibilitychange', hidden)
    }
  }, [])
  useLayoutEffect(() => {
    const root = document.documentElement
    root.dataset.effects = effects
    root.toggleAttribute('data-making', making)
    root.toggleAttribute('data-waiting', waiting)
  }, [effects, making, waiting])
  return effects
}

/** Loads again and again while the window can be seen. */
export function usePolling(load: () => Promise<unknown>, ms: number) {
  useEffect(() => {
    const timer = setInterval(() => {
      if (!document.hidden) void load().catch(() => {})
    }, ms)
    return () => clearInterval(timer)
  }, [load, ms])
}

const NARROW = 860
export function useNarrow(limit = NARROW) {
  const [narrow, setNarrow] = useState(innerWidth <= limit)
  useEffect(() => {
    const check = () => setNarrow(innerWidth <= limit)
    addEventListener('resize', check)
    return () => removeEventListener('resize', check)
  }, [limit])
  return narrow
}

type Loaded = {
  messages: Message[]
  runId?: string
  chat: { mode: Mode; projectId: string }
  /** The versions of each message that has more than one, by the first message of each. */
  versions: Record<string, string[]>
  /** How each answer was asked for. */
  how: Record<string, How>
}
/** The open chat: its messages, and the reply being written now. */
export function useChat(onError: (e: unknown) => void, onEnd: () => void) {
  const [chatId, setChatId] = useState('')
  const [messages, setMessages] = useState<Message[]>([])
  const [more, setMore] = useState<Pick<Loaded, 'versions' | 'how'>>({ versions: {}, how: {} })
  const [runId, setRunId] = useState('')
  const [live, setLive] = useState<Part[] | null>(null)
  // Changes on every move to another chat, so late answers about the last one are dropped.
  const visit = useRef(0)
  /** The visit in which another answer was just asked for. */
  const asking = useRef(-1)
  const callbacks = useRef({ onError, onEnd })
  callbacks.current = { onError, onEnd }

  const load = useCallback(async (id: string) => {
    const mine = visit.current
    const r = await api<Loaded>(`chats/${id}`)
    if (mine !== visit.current) return null
    setChatId(id)
    setMessages(r.messages)
    setMore({ versions: r.versions ?? {}, how: r.how ?? {} })
    setRunId(r.runId ?? '')
    if (!r.runId) setLive(null)
    return r
  }, [])

  const leave = useCallback((next = '') => {
    visit.current++
    setChatId(next)
    setMessages([])
    setRunId('')
    setLive(null)
    return visit.current
  }, [])

  useEffect(() => {
    if (!runId || !chatId) return
    const mine = visit.current
    const here = () => mine === visit.current
    const ended = () => {
      if (here()) load(chatId).catch(callbacks.current.onError)
      callbacks.current.onEnd()
    }
    return follow(runId, parts => here() && setLive(parts), ended)
  }, [runId, chatId, load])

  const busy = runId !== '' && chatId !== ''
  return { ...more, chatId, messages, runId, live: busy ? (live ?? []) : null, busy, load, leave, visit, asking }
}

/** Keeps the newest text in view while the user is at the bottom, and always shows a question to them. */
export function useFollowBottom(key: string, questionId: string) {
  const scroller = useRef<HTMLDivElement>(null)
  const atBottom = useRef(true)
  const last = useRef(0)
  useEffect(() => {
    const s = scroller.current
    if (!s) return
    atBottom.current = true
    const down = () => {
      if (atBottom.current) s.scrollTop = s.scrollHeight
    }
    const watch = new ResizeObserver(down)
    watch.observe(s)
    if (s.firstElementChild) watch.observe(s.firstElementChild)
    down()
    return () => watch.disconnect()
  }, [key])
  useEffect(() => {
    if (!questionId) return
    const frame = requestAnimationFrame(() =>
      scroller.current?.querySelector('.tool.waiting')?.scrollIntoView({ block: 'nearest' }),
    )
    return () => cancelAnimationFrame(frame)
  }, [questionId])
  const onScroll = () => {
    const s = scroller.current
    if (!s) return
    // Text that arrives in one piece also takes the bottom away. Only someone who scrolls up wants to stay there.
    if (s.scrollHeight - s.scrollTop - s.clientHeight < 90) atBottom.current = true
    else if (s.scrollTop < last.current) atBottom.current = false
    last.current = s.scrollTop
  }
  /** Keeps the place, also when text is added below it. */
  const stay = () => {
    atBottom.current = false
  }
  return { scroller, onScroll, stay }
}
