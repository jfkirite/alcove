// Choosing which tools of a connection the agents get.
import { useEffect, useState } from 'react'
import type { toolsOf } from '../../../server/mcp.ts'
import { api, type Connection } from '../api.ts'
import { Button, Input } from '../components/controls.tsx'
import { Dialog } from '../components/Dialog.tsx'
import { ErrorText, useAction } from './page.tsx'

type Tool = ReturnType<typeof toolsOf>[number]
const MOST = 60
/** More rows than this are slow to draw and nobody reads them. The search finds the rest. */
const ROWS = 150

type Props = { connection: Connection; contextSize: number; onClose: () => void; onSaved: () => void }
export function ToolChoice({ connection: c, contextSize, onClose, onSaved }: Props) {
  const { error, run } = useAction()
  const [tools, setTools] = useState<Tool[]>([])
  const [on, setOn] = useState(new Set<string>())
  const [search, setSearch] = useState('')
  useEffect(() => {
    const load = async () => {
      const all = await api<Tool[]>(`connections/${c.id}/tools`)
      setTools([...all.filter(t => t.on), ...all.filter(t => !t.on)])
      setOn(new Set(all.filter(t => t.on).map(t => t.name)))
    }
    void run(load())
  }, [c.id, run])

  const flip = (name: string) => {
    const now = new Set(on)
    if (!now.delete(name)) now.add(name)
    setOn(now)
  }
  const save = async () => {
    if (await run(api(`connections/${c.id}/tools`, { names: [...on] }))) onSaved()
  }
  const words = search.toLowerCase().split(/\s+/).filter(Boolean)
  const hits = tools.filter(t => {
    const text = `${t.name} ${t.name.replace(/[_-]/g, ' ')} ${t.description}`.toLowerCase()
    return words.every(w => text.includes(w))
  })
  // About three letters to a token.
  const letters = tools.reduce((n, t) => n + (on.has(t.name) ? t.size : 0), 0)
  const share = Math.round((letters / 3.2 / contextSize) * 100)
  return (
    <Dialog title={`Tools of ${c.name}`} wide onClose={onClose}>
      <p className="note">
        A tool is one thing your agent can do with this connection. {on.size} of {tools.length} are chosen, and you can
        choose up to {MOST}. The agent can only use the chosen ones.{' '}
        {share > 0 && `They fill about ${share}% of what the model can keep in mind, so choose only what you need.`}
      </p>
      {tools.length > 12 && (
        <Input type="search" aria-label="Search tools" placeholder="Search tools" value={search} onChange={setSearch} />
      )}
      <ul className="tool-choice">
        {hits.slice(0, ROWS).map(t => (
          <li key={t.name}>
            <label className="choice">
              <input
                type="checkbox"
                checked={on.has(t.name)}
                disabled={!on.has(t.name) && on.size >= MOST}
                onChange={() => flip(t.name)}
              />
              <span className="switch-text">
                <b>{t.name}</b>
                <span className="note">{t.description}</span>
              </span>
            </label>
          </li>
        ))}
        {hits.length > ROWS && (
          <li className="note">{(hits.length - ROWS).toLocaleString()} more. Search to find them.</li>
        )}
        {!hits.length && !!words.length && <li className="note">No tool matches your search.</li>}
      </ul>
      <ErrorText text={error} />
      <div className="dialog-actions">
        <Button look="ghost" disabled={!on.size} onClick={() => setOn(new Set())}>
          Clear all
        </Button>
        <Button onClick={onClose}>Cancel</Button>
        <Button look="solid" disabled={!tools.length} onClick={save}>
          Save
        </Button>
      </div>
    </Dialog>
  )
}
