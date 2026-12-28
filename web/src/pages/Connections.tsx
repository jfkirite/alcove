// MCP tools and other agent programs.
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { api, type Connection, type State } from '../api.ts'
import { Button, CopyButton, Field, IconButton, Input, Switch } from '../components/controls.tsx'
import { ask } from '../components/Dialog.tsx'
import { Select } from '../components/Select.tsx'
import { usePolling } from '../hooks.ts'
import { ErrorText, Item, Page, Section, useAction } from './page.tsx'

type Connections = { list: Connection[]; serve: { url: string; key: string } | null }
type NewConnection = {
  name: string
  kind: 'program' | 'address'
  command: string
  url: string
  secretName: string
  secretValue: string
  sandbox: boolean
}
const BLANK: NewConnection = {
  name: '',
  kind: 'program',
  command: '',
  url: '',
  secretName: '',
  secretValue: '',
  sandbox: true,
}
const CLAUDE_CODE: NewConnection = { ...BLANK, name: 'Claude Code', command: 'claude mcp serve', sandbox: false }
const KINDS = [
  { value: 'program' as const, label: 'Program on this computer' },
  { value: 'address' as const, label: 'Web address' },
]

export function ConnectionsPage({ state, reload }: { state: State; reload: () => void }) {
  const { error, run } = useAction()
  const [data, setData] = useState<Connections | null>(null)
  const [form, setForm] = useState<NewConnection | null>(null)
  const load = useCallback(() => api<Connections>('connections').then(setData), [])
  useEffect(() => void run(load()), [load, run])
  usePolling(load, 2500)

  const connect = async (c: NewConnection) => {
    const secrets = c.secretName ? { [c.secretName]: c.secretValue } : {}
    if (!(await run(api('connections', { ...c, enabled: true, secrets })))) return
    setForm(null)
    await run(load())
  }
  const remove = async (c: Connection) => {
    const body = `Agents lose the tools of "${c.name}". The program itself stays installed.`
    if (await ask({ title: 'Remove this connection?', body, action: 'Remove', danger: true })) {
      await run(api(`connections/${c.id}`, {}, 'DELETE').then(load))
    }
  }
  const share = (on: boolean) =>
    run(
      api('settings', { mcpServe: on }).then(() => {
        reload()
        return load()
      }),
    )
  const command =
    data?.serve &&
    `claude mcp add --transport http alcove ${data.serve.url} --header "Authorization: Bearer ${data.serve.key}"`

  return (
    <Page
      title="Connections"
      lead="Give your agents tools from other programs through MCP, and let programs like Claude Code use the models on this computer."
    >
      <ErrorText text={error} />
      <Section title="Tools for your agents">
        {!!data?.list.length && (
          <ul className="list">
            {data.list.map(c => (
              <li className="item" key={c.id}>
                <div className="item-main">
                  <Switch
                    on={c.enabled}
                    onChange={enabled => run(api('connections', { id: c.id, enabled }).then(load))}
                    label={c.name}
                    note={<ConnectionNote connection={c} />}
                  />
                  <IconButton icon="trash" label={`Remove ${c.name}`} onClick={() => remove(c)} />
                </div>
              </li>
            ))}
          </ul>
        )}
        {form ? (
          <ConnectionForm form={form} onChange={setForm} onSave={connect} onCancel={() => setForm(null)} />
        ) : (
          <>
            {data && !data.list.length && (
              <p className="empty">
                No connections yet. Every connected tool asks before it runs, unless you change that in Settings.
              </p>
            )}
            <div className="bar">
              <Button look="solid" icon="plus" onClick={() => setForm(BLANK)}>
                Add connection
              </Button>
              <Button onClick={() => setForm(CLAUDE_CODE)}>Add Claude Code's tools</Button>
            </div>
          </>
        )}
      </Section>
      <Section title="This computer's models for other programs">
        <Switch
          on={state.settings.mcpServe}
          onChange={share}
          label="Let other programs connect"
          note="Only programs on this computer that have the key. They can ask the local model, make images and video, and search the web."
        />
        {command && (
          <>
            <p>To add it to Claude Code, run this in a terminal. The key gives access, so don't share it.</p>
            <pre className="command">{command}</pre>
            <CopyButton text={command} />
          </>
        )}
      </Section>
      <Section title="Agents that can take over a chat">
        <ul className="list">
          {state.harnesses.map(h => (
            <Item
              key={h.id}
              name={h.name}
              note={h.missing ?? h.about}
              end={<span className={h.ready ? 'tag' : 'tag off'}>{h.ready ? 'Ready' : 'Not ready'}</span>}
            />
          ))}
        </ul>
      </Section>
    </Page>
  )
}

