// The prompt box and its options.
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { about, api, MODES, type CloudModel, type Harness, type Model, type State } from './api.ts'
import {
  agentInUse,
  callIt,
  fitNote,
  LONGEST_BEST,
  modelInUse,
  noticeOf,
  pickedModel,
  sizeOf,
  slot,
  type AnyModel,
  type Choice,
} from './choice.ts'
import { arrowKeys, IconButton, OneOf, Pill } from './components/controls.tsx'
import { Icon } from './components/Icon.tsx'
import { Select } from './components/Select.tsx'
import { useLook } from './looks/index.ts'

export type Draft = { text: string; images: string[] }
export const EMPTY: Draft = { text: '', images: [] }

const SHAPES = [
  ['square', 'Square'],
  ['wide', 'Wide'],
  ['tall', 'Tall'],
] as const
/** Only for pictures. It takes about twice as long as the others. */
const FULL = ['full', '1920 x 1080'] as const
const LENGTHS = [1, 2, 3, 4, 5, 10, 15, 20, 30].map(n => ({
  value: String(n),
  label: n === 1 ? '1 second' : `${n} seconds`,
  note: n > 5 ? `${n / 5} clips joined. Takes ${n / 5} times as long as 5 seconds` : undefined,
}))
export const MAX_IMAGES = 4

const readImage = (f: File) =>
  new Promise<string>((ok, no) => {
    const r = new FileReader()
    r.onload = () => ok(String(r.result))
    r.onerror = () => no(r.error)
    r.readAsDataURL(f)
  })

/** Reads pictures, up to `room` of them, and text files, and says what could not be added. */
export async function readFiles(files: Iterable<File>, room: number): Promise<Draft & { note: string }> {
  const images: string[] = []
  let text = ''
  let note = ''
  for (const f of files) {
    if (/^image\/(png|jpeg|webp)$/.test(f.type)) {
      if (images.length < room && f.size < 12e6) images.push(await readImage(f))
      else note = `Up to ${MAX_IMAGES} pictures of 12 MB each.`
    } else if (f.size < 200_000 && !/^(image|video|audio)\//.test(f.type)) {
      const content = await f.text()
      if (content.includes('\0')) note = `${f.name} is not a text file.`
      else text += `${text ? '\n\n' : ''}File ${f.name}:\n\`\`\`\n${content}\n\`\`\`\n`
    } else note = 'Attach PNG, JPEG or WebP pictures, or text files under 200 KB.'
  }
  return { text, images, note }
}

