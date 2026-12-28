// Settings.
import { useEffect, useState } from 'react'
import { api, type Settings, type State, type Status } from '../api.ts'
import { Button, Field, Input, Switch } from '../components/controls.tsx'
import { Select } from '../components/Select.tsx'
import { ErrorText, Page, Section, useAction } from './page.tsx'

const APPROVALS = [
  {
    value: 'ask',
    name: 'Ask before every risky step',
    note: 'Commands, clicks, typing, and connected tools wait for you.',
  },
  {
    value: 'untilWeb',
    name: 'Ask after reading outside content',
    note: 'Runs commands freely until it has read a web page or file, then asks. With connected tools on, it asks from the start. Screen control always asks.',
  },
  {
    value: 'never',
    name: 'Never ask',
    note: 'A web page could trick the agent into using any tool it has, including your screen if that is on.',
  },
] as const
const THEMES = [
  { value: 'system' as const, label: 'Match the computer' },
  { value: 'light' as const, label: 'Light' },
  { value: 'dark' as const, label: 'Dark' },
]
const THINKING = [
  { value: 'off' as const, label: 'Off, the fastest' },
  { value: 'short' as const, label: 'Short' },
  { value: 'full' as const, label: 'As long as it likes' },
]
const GPU_USE = [
  { value: 'full' as const, label: 'Full speed', note: 'Uses as much of the graphics card as helps.' },
  {
    value: 'share' as const,
    label: 'Leave room for games',
    note: 'Leaves about half of the card free. The rest of the model runs in normal memory, so replies are slower.',
  },
]
const IDLE = [
  { value: '1', label: 'After 1 minute' },
  { value: '5', label: 'After 5 minutes' },
  { value: '15', label: 'After 15 minutes' },
  { value: '60', label: 'After an hour' },
  { value: '0', label: 'Only when I quit' },
]
const STRONGEST = 'Automatic: the strongest this computer can run'

type Save = (change: Partial<Settings>) => Promise<string>
type TextSettingProps = {
  label: string
  value: string
  onSave: (value: string) => Promise<string>
  placeholder?: string
  note?: string
  number?: boolean
  lines?: number
}
/** A text setting that saves when you leave it or press Enter. If it can't be saved, it says why and keeps your text. */
function TextSetting({ label, value, onSave, placeholder, note, number, lines }: TextSettingProps) {
  const [text, setText] = useState(value)
  const [result, setResult] = useState<{ error: string } | null>(null)
  useEffect(() => setText(value), [value])
  useEffect(() => {
    if (!result || result.error) return
    const t = setTimeout(() => setResult(null), 2000)
    return () => clearTimeout(t)
  }, [result])

  const save = async () => {
    if (text.trim() === value) return setResult(null)
    setResult({ error: await onSave(text) })
  }
  const common = { placeholder, value: text, onBlur: save }
  return (
    <Field
      label={label}
      note={
        result ? (
          <span className={result.error ? 'error' : 'tag'} role="status">
            {result.error || 'Saved'}
          </span>
        ) : (
          note
        )
      }
    >
      {id =>
        lines ? (
          <textarea id={id} className="input" rows={lines} {...common} onChange={e => setText(e.target.value)} />
        ) : (
          <Input
            id={id}
            {...common}
            inputMode={number ? 'numeric' : undefined}
            onChange={setText}
            onKeyDown={e => e.key === 'Enter' && void save()}
          />
        )
      }
    </Field>
  )
}

