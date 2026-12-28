// Several agents in a row.
import { useState } from 'react'
import { api, type Flow, type State } from '../api.ts'
import { sentTo, type AnyModel } from '../choice.ts'
import { Button, Field, IconButton, Input, Switch } from '../components/controls.tsx'
import { ask } from '../components/Dialog.tsx'
import { Icon } from '../components/Icon.tsx'
import { Select } from '../components/Select.tsx'
import { ErrorText, Page, Section, useAction } from './page.tsx'

type Step = Flow['steps'][number]
type Editing = { id?: string; name: string; steps: Step[] }
const ABILITIES: { value: Step['mode']; label: string }[] = [
  { value: 'chat', label: 'Think and search' },
  { value: 'code', label: 'Write and run code' },
  { value: 'agent', label: 'Use every tool' },
]
const EXAMPLE: Editing = {
  name: '',
  steps: [
    {
      title: 'Research',
      instructions: 'Search the web and collect the facts, with addresses for each.',
      mode: 'agent',
    },
    { title: 'Draft', instructions: 'Write a clear first version from the research.', mode: 'chat' },
    {
      title: 'Check',
      instructions: 'Look for mistakes and unsupported claims. Give the corrected final version.',
      mode: 'chat',
    },
  ],
}

type Props = {
  state: State
  projectId: string
  web: boolean
  model?: AnyModel
  reload: () => void
  onRun: (chatId: string) => void
}
export function FlowsPage({ state, projectId, web, model, reload, onRun }: Props) {
  const { error, run } = useAction()
  const [editing, setEditing] = useState<Editing | null>(null)
  const [allowWeb, setAllowWeb] = useState(web)

  const save = async (flow: Editing) => {
    if (!(await run(api('flows', flow)))) return
    setEditing(null)
    reload()
  }
  const remove = async (f: Flow) => {
    const body = `"${f.name}" will be gone for good. Chats it made stay.`
    if (await ask({ title: 'Delete this flow?', body, action: 'Delete flow', danger: true })) {
      await run(api(`flows/${f.id}`, {}, 'DELETE').then(reload))
    }
  }
  const start = (f: Flow, text: string) =>
    run(
      api<{ chatId: string }>(`flows/${f.id}/run`, { text, projectId, web: allowWeb, model: model?.id }).then(r =>
        onRun(r.chatId),
      ),
    )
  return (
    <Page
      title="Flows"
      lead="Line up several agents. Each step gets your request and the results of the steps before it. They take turns, because they share one graphics card."
    >
      <ErrorText text={error} />
      {editing ? (
        <FlowEditor flow={editing} onChange={setEditing} onSave={save} onCancel={() => setEditing(null)} />
      ) : (
        <>
          <div className="section">
            <Button look="solid" icon="plus" onClick={() => setEditing(EXAMPLE)}>
              New flow
            </Button>
            {state.flows.length > 0 ? (
              <Switch
                on={allowWeb}
                onChange={setAllowWeb}
                label="Let flows use the web"
                note={model ? `They run with ${model.name}. ${sentTo(model, 'Each run')}` : 'There is no model yet.'}
              />
            ) : (
              <p className="empty">No flows yet. A new flow starts with three example steps you can change.</p>
            )}
          </div>
          {state.settings.fullAccess && state.flows.length > 0 && (
            <p className="note">
              Full access is on, so steps that write code or use every tool can reach all your files and programs.
            </p>
          )}
          {state.flows.map(f => (
            <FlowCard
              key={f.id}
              flow={f}
              onRun={text => start(f, text)}
              onEdit={() => setEditing(f)}
              onRemove={() => remove(f)}
            />
          ))}
        </>
      )}
    </Page>
  )
}

type CardProps = { flow: Flow; onRun: (text: string) => Promise<unknown>; onEdit: () => void; onRemove: () => void }
function FlowCard({ flow, onRun, onEdit, onRemove }: CardProps) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    if (busy || !text.trim()) return
    setBusy(true)
    await onRun(text)
    setBusy(false)
  }
  return (
    <Section title={flow.name}>
      <ol className="track">
        {flow.steps.map((s, i) => (
          <li key={i}>
            {i > 0 && <Icon name="right" size={14} />}
            {s.title}
          </li>
        ))}
      </ol>
      <form
        className="bar"
        onSubmit={e => {
          e.preventDefault()
          void submit()
        }}
      >
        <Input
          className="stretch"
          aria-label={`Request for ${flow.name}`}
          placeholder="What should this flow work on?"
          value={text}
          onChange={setText}
        />
        <Button type="submit" look="solid" disabled={busy || !text.trim()} style={{ height: 40 }}>
          Run flow
        </Button>
        <Button onClick={onEdit} style={{ height: 40 }}>
          Edit
        </Button>
        <IconButton icon="trash" label={`Delete ${flow.name}`} onClick={onRemove} />
      </form>
    </Section>
  )
}

type EditorProps = { flow: Editing; onChange: (f: Editing) => void; onSave: (f: Editing) => void; onCancel: () => void }
function FlowEditor({ flow, onChange, onSave, onCancel }: EditorProps) {
  const setStep = (i: number, change: Partial<Step>) =>
    onChange({ ...flow, steps: flow.steps.map((s, k) => (k === i ? { ...s, ...change } : s)) })
  return (
    <form
      className="form"
      onSubmit={e => {
        e.preventDefault()
        onSave(flow)
      }}
    >
      <Field label="Name">
        {id => (
          <Input
            id={id}
            required
            maxLength={80}
            placeholder="Research and write"
            value={flow.name}
            onChange={name => onChange({ ...flow, name })}
          />
        )}
      </Field>
      <ol className="steps">
        {flow.steps.map((s, i) => (
          <li key={i}>
            <div>
              <div className="bar">
                <Input
                  className="stretch"
                  required
                  maxLength={80}
                  aria-label={`Name of step ${i + 1}`}
                  placeholder="Name of this step"
                  value={s.title}
                  onChange={title => setStep(i, { title })}
                />
                <Select
                  label={`What step ${i + 1} may do`}
                  value={s.mode}
                  options={ABILITIES}
                  onChange={mode => setStep(i, { mode })}
                />
                <IconButton
                  icon="trash"
                  label={`Remove step ${i + 1}`}
                  disabled={flow.steps.length === 1}
                  onClick={() => onChange({ ...flow, steps: flow.steps.filter((_, k) => k !== i) })}
                />
              </div>
              <textarea
                className="input"
                rows={3}
                maxLength={4000}
                aria-label={`Instructions for step ${i + 1}`}
                placeholder="What this step should do"
                value={s.instructions}
                onChange={e => setStep(i, { instructions: e.target.value })}
              />
            </div>
          </li>
        ))}
      </ol>
      <div className="bar">
        <Button
          icon="plus"
          disabled={flow.steps.length >= 12}
          onClick={() => onChange({ ...flow, steps: [...flow.steps, { title: '', instructions: '', mode: 'chat' }] })}
        >
          Add step
        </Button>
        <Button style={{ marginLeft: 'auto' }} onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" look="solid">
          Save flow
        </Button>
      </div>
    </form>
  )
}
