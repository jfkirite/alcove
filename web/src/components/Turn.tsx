// What can be done with a message: copy it, change it, ask again, and go back to an earlier version.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Message, Part } from '../api.ts'
import { MAX_IMAGES, readFiles } from '../Composer.tsx'
import { copyAsRead, markdownOf } from '../copy.ts'
import type { Turns } from '../turns.ts'
import { Button, IconButton } from './controls.tsx'
import { ask } from './Dialog.tsx'
import { Icon, type IconName } from './Icon.tsx'
import { Select } from './Select.tsx'

type CopyProps = { label: string; icon: IconName; copy: () => Promise<void>; children: ReactNode }
function Copy({ label, icon, copy, children }: CopyProps) {
  const [said, setSaid] = useState('')
  const run = async () => {
    setSaid(
      await copy().then(
        () => 'Copied',
        () => 'Not copied',
      ),
    )
    setTimeout(() => setSaid(''), 1600)
  }
  return (
    <Button
      look="ghost"
      icon={said === 'Copied' ? 'check' : icon}
      className={said === 'Copied' ? 'copied' : ''}
      aria-label={said || label}
      title={label}
      onClick={run}
    >
      {said || children}
    </Button>
  )
}

/** Goes between the versions of one place in the chat: "1 of 2". */
function Versions({ id, turns, writer }: { id: string; turns: Turns; writer?: string }) {
  const all = turns.versions(id)
  const at = all.indexOf(id)
  if (at < 0) return null
  const go = (by: number, icon: IconName, label: string) => (
    <IconButton
      small
      icon={icon}
      label={label}
      disabled={turns.busy || !all[at + by]}
      onClick={() => turns.show(all[at + by])}
    />
  )
  return (
    <div className="versions" role="group" aria-label="Versions">
      {go(-1, 'left', 'Earlier version')}
      <span aria-live="polite">
        {at + 1} of {all.length}
      </span>
      {go(1, 'right', 'Later version')}
      {writer && <span className="truncate">{writer}</span>}
    </div>
  )
}

/** Changes that were not sent, by message. They outlive a visit to another page, like the words in the prompt box. */
const unsent = new Map<string, { text: string; images: string[] }>()

/** A message of the user, which can be changed where it stands. */
type AskedProps = { message: Message; turns: Turns; /** It was sent just now. */ sent: boolean }
export function Asked({ message: m, turns, sent }: AskedProps) {
  const [changing, setChanging] = useState(() => unsent.has(m.id))
  const pencil = useRef<HTMLDivElement>(null)
  const text = m.parts.map(p => (p.type === 'text' ? p.text : '')).join('')
  const close = () => {
    unsent.delete(m.id)
    setChanging(false)
    requestAnimationFrame(() => pencil.current?.querySelector<HTMLElement>('.change-message')?.focus())
  }
  if (changing) return <Change message={m} text={text} turns={turns} onClose={close} />
  return (
    <div className="turn mine" data-message={m.id} ref={pencil}>
      <div className={`asked ${sent ? 'sent' : ''}`}>
        {m.parts.map((p, k) =>
          p.type === 'image' ? (
            <img key={k} src={`/media/${p.file}`} alt="Attached" />
          ) : (
            p.type === 'text' && <p key={k}>{p.text}</p>
          ),
        )}
      </div>
      <div className="turn-tools">
        <div className="turn-actions">
          {text && (
            <Copy label="Copy what you wrote" icon="copy" copy={() => navigator.clipboard.writeText(text)}>
              Copy
            </Copy>
          )}
          <Button
            look="ghost"
            icon="pencil"
            className="change-message"
            aria-label="Change what you wrote"
            title={turns.busy ? 'Wait until the answer is finished, or stop it' : 'Change what you wrote'}
            disabled={turns.busy}
            onClick={() => setChanging(true)}
          >
            Change
          </Button>
        </div>
        <Versions id={m.id} turns={turns} />
      </div>
    </div>
  )
}