type Props = { state: State; status: Status | null; reload: () => void; onQuit: () => void }
export function SettingsPage({ state, status, reload, onQuit }: Props) {
  const { error, run } = useAction()
  const s = state.settings
  /** Saves a change and answers with an error message, or nothing when it worked. */
  const save: Save = change =>
    api('settings', change).then(
      () => {
        reload()
        return ''
      },
      e => (e as Error).message,
    )
  const set = (change: Partial<Settings>) => run(api('settings', change).then(reload))
  const models = state.models.map(m => ({ value: m.id, label: m.name }))
  const text = (key: keyof Settings, label: string, more: Partial<TextSettingProps> = {}) => (
    <TextSetting label={label} value={String(s[key])} onSave={v => save({ [key]: v })} {...more} />
  )

  return (
    <Page title="Settings" lead="Changes are saved as you make them.">
      <ErrorText text={error} />
      <Section title="How agents ask">
        <fieldset className="form">
          <legend className="only-read">When agents ask you first</legend>
          {APPROVALS.map(a => (
            <label className="choice" key={a.value}>
              <input
                type="radio"
                name="approval"
                checked={s.approval === a.value}
                onChange={() => set({ approval: a.value })}
              />
              <span className="switch-text">
                <b>{a.name}</b>
                <span className="note">{a.note}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <Switch
          on={s.desktopControl}
          onChange={desktopControl => set({ desktopControl })}
          label="PC navigation"
          note="Lets an agent see and use your real screen when you press Use my PC. Your system asks you each time. It can reach anything that is open and signed in."
        />
        <Switch
          on={s.verbose}
          onChange={verbose => set({ verbose })}
          label="Show details"
          note="Open every step with its input, result, reasoning, timing and speed."
        />
      </Section>

      <Section title="Starting and stopping">
        <StartAtLogin />
        <Switch
          on={s.closeToTray}
          onChange={closeToTray => set({ closeToTray })}
          label="Keep running when I close the window"
          note="The icon by the clock stays, so work and downloads carry on. Turn this off to quit when the window closes."
        />
        <Button look="danger" icon="power" onClick={onQuit}>
          Quit {s.appName}
        </Button>
      </Section>

      <Section title="Graphics card">
        <Field label="Graphics memory">
          {id => (
            <Select
              id={id}
              label="Graphics memory"
              value={s.gpuUse}
              options={GPU_USE}
              onChange={gpuUse => set({ gpuUse })}
            />
          )}
        </Field>
        <Field
          label="Free it when not in use"
          note="Unloads the model and returns its memory. Your next message takes a little longer, while it loads again."
        >
          {id => (
            <Select
              id={id}
              label="Free it when not in use"
              value={String(s.idleMinutes)}
              options={IDLE}
              onChange={m => set({ idleMinutes: Number(m) })}
            />
          )}
        </Field>
        <Switch
          label="Get ready while I type"
          note="Loads the model at the first letter, so the answer comes sooner. It does nothing while the graphics card is busy."
          on={s.warmUp}
          onChange={warmUp => set({ warmUp })}
        />
      </Section>

      <Section title="You and the app">
        {text('userName', 'Your name')}
        {text('appName', 'App name')}
        <Field label="Theme">
          {id => <Select id={id} label="Theme" value={s.theme} options={THEMES} onChange={theme => set({ theme })} />}
        </Field>
        {text('instructions', 'Standing instructions', {
          lines: 4,
          placeholder: 'Such as: answer in short paragraphs and use metric units',
        })}
      </Section>

      <Section title="Language models">
        <Field label="Model for chat">
          {id => (
            <Select
              id={id}
              label="Model for chat"
              value={s.chatModel}
              options={[{ value: '', label: 'Automatic: the lightest' }, ...models]}
              onChange={chatModel => set({ chatModel })}
            />
          )}
        </Field>
        <Field label="Model for code and agents">
          {id => (
            <Select
              id={id}
              label="Model for code and agents"
              value={s.codeModel}
              options={[{ value: '', label: STRONGEST }, ...models]}
              onChange={codeModel => set({ codeModel })}
            />
          )}
        </Field>
        <Field label="Thinking in chats" note="Code and agents always think as long as they need.">
          {id => (
            <Select
              id={id}
              label="Thinking in chats"
              value={s.chatThinking}
              options={THINKING}
              onChange={chatThinking => set({ chatThinking })}
            />
          )}
        </Field>
        <TextSetting
          number
          label="Context size, in tokens"
          note="More lets a chat run longer but uses more memory. Hermes Agent needs at least 64000."
          value={String(s.contextSize)}
          onSave={v =>
            /^\d+$/.test(v.trim()) ? save({ contextSize: Number(v) }) : Promise.resolve('Enter a whole number.')
          }
        />
        {text('modelsDir', 'Models folder', {
          placeholder: 'Kept with the app',
          note: 'Use another drive if this one is short of space. Existing models are not moved.',
        })}
        {text('llamaServer', 'Model engine program', { placeholder: 'The one from Setup' })}
        {text('externalUrl', 'Other model server on this computer', {
          placeholder: 'http://127.0.0.1:11434/v1',
          note: 'Leave empty to use the built-in engine.',
        })}
      </Section>

      <Section title="Images, video and search">
        {text('comfyDir', 'ComfyUI folder', { placeholder: 'The one from Setup' })}
        {text('comfyUrl', 'ComfyUI address')}
        {(['image', 'video'] as const).map(kind => (
          <Field key={kind} label={kind === 'image' ? 'Image workflow' : 'Video workflow'}>
            {id => (
              <Select
                id={id}
                label={kind === 'image' ? 'Image workflow' : 'Video workflow'}
                value={s[`${kind}Workflow`]}
                options={[{ value: '', label: STRONGEST }, ...state.workflows[kind].map(w => ({ value: w, label: w }))]}
                onChange={w => set({ [`${kind}Workflow`]: w })}
              />
            )}
          </Field>
        ))}
        {text('searxngUrl', 'SearXNG address', {
          placeholder: 'http://127.0.0.1:8888',
          note: 'Optional. Gives wider web search results.',
        })}
      </Section>

      <Section title="Engine log">
        <pre className="command log">
          {status?.engine.log.join('\n') || 'Nothing yet. The log fills when a model loads.'}
        </pre>
      </Section>
    </Page>
  )
}

function StartAtLogin() {
  const { error, run } = useAction()
  const [login, setLogin] = useState<{ can: boolean; on: boolean } | null>(null)
  useEffect(() => {
    void run(api<typeof login>('app').then(setLogin))
  }, [run])
  const usual =
    'After the computer starts or restarts, the app waits by the clock. No model is loaded until you use one.'
  return (
    <>
      <Switch
        on={!!login?.on}
        disabled={!login?.can}
        onChange={on => run(api<typeof login>('app/autostart', { on }).then(setLogin))}
        label="Start when I log in"
        note={login && !login.can ? 'Open the app from its own window to use this.' : usual}
      />
      <ErrorText text={error} />
    </>
  )
}