type Props = {
  /** On the start page, where each kind of work can show more than its name. */
  start: boolean
  state: State
  choice: Choice
  setChoice: (c: Partial<Choice>) => void
  draft: Draft
  setDraft: Dispatch<SetStateAction<Draft>>
  busy: boolean
  /** The size of the graphics card in MB, 0 without one. */
  totalMb: number
  onSend: () => void
  /** The first words of a message are being typed. */
  onStart: () => void
  onStop: () => void
  onView: (view: 'models' | 'settings' | 'access') => void
}
export function Composer({
  start,
  state,
  choice,
  setChoice,
  draft,
  setDraft,
  busy,
  totalMb,
  onSend,
  onStart,
  onStop,
  onView,
}: Props) {
  const text = useRef<HTMLTextAreaElement>(null)
  const files = useRef<HTMLInputElement>(null)
  const [note, setNote] = useState('')
  const look = useLook()

  const { mode } = choice
  const media = mode === 'image' || mode === 'video'
  const works = mode === 'code' || mode === 'agent'
  const harness = agentInUse(state, choice)
  const builtIn = harness.id === 'alcove'
  // Other agents that run here only use the models on this computer.
  const models = builtIn ? state : { ...state, cloud: [] }
  const model = modelInUse(models, choice, draft.images.length > 0)
  const ready = !busy && (draft.text.trim() !== '' || draft.images.length > 0)

  // The box grows with its text, up to the limit set in the styles.
  useEffect(() => {
    const t = text.current!
    t.style.height = 'auto'
    t.style.height = `${t.scrollHeight}px`
  }, [draft.text, mode]) // each kind of work has a hint of another length
  useEffect(() => {
    // Someone moving through the kinds of work with the arrow keys stays there.
    if (!document.querySelector('.modes :focus-visible')) text.current?.focus()
  }, [mode])
  useEffect(() => {
    const nothingFocused = !document.activeElement || document.activeElement === document.body
    if (!busy && nothingFocused) text.current?.focus()
  }, [busy])

  const attach = async (list: Iterable<File>) => {
    const added = await readFiles(list, MAX_IMAGES - draft.images.length)
    setNote(added.note)
    // Added to what is there now, which may have changed while the files were read.
    setDraft(now => ({
      text: [now.text, added.text].filter(Boolean).join('\n\n'),
      images: [...now.images, ...added.images].slice(0, MAX_IMAGES),
    }))
  }
  const submit = () => {
    if (!ready) return
    setNote('')
    onSend()
  }
  const usePc = () => (state.settings.desktopControl ? setChoice({ desktop: !choice.desktop }) : onView('settings'))

  // How long this would take here, known once something like it was made.
  const [takes, setTakes] = useState<{ seconds: number; rough: boolean } | null>()
  const size = media ? JSON.stringify(sizeOf(choice)) : ''
  const fromPicture = draft.images.length > 0
  useEffect(() => {
    if (!size || busy) return
    let current = true
    api<typeof takes>('estimate', { mode, size: JSON.parse(size), image: fromPicture }).then(
      r => current && setTakes(r && 'seconds' in r ? r : null),
      () => current && setTakes(undefined),
    )
    return () => {
      current = false
    }
  }, [mode, size, fromPicture, busy])
  const time = () => {
    if (!media || busy || takes === undefined) return ''
    if (!takes) return 'The first one also measures how fast this computer is, so its time will be a rough guess.'
    if (takes.rough) return `${about(takes.seconds)}, as a rough guess. The more you make here, the better it gets.`
    return takes.seconds > 20 ? `${about(takes.seconds)} on this computer.` : ''
  }

  const warning =
    !media && builtIn && model && !model.vision && draft.images.length > 0
      ? `${callIt(model)} can't see pictures. Pick a model that can.`
      : ''
  const full = works && builtIn && state.settings.fullAccess

  return (
    <form
      className={`composer ${start ? 'start' : ''} ${busy ? 'busy' : ''}`}
      data-mode={mode}
      onSubmit={e => {
        e.preventDefault()
        submit()
      }}
      onDragOver={e => e.preventDefault()}
      onDrop={e => {
        e.preventDefault()
        void attach(e.dataTransfer.files)
      }}
    >
      <div className="modes" role="radiogroup" aria-label="What to do" onKeyDown={arrowKeys}>
        {MODES.map(m => (
          <button
            type="button"
            role="radio"
            key={m.id}
            data-mode={m.id}
            aria-checked={m.id === mode}
            tabIndex={m.id === mode ? 0 : -1}
            onClick={() => setChoice({ mode: m.id })}
          >
            {start && <look.Work mode={m.id} on={m.id === mode} />}
            <span>{m.name}</span>
          </button>
        ))}
      </div>

      <div className="prompt">
        {draft.images.length > 0 && (
          <div className="attached">
            {draft.images.map((src, i) => (
              <span key={i}>
                <img src={src.startsWith('data:') ? src : `/media/${src}`} alt={`Attached picture ${i + 1}`} />
                <button
                  type="button"
                  aria-label={`Remove picture ${i + 1}`}
                  onClick={() => setDraft({ ...draft, images: draft.images.filter((_, k) => k !== i) })}
                >
                  <Icon name="close" size={12} />
                </button>
              </span>
            ))}
          </div>
        )}
        <textarea
          ref={text}
          rows={1}
          aria-label="Message"
          placeholder={MODES.find(m => m.id === mode)?.hint}
          value={draft.text}
          onChange={e => {
            if (!draft.text && e.target.value && !busy) onStart()
            setDraft({ ...draft, text: e.target.value })
          }}
          onPaste={e => {
            if (!e.clipboardData.files.length) return
            e.preventDefault()
            void attach(e.clipboardData.files)
          }}
          onKeyDown={e => {
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
            e.preventDefault()
            submit()
          }}
        />
        <div className={`prompt-bar ${media ? 'short' : ''}`}>
          <div className="prompt-tools">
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
            {!media && builtIn && (
              <Pill
                on={choice.web}
                icon="globe"
                title="Let it search and read the web"
                onClick={() => setChoice({ web: !choice.web })}
              >
                Web
              </Pill>
            )}
            {full && (
              <button
                type="button"
                className="pill risky"
                title="The AI can reach all your files and programs. Press to see the switch in Settings."
                onClick={() => onView('access')}
              >
                <Icon name="alert" size={16} />
                Full access
              </button>
            )}
            {mode === 'agent' && builtIn && (
              <Pill
                on={choice.desktop && state.settings.desktopControl}
                icon="screen"
                title={
                  state.settings.desktopControl
                    ? 'Let it see and use your screen'
                    : 'Turn on PC navigation in Settings first'
                }
                onClick={usePc}
              >
                Use my PC
              </Pill>
            )}
            {media && (
              <OneOf
                label="Shape"
                value={mode === 'video' && choice.shape === 'full' ? 'wide' : choice.shape}
                options={mode === 'image' ? [...SHAPES, FULL] : SHAPES}
                onChange={shape => setChoice({ shape })}
              />
            )}
            {media && (
              <Pill
                on={choice.photo}
                icon="eye"
                title="Make it look like a real photo. Drawings, cartoons and other styles you name are left alone."
                onClick={() => setChoice({ photo: !choice.photo })}
              >
                Photo look
              </Pill>
            )}
            {mode === 'video' && (
              <Pill
                on={choice.best}
                icon="up"
                title="1920 x 1080 with the steadiest movement, up to 5 seconds. Takes much longer."
                onClick={() => setChoice({ best: !choice.best })}
              >
                Best quality
              </Pill>
            )}
            {mode === 'video' && (
              <Select
                look="pill"
                icon="clock"
                label="Length"
                value={String(choice.best ? Math.min(LONGEST_BEST, choice.seconds) : choice.seconds)}
                options={choice.best ? LENGTHS.filter(l => Number(l.value) <= LONGEST_BEST) : LENGTHS}
                onChange={s => setChoice({ seconds: Number(s) })}
              />
            )}
          </div>
          <div className="prompt-end">
            {works && <HarnessSelect list={state.harnesses} now={harness} onChange={h => setChoice({ harness: h })} />}
            {!media && !harness.cloud && (
              <ModelSelect
                list={state.models}
                cloud={models.cloud}
                now={model}
                picked={pickedModel(models, choice)?.id ?? ''}
                chat={mode === 'chat'}
                totalMb={totalMb}
                onChange={id => setChoice({ picks: { ...choice.picks, [slot(mode)]: id } })}
                onMore={() => onView('models')}
              />
            )}
            {busy ? (
              <button type="button" className="send" aria-label="Stop" title="Stop" onClick={onStop}>
                <Icon name="stop" />
              </button>
            ) : (
              <button type="submit" className="send" aria-label="Send" title="Send" disabled={!ready}>
                <Icon name="send" />
              </button>
            )}
          </div>
        </div>
        <look.Edge />
      </div>
      {[note, warning, noticeOf(state, mode, harness, model), time()].filter(Boolean).map(t => (
        <p key={t} className="note" role="status">
          {t}
        </p>
      ))}
    </form>
  )
}