type ChangeProps = { message: Message; text: string; turns: Turns; onClose: () => void }
function Change({ message: m, text: old, turns, onClose }: ChangeProps) {
  const before = m.parts.flatMap(p => (p.type === 'image' ? [p.file] : []))
  const [kept] = useState(() => unsent.get(m.id))
  const [text, setText] = useState(kept?.text ?? old)
  const [images, setImages] = useState(kept?.images ?? before)
  const [note, setNote] = useState('')
  const [sending, setSending] = useState(false)
  const box = useRef<HTMLTextAreaElement>(null)
  const files = useRef<HTMLInputElement>(null)
  const ready = !sending && !turns.busy && (text.trim() !== '' || images.length > 0)
  const leaves = turns.notice(m, images.length > 0)
  const onlyText = turns.onlyText(m)

  useEffect(() => {
    if (kept) return // it opened together with the chat
    const t = box.current!
    t.focus()
    t.setSelectionRange(t.value.length, t.value.length)
  }, [])
  useEffect(() => {
    const t = box.current!
    t.style.height = 'auto'
    t.style.height = `${t.scrollHeight}px`
  }, [text])

  useEffect(() => {
    if (text === old && images.join() === before.join()) unsent.delete(m.id)
    else unsent.set(m.id, { text, images })
  }, [text, images])

  const attach = async (list: Iterable<File>) => {
    const added = await readFiles(list, MAX_IMAGES - images.length)
    setNote(added.note)
    setText(now => [now, added.text].filter(Boolean).join('\n\n'))
    setImages(now => [...now, ...added.images].slice(0, MAX_IMAGES))
  }
  const send = async () => {
    if (!ready) return
    setSending(true)
    // The words stay here when it does not work.
    if (await turns.again(m.id, { change: { text, images } })) onClose()
    else setSending(false)
  }
  return (
    <form
      className="turn change"
      aria-label="Change what you wrote"
      data-message={m.id}
      onSubmit={e => {
        e.preventDefault()
        void send()
      }}
    >
      {images.length > 0 && (
        <div className="attached">
          {images.map((src, i) => (
            <span key={src.slice(-60) + i}>
              <img src={src.startsWith('data:') ? src : `/media/${src}`} alt={`Attached picture ${i + 1}`} />
              <button
                type="button"
                aria-label={`Remove picture ${i + 1}`}
                onClick={() => setImages(images.filter((_, k) => k !== i))}
              >
                <Icon name="close" size={12} />
              </button>
            </span>
          ))}
        </div>
      )}
      <textarea
        ref={box}
        rows={1}
        aria-label="What you wrote"
        value={text}
        onChange={e => setText(e.target.value)}
        onPaste={e => {
          if (!e.clipboardData.files.length) return
          e.preventDefault()
          if (onlyText) setNote('A flow can only take text.')
          else void attach(e.clipboardData.files)
        }}
        onKeyDown={e => {
          if (e.key === 'Escape' && text === old) onClose()
          if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
          e.preventDefault()
          void send()
        }}
      />
      {note && (
        <p className="note" role="status">
          {note}
        </p>
      )}
      <p className="note">
        Your old message and everything after it are kept. The arrows below the message bring them back. Files that the
        AI changed stay as they are now.
      </p>
      {leaves && (
        <p className="note" role="status">
          {leaves}
        </p>
      )}
      <div className="change-end">
        {!onlyText && (
          <>
            <input
              ref={files}
              type="file"
              multiple
              hidden
              onChange={e => {
                void attach([...(e.target.files ?? [])])
                e.target.value = ''
              }}
            />
            <IconButton icon="clip" label="Attach pictures or text files" onClick={() => files.current?.click()} />
          </>
        )}
        <span className="space" />
        <Button onClick={onClose}>Cancel</Button>
        <Button type="submit" look="solid" disabled={!ready}>
          Send
        </Button>
      </div>
    </form>
  )
}

/** Steps that only look at something, or make something new in the chat. */
const LOOKS =
  /^(web_|weather|browser_(open|read|look)|list_files|read_file|generate_|delegate|hand_over|start_hermes|Spending limit|desktop_(screenshot|read|scroll))/
const did = (parts: Part[]) => parts.some(p => p.type === 'tool' && p.state === 'done' && !LOOKS.test(p.name))

type AnswerProps = { asked?: Message; answer: Message; turns: Turns; /** More was said after it. */ later: boolean }
/** What can be done with an answer, in a row below it. */
export function AnswerTools({ asked, answer, turns, later }: AnswerProps) {
  const markdown = markdownOf(answer.parts)
  const others = asked ? turns.others(asked, answer) : []
  const again = async (picked?: string) => {
    if (!asked) return
    const body = [
      later && 'The messages after this answer are kept together with it. The arrows below the answer bring them back.',
      did(answer.parts) &&
        "The new answer starts with everything as it is now. If the AI changed files and you don't want that, press Cancel, and then Undo below this answer.",
    ].filter(Boolean)
    if (body.length && !(await ask({ title: 'Try again?', body: body.join('\n\n'), action: 'Try again' }))) return
    await turns.again(asked.id, { picked })
  }
  return (
    <div className="turn-tools">
      <Versions id={answer.id} turns={turns} writer={turns.writer(answer.id)} />
      <div className="turn-actions">
        {markdown && (
          <>
            <Copy label="Copy this answer" icon="copy" copy={() => copyAsRead(markdown)}>
              Copy
            </Copy>
            <Copy
              label="Copy this answer as Markdown, with its signs for headings, lists and code"
              icon="markdown"
              copy={() => navigator.clipboard.writeText(markdown)}
            >
              Markdown
            </Copy>
          </>
        )}
        {asked && (
          <Button
            look="ghost"
            icon="reset"
            title={['Get another answer. This one is kept', turns.notice(asked, false)].filter(Boolean).join('. ')}
            disabled={turns.busy}
            onClick={() => again()}
          >
            Try again
          </Button>
        )}
        {others.length > 0 && !turns.busy && (
          <Select
            look="plain"
            label="Try again with another model"
            value=""
            shown="Other model"
            options={others}
            onChange={again}
          />
        )}
      </div>
    </div>
  )
}
