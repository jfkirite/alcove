// The messages of a chat, with every step an agent takes.
import { Fragment, useEffect, useRef, useState } from 'react'
import { visible } from '../../server/visible.ts'
import { about, api, type Message, type Part, type ToolPart } from './api.ts'
import { Button, CopyButton } from './components/controls.tsx'
import { Icon } from './components/Icon.tsx'
import { Markdown } from './components/Markdown.tsx'
import { ModelView } from './components/ModelView.tsx'
import { Sound } from './components/Sound.tsx'
import { shell } from './shell.ts'
import { AnswerTools, Asked } from './components/Turn.tsx'
import type { Turns } from './turns.ts'
import { useLook } from './looks/index.ts'
import type { Size } from './looks/look.tsx'
import { UndoReply, UndoStep } from './Undo.tsx'

/** What each tool is called on screen, and the one detail worth showing beside it. */
const TOOLS: Record<string, [name: string, detail?: string]> = {
  web_search: ['Search the web', 'query'],
  web_fetch: ['Read page', 'url'],
  weather: ['Look up the weather', 'place'],
  open_app: ['Open app', 'name'],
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
  run_as_admin: ['Change the system', 'reason'],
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
// The steps of other agents are named in whole phrases, such as a command or a file, which stay as they are.
export const nameOf = (tool: string) =>
  TOOLS[tool]?.[0] ?? visible(/\s/.test(tool) ? tool : tool.replace(/__/g, ': ').replace(/_/g, ' '))
const STATES: Record<ToolPart['state'], string> = {
  waiting: 'Waiting for you',
  running: 'Running',
  done: 'Done',
  failed: 'Failed',
  declined: 'Declined',
}
const time = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`)
const kindOf = (file: string) =>
  /\.(mp4|webm)$/.test(file)
    ? 'video'
    : /\.(mp3|wav|ogg|flac|m4a|aac|weba)$/.test(file)
      ? 'sound'
      : /\.glb$/.test(file)
        ? 'model'
        : 'picture'
/** A file name people recognise, from the words that made it, such as "a-red-kite-over-green-hills.png". */
function fileName(prompt: unknown, file: string) {
  const words = String(prompt ?? '')
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu)
  return `${words?.slice(0, 8).join('-').slice(0, 60) || 'alcove'}${file.slice(file.lastIndexOf('.'))}`
}

type MediaProps = {
  file: string
  prompt?: unknown
  /** The size of the frame it was made in, if that is known. */
  size?: Size
  /** It was finished just now, in front of the user. */
  fresh?: boolean
  onAnimate?: (file: string) => void
}
function Media({ file, prompt, size, fresh = false, onAnimate }: MediaProps) {
  const look = useLook()
  const src = `/media/${file}`
  const kind = kindOf(file)
  const download = (
    <a className="button" href={src} download={fileName(prompt, file)}>
      <Icon name="download" size={16} />
      Download
    </a>
  )
  if (kind === 'model') {
    return (
      <figure className="media">
        <ModelView src={src}>{download}</ModelView>
      </figure>
    )
  }
  return (
    <figure className="media">
      {kind === 'sound' ? (
        <Sound src={src} />
      ) : (
        <look.Made size={size} fresh={fresh}>
          {kind === 'video' ? <video src={src} controls loop playsInline /> : <img src={src} alt="Generated result" />}
        </look.Made>
      )}
      <figcaption>
        {download}
        {onAnimate && kind === 'picture' && (
          <Button look="ghost" icon="play" onClick={() => onAnimate(file)}>
            Animate this
          </Button>
        )}
      </figcaption>
    </figure>
  )
}

const textOf = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v))
function Facts({ rows, strong }: { rows: [string, unknown][]; strong?: boolean }) {
  if (!rows.length) return null
  return (
    <dl className={`facts ${strong ? 'strong' : ''}`}>
      {rows.map(([k, v], i) => (
        <div key={i}>
          <dt>{visible(k.replace(/_/g, ' '))}</dt>
          <dd>{visible(textOf(v))}</dd>
        </div>
      ))}
    </dl>
  )
}

const runs = (p: ToolPart) => p.name === 'run_command' || p.name === 'run_as_admin'
/** The command or file text of a step, which reads better on its own than in a list. */
const bodyOf = (p: ToolPart) =>
  visible(String((runs(p) ? p.args.command : p.name === 'write_file' ? p.args.content : '') ?? ''))

type StepProps = { part: ToolPart; runId?: string; open: boolean; onAnimate: (file: string) => void }
function Step({ part: p, runId, open: openAtFirst, onAnimate }: StepProps) {
  const look = useLook()
  const [open, setOpen] = useState(openAtFirst)
  useEffect(() => setOpen(openAtFirst), [openAtFirst])

  const asking = p.state === 'waiting' && !!runId
  const made = p.name.startsWith('generate_')
  // What a connected service made is a result too. Pictures the app takes for itself stay inside the step.
  const shown = open || made || p.name.includes('__')
  const detail = p.args[TOOLS[p.name]?.[1] ?? '']
  const body = bodyOf(p)
  const clip = p.name === 'generate_video'
  const kind = clip ? 'video' : 'image'
  const size = {
    width: Number(p.args.width) || (clip ? 832 : 1024),
    height: Number(p.args.height) || (clip ? 480 : 1024),
  }
  // Only what was finished before the user's eyes is revealed, not every picture of an older chat.
  const watched = useRef(false)
  if (p.state === 'running') watched.current = true
  return (
    <section className={`tool ${p.state} ${p.depth ? 'nested' : ''}`} role="group" aria-label={nameOf(p.name)}>
      <button type="button" className="tool-head" aria-expanded={open || asking} onClick={() => setOpen(!open)}>
        <look.Sign state={p.state} />
        <b>{nameOf(p.name)}</b>
        <span className="truncate">{detail === undefined || asking ? '' : visible(String(detail))}</span>
        <span className="tool-state">{p.progress ?? (p.state === 'done' && p.ms ? time(p.ms) : STATES[p.state])}</span>
      </button>
      {asking && <Question part={p} runId={runId} />}
      {p.state === 'running' && made && (
        <div className="tool-making" data-mode={kind}>
          <look.Making size={size} share={p.share} />
        </div>
      )}
      {p.state === 'running' && (made || p.share !== undefined) && (
        <div className="tool-progress" data-mode={kind}>
          {p.share !== undefined && (
            <>
              <progress max={1} value={p.share} aria-label="How much is done" />
              <span className="percent">{Math.round(p.share * 100)}%</span>
            </>
          )}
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
      {open && <UndoStep id={p.id} live={!!runId} />}
      {shown && !!p.media?.length && (
        <div className="tool-body" data-mode={kind}>
          {p.media.map(f => (
            <Media
              key={f}
              file={f}
              prompt={p.args.prompt ?? p.args.text}
              size={made ? size : undefined}
              fresh={made && watched.current}
              onAnimate={made ? onAnimate : undefined}
            />
          ))}
        </div>
      )}
    </section>
  )
}

/** Asks the user to allow a step, or to do something only they may do. */
export function Question({ part: p, runId }: { part: ToolPart; runId: string }) {
  const look = useLook()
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
      <look.Asking>
        <p>{visible(String(p.args.request ?? 'The agent needs you to do something.'))}</p>
        <p className="note">
          {shell
            ? 'Do it yourself: in the Browser panel if it is about a web page.'
            : 'Do it yourself in the open window.'}{' '}
          The agent waits until you are done. It never sees your passwords.
        </p>
        <div className="tool-actions">
          <Button look="solid" disabled={!ready} onClick={() => answer('yes')}>
            I'm done, continue
          </Button>
          <Button disabled={!ready} onClick={() => answer('no')}>
            Skip this
          </Button>
        </div>
        {error && <p className="error">{error}</p>}
      </look.Asking>
    )
  }

  const about = p.about ?? []
  // What the app worked out itself replaces the model's own words for the same thing.
  const covered = about.length ? ['reason', 'path', 'control', 'element'] : ['reason']
  if (p.name === 'open_app') covered.push('name')
  const rest = Object.entries(p.args).filter(([k]) => !covered.includes(k))
  const body = bodyOf(p)
  const texts = [p.name, ...Object.entries(p.args).flat(), ...about.flatMap(a => [a.label, a.value])].map(textOf)
  const onceOnly = p.once || p.name.startsWith('desktop_') || p.name === 'start_hermes'
  return (
    <look.Asking>
      <Facts strong rows={about.map(a => [a.label, a.value])} />
      {p.preview?.map(f => (
        <img key={f} src={`/media/${f}`} alt="The part of your screen this step would use" />
      ))}
      {body ? <pre className={runs(p) ? 'whole' : ''}>{body}</pre> : <Facts rows={rest} />}
      {!!p.args.reason && <p className="note">The agent's reason: {visible(String(p.args.reason))}</p>}
      {texts.some(t => visible(t) !== t) && (
        <p className="note">
          Marks such as [U+202E] stand for hidden characters. They can make a name or a command look like another one.
        </p>
      )}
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
    </look.Asking>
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
const ALWAYS_SHOWN = /stopped|declined|password|cut off|left out|cloud|usage|memory is short|can't use tools|undo/i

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
          <Fragment key={i}>
            <p className="error" role="alert">
              {p.text}
            </p>
            {p.command && (
              <div className="bar">
                <pre className="command stretch">{p.command}</pre>
                <CopyButton text={p.command} />
              </div>
            )}
          </Fragment>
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
  turns: Turns
}
export function Thread({ messages, live, runId, details, onAnimate, turns }: ThreadProps) {
  const look = useLook()
  const waiting = live?.find((p): p is ToolPart => p.type === 'tool' && p.state === 'waiting')
  const lead = waiting?.needs === 'handover' ? 'Your turn' : 'Waiting for your answer'
  return (
    <div className="thread">
      <p className="only-read" role="status">
        {waiting && `${lead}: ${nameOf(waiting.name)}`}
      </p>
      {messages.map((m, i) => {
        const place = turns.versions(m.id)[0] ?? m.id // the same for every version, so the focus stays on its arrows
        if (m.role === 'user')
          return <Asked key={place} message={m} turns={turns} sent={!!live && i >= messages.length - 2} />
        const now = live && i === messages.length - 1 ? live : null
        return (
          <article key={place} className={`answered turn ${now ? 'live' : ''}`} data-message={m.id}>
            <Reply parts={now ?? m.parts} runId={now ? runId : undefined} details={details} onAnimate={onAnimate} />
            {!now && <UndoReply id={m.id} />}
            {now && !waiting && (
              <p className="working" role="status">
                <look.Working />
                Working
              </p>
            )}
            {!now && (
              <AnswerTools
                asked={messages[i - 1]?.role === 'user' ? messages[i - 1] : undefined}
                answer={m}
                turns={turns}
                later={i < messages.length - 1}
              />
            )}
          </article>
        )
      })}
    </div>
  )
}