function ConnectionNote({ connection: c }: { connection: Connection }) {
  const states: Record<string, ReactNode> = {
    connected: `Connected, ${c.tools.length} tools: ${c.tools.map(t => t.name).join(', ')}`,
    failed: <span className="error">Could not connect: {c.error}</span>,
    connecting: 'Connecting',
  }
  const where =
    c.kind === 'address' ? c.url : `${c.command} (${c.sandbox ? 'in the sandbox' : 'with full access to your account'})`
  return (
    <>
      {states[c.state] ?? 'Off'}
      <br />
      {where}
    </>
  )
}

type FormProps = {
  form: NewConnection
  onChange: (f: NewConnection) => void
  onSave: (f: NewConnection) => void
  onCancel: () => void
}
function ConnectionForm({ form, onChange, onSave, onCancel }: FormProps) {
  const set = (change: Partial<NewConnection>) => onChange({ ...form, ...change })
  const program = form.kind === 'program'
  return (
    <form
      className="form"
      onSubmit={e => {
        e.preventDefault()
        onSave(form)
      }}
    >
      <Field label="Name">
        {id => <Input id={id} required placeholder="Files" value={form.name} onChange={name => set({ name })} />}
      </Field>
      <Field label="Type">
        {id => <Select id={id} label="Type" value={form.kind} options={KINDS} onChange={kind => set({ kind })} />}
      </Field>
      {program ? (
        <>
          <Field
            label="Command"
            note={
              form.command === CLAUDE_CODE.command &&
              "This lends your agents Claude Code's file and command tools, outside the sandbox. It does not lend them the Claude model. To have Claude do the work, pick Claude Code in the prompt box."
            }
          >
            {id => (
              <Input
                id={id}
                required
                placeholder="npx -y @modelcontextprotocol/server-memory"
                value={form.command}
                onChange={command => set({ command })}
              />
            )}
          </Field>
          <Switch
            on={form.sandbox}
            onChange={sandbox => set({ sandbox })}
            label="Run in the sandbox"
            note="Off means the program can read and change anything your account can. Only turn it off for programs you trust."
          />
        </>
      ) : (
        <Field label="Address">
          {id => (
            <Input
              id={id}
              required
              type="url"
              placeholder="https://example.com/mcp"
              value={form.url}
              onChange={url => set({ url })}
            />
          )}
        </Field>
      )}
      <Field label={program ? 'Secret variable, if it needs one' : 'Header, if it needs one'}>
        {id => (
          <div className="pair">
            <Input
              id={id}
              placeholder={program ? 'API_KEY' : 'Authorization'}
              value={form.secretName}
              onChange={secretName => set({ secretName })}
            />
            <Input
              type="password"
              autoComplete="off"
              aria-label="Value"
              placeholder="Value"
              value={form.secretValue}
              onChange={secretValue => set({ secretValue })}
            />
          </div>
        )}
      </Field>
      <div className="bar end">
        <Button onClick={onCancel}>Cancel</Button>
        <Button type="submit" look="solid">
          Connect
        </Button>
      </div>
    </form>
  )
}
