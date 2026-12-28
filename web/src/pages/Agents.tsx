// Agent programs that can take over a chat, and a form to add one.
import { useCallback, useEffect, useState } from 'react'
import { api, type Harness } from '../api.ts'
import { Button, CopyButton, Field, IconButton, Input } from '../components/controls.tsx'
import { ask } from '../components/Dialog.tsx'
import { ErrorText, Item, Section, useAction } from './page.tsx'

type Listed = { list: Harness[]; others: string[] }
const BLANK = { name: '', command: '' }

/** Only the agents of this app are known to work. Of the others, no one can tell whether they are signed in. */
const stateOf = (h: Harness) => (!h.ready ? 'Not ready' : h.command ? 'Added' : h.signIn ? 'Installed' : 'Ready')

/** `reload` tells the rest of the app, so the prompt box offers the same agents. */
export function Agents({ reload }: { reload: () => void }) {
  const { error, run } = useAction()
  const [agents, setAgents] = useState<Listed | null>(null)
  const [form, setForm] = useState<typeof BLANK | null>(null)
  const load = useCallback(() => api<Listed>('agents').then(setAgents), [])
  useEffect(() => void run(load()), [load, run])

  const change = (work: Promise<unknown>) =>
    run(
      work.then(() => {
        reload()
        return load()
      }),
    )
  const add = async () => {
    if (await change(api('agents', form!))) setForm(null)
  }
  const remove = async (h: Harness) => {
    const body = `"${h.name}" can no longer be picked in this app. The program itself stays installed.`
    if (await ask({ title: 'Remove this agent?', body, action: 'Remove', danger: true }))
      await change(api(`agents/${h.id}`, {}, 'DELETE'))
  }

  return (
    <Section title="Agents to choose from">
      <p className="note">
        These programs can do the work in place of Built-in agent, which is part of this app. To use one, start a new
        chat, press Code or Agent, and pick it in the menu at the bottom right of the prompt box.
      </p>
      <ul className="list">
        {agents?.list.map(h => (
          <Item
            key={h.id}
            name={h.name}
            note={
              <>
                {h.missing ?? h.about}
                {h.command && (
                  <>
                    <br />
                    {h.command}
                  </>
                )}
              </>
            }
            end={
              <>
                <span className={h.ready ? 'tag' : 'tag off'}>{stateOf(h)}</span>
                {h.command && <IconButton icon="trash" label={`Remove ${h.name}`} onClick={() => remove(h)} />}
              </>
            }
            more={
              (h.caution || h.signIn) && (
                <>
                  {h.caution && <p className="note">{h.caution}</p>}
                  {h.signIn && (
                    <div className="bar">
                      <span className="note">
                        Not signed in yet? Open the Terminal app, paste this command and press Enter:{' '}
                        <code>{h.signIn}</code>
                      </span>
                      <CopyButton text={h.signIn} />
                    </div>
                  )}
                </>
              )
            }
          />
        ))}
      </ul>
      {!!agents?.others.length && (
        <p className="note">These appear here too once you install them: {agents.others.join(', ')}.</p>
      )}
      {form ? (
        <form
          className="form"
          onSubmit={e => {
            e.preventDefault()
            void add()
          }}
        >
          <Field label="Name">
            {id => (
              <Input
                id={id}
                required
                maxLength={40}
                placeholder="Cursor"
                value={form.name}
                onChange={name => setForm({ ...form, name })}
              />
            )}
          </Field>
          <Field
            label="Command"
            note="The command that starts the agent for use in other apps. Look for ACP, the Agent Client Protocol, on its help page. The agent can open, change and delete all your files, and it can cost money. Only add programs you trust. Sign in inside the program itself, and don't put keys or passwords here."
          >
            {id => (
              <Input
                id={id}
                required
                placeholder="agent acp"
                value={form.command}
                onChange={command => setForm({ ...form, command })}
              />
            )}
          </Field>
          <div className="bar end">
            <Button onClick={() => setForm(null)}>Cancel</Button>
            <Button type="submit" look="solid">
              Add
            </Button>
          </div>
        </form>
      ) : (
        <Button icon="plus" onClick={() => setForm(BLANK)}>
          Add another agent
        </Button>
      )}
      <ErrorText text={error} />
    </Section>
  )
}
