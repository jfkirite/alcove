// Language models of other services, used with the user's own key.
import { useCallback, useEffect, useState } from 'react'
import { api, type Offered, type Services } from '../api.ts'
import { Button, Field, IconButton, Input, Pill, Switch } from '../components/controls.tsx'
import { ask } from '../components/Dialog.tsx'
import { Select } from '../components/Select.tsx'
import { ErrorText, Item, Section, useAction } from './page.tsx'

type Service = Services['list'][number]
type Picked = Service['models'][number]
type Editing = { id?: string; name: string; url: string; key: string; hasKey: boolean; picks: Picked[] }
/** What a service answered, and the address and key it was asked with. */
type Found = { models: Offered[] | null; to: string }
const BLANK: Editing = { name: '', url: '', key: '', hasKey: false, picks: [] }
/** What the app assumes when a service does not say how much a model reads. */
const CONTEXT = 128_000
const host = (url: string) => URL.parse(url)?.host ?? ''
/** Plain http leaves this computer unprotected, and the user should know before the key is sent. */
const unprotected = (url: string) => /^http:/i.test(url) && !/^http:\/\/(localhost|127\.|\[::1\])/i.test(url)
const placeOf = (s: Service) =>
  s.where === 'here'
    ? 'On this computer'
    : s.where === 'home'
      ? `On your home network${unprotected(s.url) ? ', not encrypted' : ''}`
      : host(s.url)

export function OtherServices({ onChange }: { onChange: () => void }) {
  const { error, run } = useAction()
  const [data, setData] = useState<Services | null>(null)
  const [editing, setEditing] = useState<Editing | null>(null)
  const load = useCallback(() => api<Services>('providers').then(setData), [])
  useEffect(() => void run(load()), [load, run])

  const changed = () => {
    onChange()
    return load()
  }
  const remove = async (s: Service) => {
    const body = `This app forgets "${s.name}" and its key. Your chats stay. The key itself works until you delete it on their website.`
    if (await ask({ title: 'Remove this service?', body, action: 'Remove', danger: true }))
      await run(api(`providers/${s.id}`, {}, 'DELETE').then(changed))
  }
  return (
    <Section title="Models from other services">
      <p className="note">
        Use a model that runs somewhere else, such as those behind ChatGPT and Claude, with your own key. A chat with it
        leaves this computer. The service gets your messages, the files, pictures and tool results that the chat uses,
        and your name and instructions from Settings. It charges you for this, and its own rules apply. Nothing is sent
        until you pick one of its models in the prompt box.
      </p>
      <ErrorText text={error} />
      {!!data?.list.length && (
        <ul className="list">
          {data.list.map(s => (
            <Item
              key={s.id}
              name={s.name}
              note={`${placeOf(s)}. ${s.models.map(m => m.name).join(', ')}`}
              end={
                <>
                  <Button onClick={() => setEditing({ ...s, key: '', picks: s.models })}>Change</Button>
                  <IconButton icon="trash" label={`Remove ${s.name}`} onClick={() => remove(s)} />
                </>
              }
            />
          ))}
        </ul>
      )}
      {editing ? (
        <ServiceForm
          key={editing.id ?? 'new'}
          start={editing}
          presets={data?.presets ?? []}
          onCancel={() => setEditing(null)}
          onSaved={() => {
            setEditing(null)
            void run(changed())
          }}
        />
      ) : (
        <Button icon="plus" onClick={() => setEditing(BLANK)}>
          Add a service
        </Button>
      )}
    </Section>
  )
}

type FormProps = { start: Editing; presets: Services['presets']; onCancel: () => void; onSaved: () => void }
function ServiceForm({ start, presets, onCancel, onSaved }: FormProps) {
  const { error, run } = useAction()
  const [form, setForm] = useState(start)
  const [answer, setAnswer] = useState<Found | null>(null)
  const [busy, setBusy] = useState(false)
  const set = (change: Partial<Editing>) => setForm(old => ({ ...old, ...change }))
  const [chosen, setChosen] = useState(!!start.id)
  const { id, name, url, key, picks } = form
  const to = `${url} ${key}`
  const found = answer?.to === to ? answer : null
  const work = async (job: Promise<unknown>) => {
    setBusy(true)
    const ok = await run(job)
    setBusy(false)
    return ok
  }
  const look = () => work(api<Found>('providers/models', { id, name, url, key }).then(r => setAnswer({ ...r, to })))
  // Changing a service starts with the list of what it has now.
  useEffect(() => {
    if (start.id) void look()
  }, [start.id])
  const submit = async () => {
    if (!found) await look()
    else if (await work(api('providers', { id, name, url, key, models: picks }))) onSaved()
  }

  const other = {
    value: 'other',
    label: 'Another service',
    note: 'Any service that works like OpenAI, or a server of your own',
  }
  const preset = presets.find(p => p.url === url)?.url ?? 'other'
  return (
    <form
      className="form"
      onSubmit={e => {
        e.preventDefault()
        void submit()
      }}
    >
      {!id && (
        <Field label="Service">
          {f => (
            <Select
              id={f}
              label="Service"
              value={chosen ? preset : ''}
              shown={chosen ? undefined : 'Choose a service'}
              options={[...presets.map(p => ({ value: p.url, label: p.name })), other]}
              onChange={u => {
                const known = presets.find(p => p.url === u)
                setChosen(true)
                set({ url: known?.url ?? '', name: known?.name ?? '', picks: [] })
              }}
            />
          )}
        </Field>
      )}
      {chosen && (
        <>
          <Field label="Name">
            {f => <Input id={f} required maxLength={40} value={name} onChange={v => set({ name: v })} />}
          </Field>
          <Field
            label="Address"
            note={
              unprotected(url)
                ? 'This address is not encrypted, so it only works on your home network. Others on that network could read the key and your chats.'
                : preset === 'other' && 'The help page of the service may call it the base URL. It often ends in /v1.'
            }
          >
            {f => (
              <Input
                id={f}
                type="url"
                required
                placeholder="https://api.example.com/v1"
                value={url}
                onChange={v => set({ url: v })}
              />
            )}
          </Field>
          <Field
            label="Key"
            note={`A key is like a password for apps. You make it on the website of the service, often under "API keys". A ChatGPT or Claude subscription does not include one: what you use with a key is charged separately. Your own server may need none. The key is kept on this computer and only sent to ${host(url) || 'the address above'}.`}
          >
            {f => (
              <Input
                id={f}
                type="password"
                autoComplete="off"
                placeholder={form.hasKey ? 'Leave empty to keep the one you entered' : ''}
                value={key}
                onChange={v => set({ key: v })}
              />
            )}
          </Field>
        </>
      )}
      {found && <ModelPicker offered={found.models} picks={picks} onChange={p => set({ picks: p })} />}
      <ErrorText text={error} />
      <div className="bar end">
        <Button onClick={onCancel}>Cancel</Button>
        <Button type="submit" look="solid" disabled={busy || !chosen || (!!found && !picks.length)}>
          {busy ? 'One moment' : found ? 'Save' : 'Show its models'}
        </Button>
      </div>
    </form>
  )
}

