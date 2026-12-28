// Finds chats by their title and by what was said in them, in all projects.
import { useEffect, useState, type KeyboardEvent } from 'react'
import { api, type Found, type Project } from './api.ts'
import { IconButton, Input } from './components/controls.tsx'
import { Icon } from './components/Icon.tsx'
import type { Goal } from './found.ts'

/** What was found so far. Looks once the typing rests for a moment, and again while older chats are still being read. */
function useFound(text: string) {
  const [found, setFound] = useState<Found | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!text.trim()) return setFound(null)
    let current = true
    const look = async () => {
      try {
        const f = await api<Found>(`search?q=${encodeURIComponent(text)}`)
        if (!current) return
        setFound(f)
        setError('')
        if (f.reading) timer = setTimeout(look, 1000)
      } catch (e) {
        if (current) setError((e as Error).message)
      }
    }
    let timer = setTimeout(look, 150)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [text])
  return { found, error }
}

const Marked = ({ text }: { text: [string, boolean][] }) =>
  text.map(([t, hit], i) => (hit ? <mark key={i}>{t}</mark> : t))

/** The arrow keys go from the box through everything that was found, and back. */
export function searchKeys(e: KeyboardEvent<HTMLElement>) {
  const by = { ArrowDown: 1, ArrowUp: -1 }[e.key]
  if (!by) return
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>('.search input, .found button')]
  const at = all.indexOf(e.target as HTMLElement)
  if (at < 0) return
  e.preventDefault()
  all[at + by]?.focus()
}
export function SearchBox({ text, onChange }: { text: string; onChange: (text: string) => void }) {
  return (
    <div className="search">
      <Icon name="search" size={16} />
      <Input
        type="search"
        aria-label="Find a chat"
        placeholder="Find a chat"
        maxLength={200}
        value={text}
        onChange={onChange}
        onKeyDown={e => {
          if (e.key !== 'Escape' || !text) return
          e.stopPropagation() // which would close the sidebar in a small window
          onChange('')
        }}
      />
      {text && <IconButton small icon="close" label="Clear the search" onClick={() => onChange('')} />}
    </div>
  )
}

type Props = {
  text: string
  chatId: string
  projects: Project[]
  onChat: (id: string, place?: Goal) => void
}
export function SearchResults({ text, chatId, projects, onChat }: Props) {
  const { found, error } = useFound(text)
  const count = found?.list.length ?? 0
  const said = !found ? '' : count === 1 ? '1 chat found' : `${count} chats found`
  return (
    <>
      <h2 className="side-heading" role="status">
        {said || 'Looking'}
      </h2>
      <div className="side-list fill found">
        {error && <p className="note error">{error}</p>}
        {found?.instead.map(([written, meant]) => (
          <p className="note" key={written}>
            Nothing has "{written}". Showing "{meant}" instead.
          </p>
        ))}
        {found?.list.map(({ chat, title, places }) => {
          const project = projects.find(p => p.id === chat.projectId)
          return (
            <section key={chat.id} aria-current={chat.id === chatId || undefined}>
              <button type="button" className="found-chat" title={chat.title} onClick={() => onChat(chat.id)}>
                <i className="dot" data-mode={chat.mode} />
                <span className="truncate">
                  <Marked text={title} />
                </span>
                {project && (
                  <span className="note">
                    <Icon name="folder" size={13} />
                    <span className="truncate">{project.name}</span>
                  </span>
                )}
              </button>
              {places.map(p => (
                <button
                  type="button"
                  className="found-place"
                  key={p.message}
                  onClick={() => onChat(chat.id, { message: p.message, words: found.words })}
                >
                  {p.mine && <b>You: </b>}
                  <Marked text={p.text} />
                </button>
              ))}
            </section>
          )
        })}
        {found && !count && !found.reading && <p className="note">Nothing found. Try fewer or other words.</p>}
        {found?.reading && <p className="note">Older chats are still being read. More may appear.</p>}
      </div>
    </>
  )
}
