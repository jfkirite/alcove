// The Browser panel: the page the AI works with, which the user can use at any time. The page itself is not part of
// this interface. The app window lays it over the empty box below, and only knows from here where that box is.
import { useEffect, useLayoutEffect, useRef, useState, type Ref, type RefObject } from 'react'
import { visible } from '../../server/visible.ts'
import type { ToolPart } from './api.ts'
import { Button, IconButton } from './components/controls.tsx'
import { useLook } from './looks/index.ts'
import { shell, type PageState } from './shell.ts'
import { nameOf, Question } from './Thread.tsx'

/** The page is always in front of this interface, so it has to go while anything here lies over its place. */
function covered(box: HTMLElement, r: DOMRect): boolean {
  for (const e of document.querySelectorAll('dialog[open], :popover-open, .sidebar, .backdrop')) {
    const o = e.getBoundingClientRect()
    if (e.matches(':modal') || (o.right > r.left && o.left < r.right && o.bottom > r.top && o.top < r.bottom))
      return true
  }
  const spots = [0.02, 0.5, 0.98].flatMap(x => [0.02, 0.5, 0.98].map(y => [r.left + r.width * x, r.top + r.height * y]))
  return spots.some(([x, y]) => !box.contains(document.elementFromPoint(x, y)))
}
/** Tells the app window where the page of this chat goes, again whenever something on screen may have moved. */
function usePlace(box: RefObject<HTMLElement | null>, chat: string) {
  useLayoutEffect(() => {
    let last = ''
    let frame = 0
    const tell = (place: object | null) => {
      const now = JSON.stringify(place)
      if (now !== last) shell?.tell({ do: 'place', chat, box: place })
      last = now
    }
    const look = () => {
      frame = 0
      const r = box.current!.getBoundingClientRect()
      const { x, y, width, height } = r
      tell(width > 0 && height > 0 && !covered(box.current!, r) ? { x, y, width, height } : null)
    }
    const soon = () => {
      frame ||= requestAnimationFrame(look)
    }
    look()
    const size = new ResizeObserver(soon)
    size.observe(box.current!)
    const change = new MutationObserver(soon)
    change.observe(document.body, { subtree: true, childList: true, attributes: true })
    const moves = ['resize', 'scroll', 'toggle', 'transitionend']
    for (const m of moves) addEventListener(m, soon, true)
    return () => {
      cancelAnimationFrame(frame)
      size.disconnect()
      change.disconnect()
      for (const m of moves) removeEventListener(m, soon, true)
      tell(null)
    }
  }, [box, chat])
}

