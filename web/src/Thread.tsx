// The messages of a chat, with every step an agent takes.
import { useEffect, useState } from 'react'
import { about, api, type Message, type Part, type ToolPart } from './api.ts'
import { Button } from './components/controls.tsx'
import { Icon } from './components/Icon.tsx'
import { Markdown } from './components/Markdown.tsx'

/** What each tool is called on screen, and the one detail worth showing beside it. */
const TOOLS: Record<string, [name: string, detail?: string]> = {
  web_search: ['Search the web', 'query'],
  web_fetch: ['Read page', 'url'],
  browser_open: ['Open in browser', 'url'],
  browser_read: ['Read browser page'],
  browser_look: ['Look at browser page'],
  browser_click: ['Click in browser', 'reason'],
  browser_type: ['Type in browser', 'text'],
  list_files: ['List files', 'path'],
  read_file: ['Read file', 'path'],
  write_file: ['Write file', 'path'],
  edit_file: ['Edit file', 'path'],
  run_command: ['Run command', 'reason'],
  git_commit: ['Commit changes', 'message'],
  generate_image: ['Make image', 'prompt'],
  generate_video: ['Make video', 'prompt'],
  delegate: ['Ask a helper', 'title'],
  start_hermes: ['Start Hermes Agent'],
  hand_over: ['Your turn', 'request'],
  desktop_screenshot: ['Look at your screen'],
  desktop_read: ['Read the active window'],
  desktop_press: ['Press a control', 'reason'],
  desktop_click: ['Click on your screen', 'reason'],
  desktop_type: ['Type on your computer', 'text'],
  desktop_key: ['Press keys', 'keys'],
  desktop_scroll: ['Scroll your screen'],
}
const nameOf = (tool: string) => TOOLS[tool]?.[0] ?? tool.replace(/__/g, ': ').replace(/_/g, ' ')
const STATES: Record<ToolPart['state'], string> = {
  waiting: 'Waiting for you',
  running: 'Running',
  done: 'Done',
  failed: 'Failed',
  declined: 'Declined',
}
const time = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`)
const isVideo = (file: string) => /\.(mp4|webm)$/.test(file)
/** A file name people recognise, from the words that made it, such as "a-red-kite-over-green-hills.png". */
function fileName(prompt: unknown, file: string) {
  const words = String(prompt ?? '')
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu)
  return `${words?.slice(0, 8).join('-').slice(0, 60) || 'alcove'}${file.slice(file.lastIndexOf('.'))}`
}

type MediaProps = { file: string; prompt?: unknown; onAnimate?: (file: string) => void }
function Media({ file, prompt, onAnimate }: MediaProps) {
  const src = `/media/${file}`
  return (
    <figure className="media">
      {isVideo(file) ? <video src={src} controls loop playsInline /> : <img src={src} alt="Generated result" />}
      <figcaption>
        <a className="button" href={src} download={fileName(prompt, file)}>
          <Icon name="download" size={16} />
          Download
        </a>
        {onAnimate && !isVideo(file) && (
          <Button look="ghost" icon="play" onClick={() => onAnimate(file)}>
            Animate this
          </Button>
        )}
      </figcaption>
    </figure>
  )
}

function Facts({ rows, strong }: { rows: [string, unknown][]; strong?: boolean }) {
  if (!rows.length) return null
  return (
    <dl className={`facts ${strong ? 'strong' : ''}`}>
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k.replace(/_/g, ' ')}</dt>
          <dd>{typeof v === 'string' ? v : JSON.stringify(v)}</dd>
        </div>
      ))}
    </dl>
  )
}

/** The command or file text of a step, which reads better on its own than in a list. */
const bodyOf = (p: ToolPart) =>
  p.name === 'run_command' ? String(p.args.command ?? '') : p.name === 'write_file' ? String(p.args.content ?? '') : ''

type StepProps = { part: ToolPart; runId?: string; open: boolean; onAnimate: (file: string) => void }
function Step({ part: p, runId, open: openAtFirst, onAnimate }: StepProps) {
  const [open, setOpen] = useState(openAtFirst)
  useEffect(() => setOpen(openAtFirst), [openAtFirst])

  const asking = p.state === 'waiting' && !!runId
  const made = p.name.startsWith('generate_')
  const detail = p.args[TOOLS[p.name]?.[1] ?? '']
  const body = bodyOf(p)
  return (
    <section className={`tool ${p.state} ${p.depth ? 'nested' : ''}`} role="group" aria-label={nameOf(p.name)}>
      <button type="button" className="tool-head" aria-expanded={open || asking} onClick={() => setOpen(!open)}>
        <i className={`dot ${p.state === 'running' ? 'live' : ''}`} />
        <b>{nameOf(p.name)}</b>
        <span className="truncate">{detail === undefined || asking ? '' : String(detail)}</span>
        <span className="tool-state">{p.progress ?? (p.state === 'done' && p.ms ? time(p.ms) : STATES[p.state])}</span>
      </button>
      {asking && <Question part={p} runId={runId} />}
      {p.state === 'running' && p.share !== undefined && (
        <div className="tool-progress" data-mode={p.name === 'generate_video' ? 'video' : 'image'}>
          <progress max={1} value={p.share} aria-label="How much is done" />
          <span>{Math.round(p.share * 100)}%</span>
          <span>{p.left === undefined ? 'Working out how long it takes' : `${about(p.left)} left`}</span>
          {p.rough && (
            <p className="note">
              First time on this computer, so this is a rough guess. The more you make, the better it gets.
            </p>
          )}
        </div>
      )}
      {open && !asking && (body || Object.keys(p.args).length > 0 || p.result) && (
        <div className="tool-body">
          {body ? <pre>{body}</pre> : <Facts rows={Object.entries(p.args)} />}
          {p.result && (
            <>
              <h4>{p.state === 'failed' ? 'What went wrong' : 'Result'}</h4>
              <pre>{p.result.replace(' The user can already see the result.', '')}</pre>
            </>
          )}
        </div>
      )}
      {!open && p.state === 'failed' && (
        <div className="tool-body">
          <p className="error">{p.result}</p>
        </div>
      )}
      {(made || open) && !!p.media?.length && (
        <div className="tool-body">
          {p.media.map(f => (
            <Media key={f} file={f} prompt={p.args.prompt} onAnimate={made ? onAnimate : undefined} />
          ))}
        </div>
      )}
    </section>
  )
}

/** Asks the user to allow a step, or to do something only they may do. */
function Question({ part: p, runId }: { part: ToolPart; runId: string }) {
  const [error, setError] = useState('')
  const [ready, setReady] = useState(false)
  // A new question can appear exactly where the last one was, so its buttons wait a moment before they work.
  useEffect(() => {
    const t = setTimeout(() => setReady(true), 700)
    return () => clearTimeout(t)
  }, [])

  const answer = (decision: 'yes' | 'always' | 'no') => {
    if (!ready) return
    setReady(false)
    api(`runs/${runId}/answer`, { part: p.id, decision }).catch(e => {
      setError(e.message)
      setReady(true)
    })
  }

  if (p.needs === 'handover') {
    return (
      <div className="tool-body">
        <p>{String(p.args.request ?? 'The agent needs you to do something.')}</p>
        <p className="note">Do it yourself in the open window. The agent waits and never sees what you type here.</p>
        <div className="tool-actions">
          <Button look="solid" disabled={!ready} onClick={() => answer('yes')}>
            I'm done, continue
          </Button>
          <Button disabled={!ready} onClick={() => answer('no')}>
            Skip this
          </Button>
        </div>
        {error && <p className="error">{error}</p>}
      </div>
    )
  }

  const about = p.about ?? []
  // What the app worked out itself replaces the model's own words for the same thing.
  // It knows nothing about the tools of connected programs, so all they are given is shown.
  const own = about.length > 0 && !p.name.includes('__')
  const covered = own ? ['reason', 'path', 'control', 'element'] : ['reason']
  const rest = Object.entries(p.args).filter(([k]) => !covered.includes(k))
  const body = bodyOf(p)
  const onceOnly = p.name.startsWith('desktop_') || p.name === 'start_hermes'
  return (
    <div className="tool-body">
      <Facts strong rows={about.map(a => [a.label, a.value])} />
      {p.preview?.map(f => (
        <img key={f} src={`/media/${f}`} alt="The part of your screen this step would use" />
      ))}
      {body ? <pre>{body}</pre> : <Facts rows={rest} />}
      {!!p.args.reason && <p className="note">The agent's reason: {String(p.args.reason)}</p>}
      <div className="tool-actions">
        <Button look="solid" disabled={!ready} onClick={() => answer('yes')}>
          Allow
        </Button>
        {!onceOnly && (
          <Button disabled={!ready} onClick={() => answer('always')}>
            Allow for this reply
          </Button>
        )}
        <Button disabled={!ready} onClick={() => answer('no')}>
          Decline
        </Button>
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  )
}

type Words = Extract<Part, { type: 'text' | 'thinking' }>
function Thinking({ part, live, open: openAtFirst }: { part: Words; live: boolean; open: boolean }) {
  const [open, setOpen] = useState(openAtFirst)
  useEffect(() => setOpen(openAtFirst), [openAtFirst])
  const ms = part.ms ?? 0
  const label = live && part.ms === undefined ? 'Thinking' : `Thought for ${ms < 1000 ? 'a moment' : time(ms)}`
  return (
    <section className="thinking">
      <button type="button" className="expander" aria-expanded={open} onClick={() => setOpen(!open)}>
        {label}
        <Icon name="down" size={14} />
      </button>
      {open && <p>{part.text}</p>}
    </section>
  )
}

/** Notes that matter even when details are hidden. */
const ALWAYS_SHOWN = /stopped|declined|cut off|cloud|usage|memory is short/i

type ReplyProps = { parts: Part[]; runId?: string; details: boolean; onAnimate: (file: string) => void }
function Reply({ parts, runId, details, onAnimate }: ReplyProps) {
  return parts.map((p, i) => {
    switch (p.type) {
      case 'text':
        return p.text.trim() && <Markdown key={i} text={p.text} />
      case 'thinking':
        return <Thinking key={i} part={p} open={details} live={!!runId && i === parts.length - 1} />
      case 'tool':
        return <Step key={p.id} part={p} runId={runId} open={details} onAnimate={onAnimate} />
      case 'step':
        return (
          <h3 key={i} className="step">
            {p.title}
          </h3>
        )
      case 'error':
        return (
          <p key={i} className="error" role="alert">
            {p.text}
          </p>
        )
      case 'image':
        return <Media key={i} file={p.file} />
      case 'status':
        return (
          (details || ALWAYS_SHOWN.test(p.text)) && (
            <p key={i} className="note">
              {p.text}
            </p>
          )
        )
      case 'stats':
        return (
          details &&
          p.promptTokens > 0 && (
            <p key={i} className="note">
              {p.model || 'Model'}: read {p.promptTokens.toLocaleString()} tokens, wrote {p.tokens.toLocaleString()} at{' '}
              {p.perSecond.toFixed(1)} per second, {time(p.ms)} in total
            </p>
          )
        )
    }
  })
}

type ThreadProps = {
  messages: Message[]
  /** The reply being written now, or null. */
  live: Part[] | null
  runId?: string
  details: boolean
  onAnimate: (file: string) => void
}
export function Thread({ messages, live, runId, details, onAnimate }: ThreadProps) {
  const waiting = live?.find((p): p is ToolPart => p.type === 'tool' && p.state === 'waiting')
  const lead = waiting?.needs === 'handover' ? 'Your turn' : 'Waiting for your answer'
  return (
    <div className="thread">
      <p className="only-read" role="status">
        {waiting && `${lead}: ${nameOf(waiting.name)}`}
      </p>
      {messages.map((m, i) => {
        if (m.role === 'user') {
          return (
            <div key={m.id} className="asked">
              {m.parts.map((p, k) =>
                p.type === 'image' ? (
                  <img key={k} src={`/media/${p.file}`} alt="Attached" />
                ) : (
                  p.type === 'text' && <p key={k}>{p.text}</p>
                ),
              )}
            </div>
          )
        }
        const now = live && i === messages.length - 1 ? live : null
        return (
          <article key={m.id} className="answered">
            <Reply parts={now ?? m.parts} runId={now ? runId : undefined} details={details} onAnimate={onAnimate} />
            {now && !waiting && (
              <p className="working" role="status">
                <i className="dot live" />
                Working
              </p>
            )}
          </article>
        )
      })}
    </div>
  )
}
