// Everything the AI did on this computer, over all chats.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Did, Kind } from '../../../server/activity.ts'
import { api, gb } from '../api.ts'
import { Button, Input, OneOf } from '../components/controls.tsx'
import { ask } from '../components/Dialog.tsx'
import { Icon, type IconName } from '../components/Icon.tsx'
import type { Goal } from '../found.ts'
import { usePolling } from '../hooks.ts'
import { FileList, filesText, UndoLine } from '../Undo.tsx'
import { ErrorText, Page, Section, useAction } from './page.tsx'

type Answer = { list: Did[]; more?: number; copies: { bytes: number; days: number } }
const FILTERS = [
  ['', 'All'],
  ['files', 'Files'],
  ['command', 'Commands'],
  ['app', 'Apps and screen'],
  ['service', 'Services'],
  ['media', 'Pictures and videos'],
  ['web', 'Web'],
] as const
const ICONS: Record<Kind, IconName> = {
  files: 'file',
  command: 'terminal',
  app: 'screen',
  service: 'plug',
  media: 'image',
  web: 'globe',
  other: 'flow',
}
const STATES: Partial<Record<Did['state'], string>> = {
  waiting: 'Waits for you',
  running: 'Running now',
  failed: 'Did not work',
  declined: 'You said no',
  stopped: 'Cut off',
}
const ANSWERS: Record<string, string> = {
  yes: 'You allowed this step.',
  always: 'You allowed this and similar steps for the whole reply.',
  earlier: 'You had allowed this for the whole reply.',
  setting: 'You were not asked, because of what you chose in Settings.',
  no: 'You said no, so it was not done.',
}

const DAY = 86_400_000
function dayOf(at: number): string {
  const start = new Date().setHours(0, 0, 0, 0)
  if (at >= start) return 'Today'
  if (at >= start - DAY) return 'Yesterday'
  const year = new Date(at).getFullYear() === new Date().getFullYear() ? undefined : ('numeric' as const)
  return new Date(at).toLocaleDateString('en', { weekday: 'long', day: 'numeric', month: 'long', year })
}
/** Says plainly what can't be taken back. */
function noWayBack(d: Did, days: number): string {
  if (d.state === 'declined' || d.state === 'waiting') return ''
  if (d.total && !d.undo)
    return `This can't be undone any more. Alcove keeps copies for ${days} days, or less when they take too much room.`
  if (d.place === 'Administrator') return "Changes to the system can't be undone here."
  if (d.kind === 'service') return "What was sent to another service can't be undone here."
  if (d.kind === 'app') return "What happened in other programs can't be undone here."
  if (d.kind === 'web' && d.details.some(t => /^(Clicked|Typed)/.test(t)))
    return "What was done on a web page can't be undone here."
  if (['files', 'command'].includes(d.kind) && !d.total && !/^(Built-in agent|Another program|$)/.test(d.agent))
    return 'If this changed files in the folder of the chat, they have an entry of their own, "Changed files", with Undo.'
  if (d.place === 'Full access' && !d.total)
    return "If this command changed something outside the folder of the chat, that can't be undone here."
  return ''
}

