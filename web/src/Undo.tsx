// Undo for what agents changed in files: below a step, below a whole reply, and in the list of everything they did.
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { api } from './api.ts'
import type { Change, Outcome, Undoable, undoIn } from '../../server/undo.ts'
import { visible } from '../../server/visible.ts'
import { Button } from './components/controls.tsx'
import { Dialog } from './components/Dialog.tsx'
import { Icon } from './components/Icon.tsx'

type All = ReturnType<typeof undoIn>
const NONE: All = { steps: {}, replies: {} }
const Undos = createContext<{ all: All; changed: () => void }>({ all: NONE, changed() {} })

type ProviderProps = { chat: string; tick: string; onChange: () => void; children: ReactNode }
/** Knows what can be undone in a chat. `tick` changes whenever a step may have ended. */
export function UndoProvider({ chat, tick, onChange, children }: ProviderProps) {
  const [all, setAll] = useState(NONE)
  const [turn, setTurn] = useState(0)
  useEffect(() => {
    let current = true
    api<All>(`undo?chat=${chat}`).then(
      r => current && setAll(r),
      () => {},
    )
    return () => {
      current = false
    }
  }, [chat, tick, turn])
  const changed = useCallback(() => {
    setTurn(t => t + 1)
    onChange()
  }, [onChange])
  return <Undos value={{ all, changed }}>{children}</Undos>
}

export function UndoStep({ id, live }: { id: string; live: boolean }) {
  const { all, changed } = useContext(Undos)
  const u = all.steps[id]
  // When it is the only one, the line below the reply is enough.
  const alone = u && !live && Object.values(all.steps).filter(s => s.message === u.message).length === 1
  return u && !alone ? <UndoLine u={u} by="step" onDone={changed} /> : null
}
export function UndoReply({ id }: { id: string }) {
  const { all, changed } = useContext(Undos)
  const u = all.replies[id]
  return u ? <UndoLine key={id} u={u} by="reply" onDone={changed} /> : null
}

const WHAT: Record<Change['what'], string> = { new: 'New', changed: 'Changed', deleted: 'Deleted' }
/** Says what happened to files: "New file notes.txt" or "Changed 3 files". */
export function filesText(files: Change[], total: number): string {
  if (total === 1) {
    const [f] = files
    const kind = f.path.endsWith('/') ? 'folder' : 'file'
    return `${WHAT[f.what]} ${f.what === 'new' ? `${kind} ` : ''}${visible(f.path)}`
  }
  const same = files.length === total && files.every(f => f.what === files[0].what) ? files[0].what : 'changed'
  return same === 'new' ? `Made ${total} files` : `${WHAT[same]} ${total} files`
}
export function FileList({ files, total }: { files: Change[]; total: number }) {
  return (
    <ul className="undo-files">
      {files.map(f => (
        <li key={f.path}>
          <span className="note">{WHAT[f.what]}</span>
          <span>
            {visible(f.path)}
            {f.stuck && <span className="note"> Can't be undone: {f.stuck}</span>}
          </span>
        </li>
      ))}
      {total > files.length && <li className="note">and {(total - files.length).toLocaleString('en')} more</li>}
    </ul>
  )
}

type LineProps = { u: Undoable; by: 'step' | 'reply'; open?: boolean; onDone: () => void }
/** What was changed, with the button that takes it back or brings it back again. */
export function UndoLine({ u, by, open, onDone }: LineProps) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [asking, setAsking] = useState<Outcome>()
  const [left, setLeft] = useState<Outcome['left']>([])
  const [said, setSaid] = useState('')
  const undone = u.state === 'undone'
  const stuck = u.files.filter(f => f.stuck).length
  const hopeless = u.total === stuck

  const go = async (how?: 'skip' | 'all') => {
    if (busy) return // the button is not disabled, or the keyboard would lose its place
    setBusy(true)
    setSaid('')
    setError('')
    setAsking(undefined)
    try {
      const r = await api<Outcome>('undo', { ...(undone ? { redo: u.redo } : { [by]: u.id }), how })
      if (r.asks) setAsking(r)
      else {
        setLeft(r.left.filter(l => l.why !== 'left as it is now'))
        if (r.done) setSaid(undone ? 'Brought back' : 'Undone')
        onDone()
      }
    } catch (e) {
      setError((e as Error).message)
    }
    setBusy(false)
  }
  if (u.state === 'working') return null
  const asks = asking?.asks,
    cancel = () => setAsking(undefined)
  return (
    <div className="undo">
      <p className="only-read" role="status">
        {said}
      </p>
      <div className="undo-line">
        <details open={open}>
          <summary>
            {undone ? 'Undone: ' : ''}
            {filesText(u.files, u.total)}
          </summary>
          <FileList files={u.files} total={u.total} />
          {u.notes.map(n => (
            <p key={n} className="note">
              {n}
            </p>
          ))}
        </details>
        {undone
          ? u.redo && <Button onClick={() => go()}>Redo</Button>
          : !hopeless && (
              <Button icon="reset" onClick={() => go()}>
                {by === 'reply' && u.total > 1 ? 'Undo all' : 'Undo'}
              </Button>
            )}
      </div>
      {!undone && stuck > 0 && (
        <p className="note">
          {hopeless ? "This can't be undone." : `${stuck} of these can't be undone.`} The list says why.
        </p>
      )}
      {!undone && u.warn && <p className="note">{u.warn}</p>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {asks && (
        <Dialog title="Look at this first" onClose={cancel}>
          <p>{asks.length === 1 ? 'This file needs your answer:' : 'These files need your answer:'}</p>
          <Reasons list={asks} />
          <p>
            {undone
              ? '"Redo all" puts the version of the AI in its place.'
              : '"Undo all" makes it as it was before the AI changed it. A file that was new then is deleted.'}
            {!asks.some(a => a.final) && ` ${undone ? 'Undo' : 'Redo'} brings today's version back.`}
          </p>
          {asking!.left.length > 0 && (
            <>
              <p>{undone ? 'Redo' : 'Undo'} can't change these:</p>
              <Reasons list={asking!.left} />
            </>
          )}
          <div className="dialog-actions">
            <Button autoFocus onClick={cancel}>
              Cancel
            </Button>
            <Button onClick={() => go('skip')}>Leave {asks.length === 1 ? 'this file' : 'these files'}</Button>
            <Button look="danger" onClick={() => go('all')}>
              {undone ? 'Redo all' : 'Undo all'}
            </Button>
          </div>
        </Dialog>
      )}
      {left.length > 0 && (
        <Dialog title="Not everything came back" onClose={() => setLeft([])}>
          <p>These stay as they are now:</p>
          <Reasons list={left} />
          <div className="dialog-actions">
            <Button autoFocus look="solid" onClick={() => setLeft([])}>
              OK
            </Button>
          </div>
        </Dialog>
      )}
    </div>
  )
}
const MOST = 12
const Reasons = ({ list }: { list: Outcome['left'] }) => (
  <ul className="undo-reasons">
    {list.slice(0, MOST).map(a => (
      <li key={a.path}>
        <Icon name="file" size={16} />
        <span>
          <b>{visible(a.path)}</b>
          <span className="note"> {a.why}</span>
        </span>
      </li>
    ))}
    {list.length > MOST && <li className="note">and {list.length - MOST} more</li>}
  </ul>
)