type Props = {
  ref?: Ref<HTMLElement>
  chat: string
  /** The AI has worked with the page in the reply it is writing now. */
  busy: boolean
  /** A question that waits for the user, and the reply it belongs to. */
  question?: ToolPart
  runId: string
  /** The panel lies over the chat, so a question has to be shown here too. */
  over: boolean
  onClose: () => void
}
export function BrowserPanel({ ref, chat, busy, question, runId, over, onClose }: Props) {
  const box = useRef<HTMLButtonElement & HTMLDivElement>(null)
  const address = useRef<HTMLInputElement>(null)
  const [news, setNews] = useState<PageState | null>(null)
  /** What the user is typing. As soon as they leave the field, it shows where the page really is. */
  const [typed, setTyped] = useState<string | null>(null)
  const page = news?.chat === chat ? news : null
  const look = useLook()
  usePlace(box, chat)

  useEffect(
    () =>
      shell?.listen(n => {
        if (n.page) setNews(n.page)
        if (n.address) address.current?.focus()
      }),
    [],
  )
  // These keys work as in other browsers. F6 goes to the next part of the window, and from the page back here. Loading
  // again is for the page, because the whole app would lose what the user is writing.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const again = e.key === 'F5' || (e.ctrlKey && e.key.toLowerCase() === 'r')
      if (e.key !== 'F6' && !again) return
      e.preventDefault()
      shell?.tell({ do: again ? 'reload' : 'focus', chat })
    }
    addEventListener('keydown', key)
    return () => removeEventListener('keydown', key)
  }, [chat])

  const tell = (what: string, more: object = {}) => shell?.tell({ do: what, chat, ...more })
  const go = () => {
    const text = address.current!.value // also when nothing was changed, which loads the page again
    if (text.trim()) tell('go', { text })
    address.current!.blur() // so that the next click selects it all again
    setTyped(null)
  }
  // Never the title of the page here: it could pretend to be a message of the app. The address above can be too long to
  // be seen as a whole, and its end says whose website it is.
  const yours = question?.needs === 'handover'
  const site = page?.here && (
    <>
      This page belongs to <b>{URL.parse(page.url)?.host || 'an unknown website'}</b>.{' '}
      {yours && 'Only sign in if that is the website you expect. '}
    </>
  )
  const line = () => {
    if (!busy) return 'The AI is not using this page right now.'
    if (yours) return 'When you are done here, press "I\'m done, continue" in the chat.'
    if (question) return 'The AI waits for your answer in the chat.'
    return 'The AI is using this page. You can too.'
  }
  const words = () => {
    if (page?.problem) {
      return (
        <>
          <p role="alert">{visible(page.problem)}</p>
          {page.url && <Button onClick={() => tell('reload')}>Try again</Button>}
        </>
      )
    }
    if (page?.loading) return <p className="browser-title">Opening the page</p>
    return (
      <>
        <p className="browser-title">The pages that the AI opens appear here.</p>
        <p>You can also open one yourself. Type its address above, or words to search for with DuckDuckGo.</p>
      </>
    )
  }

  return (
    <aside className="files browser" aria-label="Browser" ref={ref} tabIndex={-1}>
      <form
        className="files-head"
        onSubmit={e => {
          e.preventDefault()
          go()
        }}
      >
        <IconButton icon="left" label="Back" disabled={!page?.back} onClick={() => tell('back')} />
        <IconButton icon="right" label="Forward" disabled={!page?.forward} onClick={() => tell('forward')} />
        {page?.loading ? (
          <IconButton icon="stop" label="Stop loading" onClick={() => tell('stop')} />
        ) : (
          <IconButton icon="reset" label="Load again" disabled={!page?.url} onClick={() => tell('reload')} />
        )}
        <input
          ref={address}
          className="input"
          aria-label="Address"
          placeholder="Address or search words"
          spellCheck={false}
          autoComplete="off"
          value={typed ?? page?.url ?? ''}
          onChange={e => setTyped(e.target.value)}
          onFocus={e => {
            setTyped(e.target.value) // it stays as it is until the user is done, also when the page goes on
            e.target.select()
          }}
          onBlur={() => setTyped(null)}
          onKeyDown={e => {
            if (e.key !== 'Escape') return
            const changed = typed !== null && typed !== (page?.url ?? '')
            if (changed) e.stopPropagation() // which would close the panel in a small window
            setTyped(null)
          }}
        />
        <IconButton icon="close" label="Close the panel" onClick={onClose} />
      </form>
      <div className={`browser-loading ${page?.loading ? 'on' : ''}`} data-mode={busy ? 'agent' : undefined} />
      {question && over ? (
        <div className="browser-question tool waiting">
          <p className="browser-asks">
            <look.Sign state="waiting" />
            <b>{nameOf(question.name)}</b>
          </p>
          {site && <p>{site}</p>}
          <Question key={question.id} part={question} runId={runId} />
        </div>
      ) : (
        // Always there with a page, and as wide in each state: the page must not jump when the AI starts or ends.
        (busy || page?.here) && (
          <p className="browser-line" role="status" data-mode={question ? 'image' : busy ? 'agent' : undefined}>
            <i className={`dot ${busy && !question ? 'live' : ''}`} data-mode={busy ? undefined : 'idle'} />
            <span className={busy ? '' : 'note'}>
              {yours && 'Your turn. '}
              {site}
              {line()}
            </span>
          </p>
        )
      )}
      {page?.notice && (
        <div className="browser-line" role="status">
          <span>{visible(page.notice)}</span>
          <IconButton small icon="close" label="Dismiss" onClick={() => tell('seen')} />
        </div>
      )}
      <p className="browser-line browser-keys">Press Enter to go into the page. F6 brings you back.</p>
      {page?.here ? (
        <button
          type="button"
          className="browser-page"
          ref={box}
          aria-label={`Web page: ${visible(page.title || page.url)}. Press Enter to go into it, and F6 to come back.`}
          onClick={() => tell('focus')}
        />
      ) : (
        <div className="browser-page" ref={box}>
          <div className="browser-words">
            {/* Each look draws its own view here. */}
            <i className="browser-view" data-state={page?.problem ? 'problem' : page?.loading ? 'opening' : 'empty'} />
            {words()}
          </div>
        </div>
      )}
    </aside>
  )
}
