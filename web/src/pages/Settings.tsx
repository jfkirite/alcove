// Settings.
import { useEffect, useState } from 'react'
import { api, type Settings, type State, type Status } from '../api.ts'
import { Button, Field, Input, Switch } from '../components/controls.tsx'
import { ask } from '../components/Dialog.tsx'
import { Icon } from '../components/Icon.tsx'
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
    note: 'Runs commands freely until it has read a web page or file, then asks. With connected tools on, it asks from the start. Screen control and Full access always ask.',
  },
  {
    value: 'never',
    name: 'Never ask',
    note: 'A web page could trick the agent into using any tool it has, including your screen and all your files if you turned those on. Changes to the system still wait for you, unless Full access is on and this computer lets your account make them without a password.',
  },
] as const
const PASSWORD = [
  { value: 'ask', name: 'Ask for my password every time', note: 'The safest choice.' },
  {
    value: 'once',
    name: 'Ask for my password once',
    note: "Then it isn't asked for again until you quit Alcove, or until 15 minutes pass without a change. You still press Allow each time. Alcove keeps only the permission, never the password. This stops when the AI uses Full access, your screen, one of your programs or another agent such as Codex, and when a connection runs without the sandbox: a program could then press Allow by itself. From then on, your password is asked for every time until you restart the computer.",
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
  const approve = async (approval: Settings['approval']) => {
    const sure = {
      title: 'Never ask, with Full access on?',
      body: 'The AI will run commands, and change or delete any of your files, without asking you first.\n\nA web page or a file could trick it into doing harm, and you would not see a question.',
      action: 'Never ask',
      danger: true,
    }
    if (approval !== 'never' || !s.fullAccess || (await ask(sure))) void set({ approval })
  }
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
              <input type="radio" name="approval" checked={s.approval === a.value} onChange={() => approve(a.value)} />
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

      <Access settings={s} system={status?.system} set={set} />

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

type AccessProps = {
  settings: Settings
  system?: Status['system']
  set: (change: Partial<Settings>) => Promise<boolean>
}
/** What reaches beyond the folder of a chat: changes to the system, and the user's own files and programs. */
function Access({ settings: s, system, set }: AccessProps) {
  const { error, run } = useAction()
  const [forgot, setForgot] = useState(false)
  useEffect(() => setForgot(false), [system]) // the next look at the server knows it itself
  const open = !!system?.open && !forgot
  const full = async (fullAccess: boolean) => {
    const sure = {
      title: 'Turn on Full access?',
      body: [
        'In Code and Agent, the AI can then read, change and delete all your files and use all your programs, not only the folder you opened. What it deletes can be gone for good.',
        'A web page or a file could trick it into doing harm. It could also send your private files to someone on the internet. Keep copies of your important files in another place, such as a USB drive.',
        s.approval === 'never'
          ? 'You chose "Never ask", so it will do all this without asking you first.'
          : 'It still asks you before each command, and before it changes a file or looks at one outside the folder.',
        'Changes to the system still ask for your password, unless this computer lets your account make them without one.',
      ].join('\n\n'),
      action: 'Turn on Full access',
      danger: true,
    }
    if (!fullAccess || (await ask(sure))) void set({ fullAccess })
  }
  return (
    <Section title="What Alcove may do on this computer">
      <p className="note">
        In Code and Agent, the AI can ask to install a program or change a system setting. You always see the command
        first, and nothing happens until you press Allow. Then your system asks for your password in its own window.
        Alcove never sees the password.
      </p>
      <fieldset className="form">
        <legend className="only-read">When your system asks for your password</legend>
        {PASSWORD.map(p => (
          <label className="choice" key={p.value}>
            <input
              type="radio"
              name="password"
              checked={s.systemAccess === p.value}
              onChange={() => set({ systemAccess: p.value })}
            />
            <span className="switch-text">
              <b>{p.name}</b>
              <span className="note">{p.note}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <div className="bar access-state" role="status">
        <Icon name={open ? 'alert' : 'check'} className={`state-icon ${open ? '' : 'ok'}`} />
        <p className="stretch">
          {system && !system.can
            ? "Alcove can't change this system, because it can't find the system's password window (pkexec)."
            : open
              ? 'Your password still counts now. The next change will not ask for it.'
              : 'Your password is not remembered now. The next change will ask for it.'}
        </p>
        {open && (
          <Button onClick={() => run(api('access/forget', {}).then(() => setForgot(true)))}>Forget it now</Button>
        )}
      </div>
      <ErrorText text={error} />
      <Switch
        id="full-access"
        on={s.fullAccess}
        onChange={full}
        label="Full access"
        note={
          s.fullAccess
            ? 'On. In Code and Agent, the AI can read, change and delete all your files and use all your programs. Turn it off when you no longer need it.'
            : 'Lets the AI in Code and Agent read, change and delete all your files and use all your programs, not only the folder you opened. Leave it off unless you need it.'
        }
      />
    </Section>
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