function HarnessSelect({ list, now, onChange }: { list: Harness[]; now: Harness; onChange: (id: string) => void }) {
  const options = list.map(h => ({
    value: h.id,
    label: h.name,
    note: h.missing ?? h.about,
    tag: h.cloud ? 'cloud' : undefined,
    disabled: !h.ready,
  }))
  return <Select look="plain" label="Which agent does the work" value={now.id} options={options} onChange={onChange} />
}

type ModelSelectProps = {
  list: Model[]
  cloud: CloudModel[]
  now?: AnyModel
  picked: string
  chat: boolean
  totalMb: number
  onChange: (id: string) => void
  onMore: () => void
}
function ModelSelect({ list, cloud, now, picked, chat, totalMb, onChange, onMore }: ModelSelectProps) {
  const about = (m: Model) =>
    [`${m.sizeGb.toFixed(1)} GB`, m.vision && 'sees pictures', fitNote(m.sizeGb * 1e9, totalMb)]
      .filter(Boolean)
      .join(', ')
  const from = (m: CloudModel) =>
    [
      `${m.provider}${m.where === 'cloud' ? '' : m.where === 'home' ? ', on your home network' : ', on this computer'}`,
      m.vision && 'sees pictures',
    ]
      .filter(Boolean)
      .join(', ')
  const automatic = {
    value: '',
    label: 'Automatic',
    note: chat ? 'The lightest model, for quick answers' : 'The strongest model this computer can run',
  }
  return (
    <Select
      look="plain"
      label="Language model"
      value={picked}
      shown={now ? callIt(now) : cloud.length ? 'Pick a model' : 'No model yet'}
      options={[
        ...(list.length ? [automatic] : []),
        ...list.map(m => ({ value: m.id, label: m.name, note: about(m) })),
        ...cloud.map(m => ({
          value: m.id,
          label: m.name,
          note: from(m),
          tag: m.where === 'cloud' ? 'cloud' : undefined,
        })),
      ]}
      onChange={onChange}
      action={{ label: 'Get more models', run: onMore }}
    />
  )
}
