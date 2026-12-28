// Tools from other programs and services, and other agent programs.
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { api, type Connection, type State } from '../api.ts'
import { Button, CopyButton, IconButton, Switch } from '../components/controls.tsx'
import { ask } from '../components/Dialog.tsx'
import { usePolling } from '../hooks.ts'
import { Agents } from './Agents.tsx'
import { BLANK, ConnectionForm, draftOf, EXAMPLES, type Draft } from './ConnectionForm.tsx'
import { ErrorText, Page, Section, useAction } from './page.tsx'
import { ToolChoice } from './ToolChoice.tsx'

type Connections = { list: Connection[]; signInAddress: string; serve: { url: string; key: string } | null }

export function ConnectionsPage({ state, reload }: { state: State; reload: () => void }) {
  const { error, run } = useAction()
  const [data, setData] = useState<Connections | null>(null)
  const [form, setForm] = useState<Draft | null>(null)
  const [choosing, setChoosing] = useState<Connection | null>(null)
  /** The page of a service that was opened for signing in, by connection. */
  const [opened, setOpened] = useState<Record<string, string>>({})
  /** The connection that was just saved. Its form was tall, so its row can be out of sight. */
  const [fresh, setFresh] = useState('')
  const load = useCallback(async () => {
    const now = await api<Connections>('connections')
    setData(now)
    // A link for signing in works once, so it goes as soon as the service lets the user in.
    const waits = (id: string) => now.list.some(c => c.id === id && c.signIn)
    setOpened(o => Object.fromEntries(Object.entries(o).filter(([id]) => waits(id))))
  }, [])
  useEffect(() => void run(load()), [load, run])
  usePolling(load, 2500)
  useEffect(() => {
    const row = fresh && document.querySelector(`[data-id="${fresh}"]`)
    if (!row) return
    row.scrollIntoView({ block: 'nearest' })
    setFresh('')
  }, [data, fresh])

  const signIn = async (c: Connection) => {
    const start = async () => {
      const { url } = await api<{ url: string }>(`connections/${c.id}/signin`, {})
      setOpened(o => ({ ...o, [c.id]: url }))
      window.open(url, '_blank', 'noopener,noreferrer')
    }
    await run(start())
  }
  const signOut = (c: Connection) => {
    setOpened(({ [c.id]: _, ...others }) => others)
    return run(api(`connections/${c.id}/signout`, {}).then(load))
  }
  const remove = async (c: Connection) => {
    const kept =
      c.kind !== 'program'
        ? 'It also forgets the key or sign-in you gave it. Your account at the service stays, and a key works until you delete it there.'
        : `The program itself stays installed${c.sandbox ? ', but the files it saved in the sandbox are deleted' : ''}.`
    const body = `This app can no longer use "${c.name}". ${kept}`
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
  const editor = form && (
    <ConnectionForm
      key={form.id ?? 'new'}
      draft={form}
      signInAddress={data?.signInAddress ?? ''}
      onChange={setForm}
      onDone={id => {
        setForm(null)
        setFresh(id)
        void run(load())
      }}
      onCancel={() => setForm(null)}
    />
  )
  const command =
    data?.serve &&
    `claude mcp add --transport http alcove ${data.serve.url} --header "Authorization: Bearer ${data.serve.key}"`

  return (
    <Page
      title="Connections"
      lead="Let your agent use other services and programs. An agent is an AI that does a task for you, step by step."
    >
      <ErrorText text={error} />
      <Section title="What your agent can use">
        <p className="note">
          To use a connection, start a new chat, press Agent, keep Built-in agent, and ask in your own words.
          Connections do not work in Chat or with the other agents. The app asks you each time before it uses one,
          unless you allow more in the chat or in Settings.
        </p>
        {!!data?.list.length && (
          <ul className="list">
            {data.list.map(c => (
              <li className="item" key={c.id} data-id={c.id}>
                <div className="item-main">
                  <Switch
                    on={c.enabled}
                    onChange={enabled => run(api('connections', { id: c.id, enabled }).then(load))}
                    label={c.name}
                    note={<ConnectionNote connection={c} />}
                  />
                  <Button aria-label={`Edit ${c.name}`} onClick={() => form?.id !== c.id && setForm(draftOf(c))}>
                    Edit
                  </Button>
                  <IconButton icon="trash" label={`Remove ${c.name}`} onClick={() => remove(c)} />
                </div>
                {form?.id === c.id && <div className="item-more">{editor}</div>}
                {form?.id !== c.id && (c.signIn?.accepts || c.signedIn || c.total > 0) && (
                  <div className="item-more">
                    {c.signIn?.accepts && c.signIn.receiver && (
                      <p>
                        You sign in at <b>{c.signIn.at}</b>, but <b>{c.signIn.receiver}</b> receives the access. Only go
                        on if both belong to the same service.
                      </p>
                    )}
                    <div className="bar">
                      {c.signIn?.accepts && (
                        <Button look="solid" onClick={() => signIn(c)}>
                          Sign in
                        </Button>
                      )}
                      {c.total > 0 && <Button onClick={() => setChoosing(c)}>Choose tools</Button>}
                      {c.signedIn && <Button onClick={() => signOut(c)}>Sign out</Button>}
                    </div>
                    {c.signIn?.accepts && opened[c.id] && (
                      <p className="note">
                        Sign in on the page that opened in your browser, then come back here. If no page opened,{' '}
                        <a className="link" href={opened[c.id]} target="_blank" rel="noreferrer">
                          open it from here
                        </a>
                        . If something went wrong, press Sign in again.
                      </p>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {form && !form.id ? (
          editor
        ) : (
          <>
            {data && !data.list.length && <p className="empty">No connections yet.</p>}
            <Button look="solid" icon="plus" onClick={() => setForm(BLANK)}>
              Add connection
            </Button>
            <p className="note">
              Or start with an example. Meshy makes 3D models, and you sign in to it in your browser. ElevenLabs makes
              voices and sounds, and wants a key from its website. Both can charge you, and what you ask them for is
              sent to them. Claude Code lends its tools for files and commands.
            </p>
            <div className="bar">
              {EXAMPLES.map(e => (
                <Button key={e.name} onClick={() => setForm(e)}>
                  Add {e.name}
                  {e.kind === 'program' && "'s tools"}
                </Button>
              ))}
            </div>
          </>
        )}
      </Section>
      <Section title="Let other programs use this app">
        <Switch
          on={state.settings.mcpServe}
          onChange={share}
          label="Let other programs connect"
          note="For example Claude Code. Only programs on this computer that have the key can connect. They can ask the model on this computer, make pictures and videos, and search the web."
        />
        {command && (
          <>
            <p>
              To use it in Claude Code, open the Terminal app, paste this command and press Enter. The command contains
              the key, so don't share it.
            </p>
            <pre className="command">{command}</pre>
            <CopyButton text={command} />
          </>
        )}
      </Section>
      <Agents reload={reload} />
      {choosing && (
        <ToolChoice
          connection={choosing}
          contextSize={state.settings.contextSize}
          onClose={() => setChoosing(null)}
          onSaved={() => {
            setChoosing(null)
            void run(load())
          }}
        />
      )}
    </Page>
  )
}

/** Where a connection leads, and how it is doing. */
function ConnectionNote({ connection: c }: { connection: Connection }) {
  const left = c.total - c.tools.length
  const names = c.tools.length <= 8 && c.tools.length ? `: ${c.tools.map(t => t.name).join(', ')}` : ''
  // Nobody has asked an API anything yet, so its key can still be wrong.
  const key = c.secrets.length ? 'The key is tried the first time a tool is used.' : 'It has no key.'
  const [done, end] = c.kind === 'api' ? ['Added', ` ${key}`] : ['Connected', '']
  const states: Record<string, ReactNode> = {
    connected: left
      ? `${done}. Your agent gets only ${c.tools.length} of its ${c.total.toLocaleString()} tools. Press Choose tools to pick the ones you need.${end}`
      : `${done}, ${c.tools.length} ${c.tools.length === 1 ? 'tool' : 'tools'}${names}.${end}`,
    signin: c.signIn?.accepts ? (
      `Waiting for you to sign in${c.signIn.receiver ? '' : ` at ${c.signIn.at}`}`
    ) : (
      <span className="error">
        This service only lets in apps it has approved, and Alcove is not one of them. If the service gave you a key or
        a client ID, press Edit and enter it.
      </span>
    ),
    failed: (
      <>
        <span className="error">Could not connect: {c.error}</span>
        <br />
        To try again, switch it off and on.
      </>
    ),
    connecting: c.kind === 'program' ? 'Connecting. The first time can take up to 5 minutes.' : 'Connecting',
  }
  const where =
    c.kind === 'program'
      ? `${c.command} (${c.sandbox ? 'in the sandbox' : 'can open, change and delete all your files'})`
      : c.kind === 'api'
        ? c.server
        : c.url.replace(/\?.*/s, '') // some services want their key in there
  return (
    <>
      {states[c.state] ?? 'Off'}
      <br />
      {where}
    </>
  )
}