type PickerProps = { offered: Offered[] | null; picks: Picked[]; onChange: (p: Picked[]) => void }
function ModelPicker({ offered, picks, onChange }: PickerProps) {
  const [query, setQuery] = useState('')
  const [typed, setTyped] = useState('')
  const list = offered ?? []
  // Models that were typed in, or that the service no longer lists, stay visible.
  const extra: Offered[] = picks.filter(p => !list.some(m => m.id === p.id)).map(({ id, name }) => ({ id, name }))
  const words = query.toLowerCase().split(/\s+/)
  const hits = [...extra, ...list].filter(m => words.every(w => `${m.name} ${m.id}`.toLowerCase().includes(w)))

  const add = (m: Offered) =>
    onChange([...picks, { id: m.id, name: m.name, vision: m.vision ?? false, context: m.context ?? CONTEXT }])
  const change = (id: string, c: Partial<Picked>) => onChange(picks.map(p => (p.id === id ? { ...p, ...c } : p)))
  const addTyped = () => {
    const id = typed.trim()
    if (id && !picks.some(p => p.id === id)) add(list.find(m => m.id === id) ?? { id, name: id })
    setTyped('')
  }
  return (
    <div className="form" role="group" aria-label="Models to use">
      <p className="field-label">Models to use, {picks.length} picked</p>
      {!offered && (
        <p className="note">
          This address gave no list of models. Check the address, because many end in /v1. Or type the exact name of a
          model below.
        </p>
      )}
      {!!offered && (
        <p className="note">
          Tokens are pieces of words. They say how much a model can read at once: 1,000 tokens are about 750 words.
        </p>
      )}
      {list.length > 8 && (
        <Input type="search" aria-label="Search its models" placeholder="Search" value={query} onChange={setQuery} />
      )}
      {hits.length > 0 && (
        <ul className="list offered">
          {hits.map(m => (
            <ModelRow
              key={m.id}
              model={m}
              pick={picks.find(p => p.id === m.id)}
              onTick={on => (on ? add(m) : onChange(picks.filter(p => p.id !== m.id)))}
              onChange={c => change(m.id, c)}
            />
          ))}
        </ul>
      )}
      {!hits.length && list.length > 0 && <p className="empty">Nothing found. Try fewer words.</p>}
      <div className="bar">
        <Input
          className="stretch"
          aria-label="Name of a model"
          placeholder="Not in the list? Type its exact name"
          value={typed}
          onChange={setTyped}
          onKeyDown={e => {
            if (e.key !== 'Enter') return
            e.preventDefault()
            addTyped()
          }}
        />
        <Button onClick={addTyped} disabled={!typed.trim()} style={{ height: 40 }}>
          Add model
        </Button>
      </div>
    </div>
  )
}

type RowProps = {
  model: Offered
  pick?: Picked
  onTick: (on: boolean) => void
  onChange: (c: Partial<Picked>) => void
}
/** One model. What the service does not say about it can be set here. */
function ModelRow({ model: m, pick, onTick, onChange }: RowProps) {
  const facts = [
    m.context && `Reads up to ${m.context.toLocaleString('en')} tokens`,
    m.vision && 'Sees pictures',
    !m.id.endsWith(m.name) && m.id,
  ].filter(Boolean)
  return (
    <li className="item">
      <Switch on={!!pick} onChange={onTick} label={m.name} note={facts.join('. ')} />
      {pick && (m.vision === undefined || m.context === undefined) && (
        <div className="item-more bar" role="group" aria-label={m.name}>
          {m.vision === undefined && (
            <Pill
              on={pick.vision}
              icon="eye"
              title="The service does not say whether this model can see pictures. Turn this on if it can."
              onClick={() => onChange({ vision: !pick.vision })}
            >
              Sees pictures
            </Pill>
          )}
          {m.context === undefined && (
            <label className="reads">
              Reads up to
              <Input
                type="number"
                min={2048}
                max={20_000_000}
                title="The service does not say how much this model can read at once. Its website usually does."
                value={pick.context || ''}
                onChange={v => onChange({ context: Number(v) })}
              />
              tokens
            </label>
          )}
        </div>
      )}
    </li>
  )
}