export function ActivityPage({ onChat }: { onChat: (id: string, place?: Goal) => void }) {
  const { error, run } = useAction()
  const [kind, setKind] = useState('')
  const [words, setWords] = useState('')
  const [data, setData] = useState<Answer | null>(null)
  const latest = useRef(0) // an answer to an earlier question is dropped
  const shown = useRef(0)

  /** Loads at least as many entries as are shown now, so someone who reads further down keeps their place. */
  const load = useCallback(
    async (least = shown.current) => {
      const mine = ++latest.current
      const get = (before = 0) => api<Answer>(`activity?kind=${kind}&q=${encodeURIComponent(words)}&before=${before}`)
      let r = await get()
      while (r.more && r.list.length < least && mine === latest.current) {
        const next: Answer = await get(r.more)
        r = { ...next, list: [...r.list, ...next.list] }
      }
      if (mine !== latest.current) return
      shown.current = r.list.length
      setData(r)
    },
    [kind, words],
  )
  useEffect(() => {
    const t = setTimeout(() => void run(load(0)), words ? 200 : 0)
    return () => clearTimeout(t)
  }, [load, run, words])
  usePolling(load, 4000)
  const clear = async () => {
    const body =
      'The list of what the AI did is deleted for good. Your files and chats stay, and you can still use Undo in the chats.'
    if (await ask({ title: 'Clear this list?', body, action: 'Clear list', danger: true }))
      await run(api('activity', {}, 'DELETE').then(() => load()))
  }
  const forget = async () => {
    const body = 'What the AI changed until now stays as it is and can no longer be undone.'
    if (await ask({ title: 'Delete the copies for Undo?', body, action: 'Delete copies', danger: true }))
      await run(api('undo', {}, 'DELETE').then(() => load()))
  }

  const days = Map.groupBy(data?.list ?? [], d => dayOf(d.at))
  const searching = !!(kind || words)
  return (
    <Page title="Activity" lead="What the AI did on this computer, over all chats. The newest is at the top.">
      <div className="form">
        <OneOf label="Show" value={kind} options={FILTERS} onChange={setKind} />
        <Input
          type="search"
          aria-label="Search the list"
          placeholder="Search, such as a file name"
          value={words}
          onChange={setWords}
        />
      </div>
      <ErrorText text={error} />
      {data && !data.list.length && (
        <p className="empty">
          {searching ? 'Nothing found.' : 'Nothing yet. What agents do for you will be listed here.'}
        </p>
      )}
      {[...days].map(([day, list]) => (
        <Section key={day} title={day}>
          <ul className="list">
            {list.map(d => (
              <Entry key={d.id} did={d} days={data!.copies.days} onChat={onChat} onUndone={() => void run(load())} />
            ))}
          </ul>
        </Section>
      ))}
      {data?.more && <Button onClick={() => run(load(shown.current + 1))}>Show older</Button>}
      <Section title="About this list">
        <p className="note">
          Alcove writes this list itself, and the AI has no tool to change it. But with Full access, its commands can
          reach all your files, also the one with this list.
        </p>
        <p className="note">
          Alcove leaves out keys and the content of files where it recognises them. Other agents, such as Codex, are
          listed with the steps they report.
        </p>
        <Button look="danger" icon="trash" onClick={clear}>
          Clear list
        </Button>
      </Section>
      {data && (
        <Section title="Copies for Undo">
          <p className="note">
            Before an agent changes files, Alcove keeps a copy of them on this computer, for {data.copies.days} days.{' '}
            {data.copies.bytes ? `The copies take ${gb(data.copies.bytes)} now.` : 'They take no room now.'}
          </p>
          <Button look="danger" icon="trash" onClick={forget}>
            Delete copies
          </Button>
        </Section>
      )}
    </Page>
  )
}

type EntryProps = { did: Did; days: number; onChat: (id: string, place?: Goal) => void; onUndone: () => void }
function Entry({ did: d, days, onChat, onUndone }: EntryProps) {
  const [open, setOpen] = useState(false)
  const time = new Date(d.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  const who = [d.agent, d.model].filter(Boolean).join(', ')
  const files = d.total > 0 ? filesText(d.files, d.total) : ''
  const code = d.kind === 'command'
  const state = d.undo?.state === 'undone' ? 'Undone' : STATES[d.state]
  const last = noWayBack(d, days)
  return (
    <li className="item did">
      <button type="button" className="item-main" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name={ICONS[d.kind]} className="did-icon" />
        <span className="item-text">
          <b>
            {d.title}
            {d.count > 1 && `, ${d.count} steps`}
          </b>
          {(d.detail || files) && (
            <span className={`truncate ${code ? 'did-code' : ''}`}>{d.detail.split('\n')[0] || files}</span>
          )}
          <span className="note">{[time, d.place, who, code && files].filter(Boolean).join(' · ')}</span>
        </span>
        {state && <span className={`tag ${/failed|declined|stopped/.test(d.state) ? 'bad' : 'off'}`}>{state}</span>}
        <Icon name="down" />
      </button>
      {open && (
        <div className="item-more">
          {code && <pre className="command">{d.detail}</pre>}
          {!code && d.count > 1 && (
            <ul className="did-details">
              {d.details.map(t => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          )}
          {!code && d.count === 1 && d.detail && <p className="did-detail">{d.detail}</p>}
          {d.answer && <p className="note">{ANSWERS[d.answer]}</p>}
          {d.undo ? (
            <UndoLine u={d.undo} by="step" open onDone={onUndone} />
          ) : (
            d.total > 0 && <FileList files={d.files} total={d.total} />
          )}
          {last && <p className="note">{last}</p>}
          {d.chat ? (
            <Button icon="chat" onClick={() => onChat(d.chat!.id, { message: d.chat!.message, words: [] })}>
              <span className="truncate">Open "{d.chat.title}"</span>
            </Button>
          ) : (
            <p className="note">
              {d.agent === 'Another program'
                ? 'Asked for by a program that uses the models of Alcove.'
                : 'The chat was deleted.'}
            </p>
          )}
        </div>
      )}
    </li>
  )
}
