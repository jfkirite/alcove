// The frame shared by all pages.
import { useCallback, useState, type ReactNode } from 'react'
import { useLook } from '../looks/index.ts'

export function Page({ title, lead, children }: { title: string; lead: string; children?: ReactNode }) {
  const look = useLook()
  return (
    <div className="page">
      <div className="page-inner">
        <header>
          <h1>{title}</h1>
          <p className="page-lead">{lead}</p>
          <look.Trim />
        </header>
        {children && <div className="sheet">{children}</div>}
      </div>
    </div>
  )
}
export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="section">
      <h2>{title}</h2>
      {children}
    </section>
  )
}

type ItemProps = {
  name: ReactNode
  note?: ReactNode
  end?: ReactNode
  lead?: ReactNode
  more?: ReactNode
  wraps?: boolean
}
/** A row in a list: a name with a note, something to do at the end, and more below it if needed. */
export function Item({ name, note, end, lead, more, wraps }: ItemProps) {
  return (
    <li className="item">
      <div className={`item-main ${wraps ? 'wraps' : ''}`}>
        {lead}
        <div className="item-text">
          <b>{name}</b>
          {note && <div className="note">{note}</div>}
        </div>
        {end}
      </div>
      {more && <div className="item-more">{more}</div>}
    </li>
  )
}
export const ErrorText = ({ text }: { text: string }) =>
  text ? (
    <p className="error" role="alert">
      {text}
    </p>
  ) : null

/** Runs something and keeps its error message for the page to show. */
export function useAction() {
  const [error, setError] = useState('')
  const run = useCallback(async (work: Promise<unknown>) => {
    setError('')
    try {
      await work
      return true
    } catch (e) {
      setError((e as Error).message)
      return false
    }
  }, [])
  return { error, run }
}
