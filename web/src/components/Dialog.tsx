// A window on top of the page.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from './controls.tsx'

type DialogProps = { title: string; wide?: boolean; full?: boolean; onClose: () => void; children: ReactNode }
/** A window over the app. Escape closes it, and focus returns to where it was. */
export function Dialog({ title, wide, full, onClose, children }: DialogProps) {
  const box = useRef<HTMLDialogElement>(null)
  // Closed while it is still on the page. After that, the browser no longer gives the focus back.
  useLayoutEffect(() => {
    const d = box.current
    if (d && !d.open) d.showModal()
    return () => d?.close()
  }, [])
  return (
    <dialog
      ref={box}
      className={`dialog ${full ? 'full' : wide ? 'wide' : ''}`}
      aria-label={title}
      onCancel={e => {
        e.preventDefault()
        onClose()
      }}
      onClick={e => e.target === e.currentTarget && onClose()}
    >
      <div className="dialog-body">
        <h2>{title}</h2>
        {children}
      </div>
    </dialog>
  )
}

type Question = { title: string; body: string; action: string; danger?: boolean }
let show: ((q: (Question & { answer: (yes: boolean) => void }) | null) => void) | null = null
/** Asks the user before something that can't be taken back. */
export const ask = (q: Question) => new Promise<boolean>(answer => (show ? show({ ...q, answer }) : answer(false)))

/** Shows the questions from ask(). There is one of these in the app. */
export function Questions() {
  const [q, setQ] = useState<(Question & { answer: (yes: boolean) => void }) | null>(null)
  useEffect(() => {
    show = setQ
    return () => {
      show = null
    }
  }, [])
  if (!q) return null
  const done = (yes: boolean) => {
    setQ(null)
    q.answer(yes)
  }
  return (
    <Dialog title={q.title} onClose={() => done(false)}>
      {q.body.split('\n\n').map(p => (
        <p key={p}>{p}</p>
      ))}
      <div className="dialog-actions">
        <Button autoFocus onClick={() => done(false)}>
          Cancel
        </Button>
        <Button look={q.danger ? 'danger' : 'solid'} onClick={() => done(true)}>
          {q.action}
        </Button>
      </div>
    </Dialog>
  )
}
