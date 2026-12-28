// State shared by the pages: live updates, status and small helpers.
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, follow, type Message, type Mode, type Part, type Status } from './api.ts'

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
  useEffect(() => {
    if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme
    else delete document.documentElement.dataset.theme
  }, [theme])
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
export function useNarrow() {
  const [narrow, setNarrow] = useState(innerWidth <= NARROW)
  useEffect(() => {
    const check = () => setNarrow(innerWidth <= NARROW)
    addEventListener('resize', check)
    return () => removeEventListener('resize', check)
  }, [])
  return narrow
}

type Loaded = { messages: Message[]; runId?: string; chat: { mode: Mode; projectId: string } }
/** The open chat: its messages, and the reply being written now. */
export function useChat(onError: (e: unknown) => void, onEnd: () => void) {
  const [chatId, setChatId] = useState('')
  const [messages, setMessages] = useState<Message[]>([])
  const [runId, setRunId] = useState('')
  const [live, setLive] = useState<Part[] | null>(null)
  // Changes on every move to another chat, so late answers about the last one are dropped.
  const visit = useRef(0)
  const callbacks = useRef({ onError, onEnd })
  callbacks.current = { onError, onEnd }

  const load = useCallback(async (id: string) => {
    const mine = visit.current
    const r = await api<Loaded>(`chats/${id}`)
    if (mine !== visit.current) return null
    setChatId(id)
    setMessages(r.messages)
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
  return { chatId, messages, runId, live: busy ? (live ?? []) : null, busy, load, leave, visit }
}

/** Keeps the newest text in view while the user is at the bottom, and always shows a question to them. */
export function useFollowBottom(key: string, questionId: string) {
  const scroller = useRef<HTMLDivElement>(null)
  const atBottom = useRef(true)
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
    if (s) atBottom.current = s.scrollHeight - s.scrollTop - s.clientHeight < 90
  }
  return { scroller, onScroll }
}
