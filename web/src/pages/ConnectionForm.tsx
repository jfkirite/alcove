// The form for a new connection, or for changing one.
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import type { lookAtApi } from '../../../server/mcp.ts'
import type { Place } from '../../../server/openapi.ts'
import { api, type Connection } from '../api.ts'
import { Button, CopyButton, Field, IconButton, Input, Switch } from '../components/controls.tsx'
import { Select } from '../components/Select.tsx'
import { ErrorText, useAction } from './page.tsx'

/** `stored` is the key the app has already. It is kept only under the same name and kind. */
type Key = { name: string; value: string; place: Place; stored?: { name: string; place: Place } }
/** What the description says. `kept` is the one the app has already, which was not asked for again. */
type Found = Awaited<ReturnType<typeof lookAtApi>> & { kept: boolean }
export type Draft = {
  id?: string
  name: string
  kind: Connection['kind']
  command: string
  url: string
  /** The description itself, when it was pasted. null shows the address instead. */
  text: string | null
  server: string
  keys: Key[]
  clientId: string
  clientSecret: string
  hasClientSecret?: boolean
  /** The service doesn't let apps register, so the fields for a client ID are shown at once. */
  wantsClient?: boolean
  /** The service is known to let people sign in, so a key is only the other way. */
  signsIn?: boolean
  sandbox: boolean
}
/** An empty row for a key. MCP servers on the web nearly always want the usual kind, which needs no name. */
const noKey = (kind: Connection['kind']): Key => ({
  name: '',
  value: '',
  place: kind === 'program' ? 'header' : 'bearer',
})
export const BLANK: Draft = {
  name: '',
  kind: 'address',
  command: '',
  url: '',
  text: null,
  server: '',
  keys: [noKey('address')],
  clientId: '',
  clientSecret: '',
  sandbox: true,
}
const CLAUDE_CODE = 'claude mcp serve'
/** Ready-made drafts, which only fill in the form. */
export const EXAMPLES: Draft[] = [
  { ...BLANK, name: 'Meshy', url: 'https://mcp.meshy.ai/mcp', signsIn: true },
  {
    ...BLANK,
    name: 'ElevenLabs',
    kind: 'api',
    url: 'https://api.elevenlabs.io/openapi.json',
    keys: [{ name: 'xi-api-key', value: '', place: 'header' }],
  },
  { ...BLANK, name: 'Claude Code', kind: 'program', command: CLAUDE_CODE, keys: [noKey('program')], sandbox: false },
]
export const draftOf = (c: Connection): Draft => ({
  id: c.id,
  name: c.name,
  kind: c.kind,
  command: c.command,
  url: c.url,
  text: c.kind === 'api' && !c.url ? '' : null,
  server: c.server ?? '',
  keys: c.secrets.length
    ? c.secrets.map(name => {
        const place = c.places?.[name] ?? (c.kind === 'address' && name === 'Authorization' ? 'bearer' : 'header')
        return { name, value: '', place, stored: { name, place } }
      })
    : [noKey(c.kind)],
  clientId: c.clientId ?? '',
  clientSecret: '',
  hasClientSecret: c.hasClientSecret,
  wantsClient: c.signIn?.accepts === false,
  sandbox: c.sandbox,
})

const KINDS = [
  {
    value: 'address' as const,
    label: 'Web service with an MCP address',
    note: 'MCP is a common way for AI apps to use other services. The address often ends in /mcp.',
  },
  {
    value: 'api' as const,
    label: 'Web service with an API',
    note: 'For a service without MCP. It needs a file that lists what the service can do.',
  },
  {
    value: 'program' as const,
    label: 'MCP program on this computer',
    note: 'A helper program made for AI apps. Ordinary programs do not work here.',
  },
]
const PLACES = [
  {
    value: 'bearer' as const,
    label: 'Usual key',
    note: 'Most services want this. The app sends it as Authorization, with the word Bearer in front.',
  },
  { value: 'header' as const, label: 'Key with a name', note: 'Services call this a header, such as X-API-Key.' },
  { value: 'query' as const, label: 'Key in the address', note: 'Services call this a query parameter.' },
  {
    value: 'basic' as const,
    label: 'Name and password',
    note: 'Services call this Basic authentication. Write both with a colon between them.',
  },
]
/** These two always travel in the same header, so nobody has to name it. */
const fixed = (p: Place) => p === 'bearer' || p === 'basic'
const nameOf = (k: Key) => (fixed(k.place) ? 'Authorization' : k.name.trim())
const isStored = (k: Key) => k.stored?.name === nameOf(k) && k.stored.place === k.place
/** An MCP server gets the header as it is. A key with a space already has its first word. */
const valueOf = (k: Key, kind: Draft['kind']) =>
  kind === 'address' && k.place === 'bearer' && /^\S+$/.test(k.value.trim()) ? `Bearer ${k.value.trim()}` : k.value
const siteOf = (address: string) => URL.parse(address)?.origin ?? ''

type Props = {
  draft: Draft
  signInAddress: string
  onChange: Dispatch<SetStateAction<Draft | null>>
  onDone: (id: string) => void
  onCancel: () => void
}
export function ConnectionForm({ draft, signInAddress, onChange, onDone, onCancel }: Props) {
  const { error, run } = useAction()
  const [busy, setBusy] = useState(false)
  const [found, setFound] = useState<Found | null>(null)
  const [wanted] = useState(!!draft.clientId || !!draft.wantsClient) // only at first, or it would close while typing
  const [keyless, setKeyless] = useState(false) // the user was told that a key seems to be missing
  const { kind, id: known } = draft
  const set = (change: Partial<Draft>) => onChange(now => now && { ...now, ...change })
  // The address is read first, so that the user sees where requests and keys go before anything is stored.
  const reading = kind === 'api' && !found && !(known && draft.server)

  const latest = useRef<Draft | null>(draft) // null when the form is closed
  useEffect(() => {
    latest.current = draft
    return () => {
      latest.current = null
    }
  }, [draft])
  /** Gives nothing when the answer is too late: another form is open by then, or this one is about something else. */
  const describe = async (kept: boolean) => {
    const from = kept ? { id: known } : { url: draft.url, text: draft.text ?? '' }
    const f = await api<Omit<Found, 'kept'>>('connections/describe', from)
    const now = latest.current
    if (now?.kind !== kind || now.url !== draft.url || now.text !== draft.text) return
    setFound({ ...f, kept })
    return f
  }
  const suggest = (f: Pick<Found, 'keys'>) => f.keys.map(k => ({ ...k, value: '' }))
  // Only the description knows the name of a key that was left out, so it is looked up to fill that in.
  useEffect(() => {
    if (!known || kind !== 'api' || draft.keys.some(k => k.stored)) return
    const again = async () => {
      const f = await describe(true)
      if (f?.keys.length) onChange(now => (now && !now.keys.some(k => k.value) ? { ...now, keys: suggest(f) } : now))
    }
    again().catch(() => {}) // the form works without it
  }, [])

  const read = async () => {
    const f = await describe(!!known && draft.text === '') // nothing new was pasted
    if (!f) return
    const suggested = suggest(f)
    const name = f.title
      .replace(/[^\w -]+/g, ' ')
      .replace(/\b(api|documentation|docs|rest|openapi|swagger|reference|v?\d[\d.]*)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 40)
    set({
      server: f.servers[0] ?? '',
      name: draft.name || name,
      keys: draft.keys.some(k => k.stored || k.value) ? draft.keys : suggested.length ? suggested : draft.keys,
    })
  }
  const connect = async () => {
    if (draft.keys.some(k => k.value && !nameOf(k)))
      throw new Error(
        `Your key is not saved yet. Also fill in the field before it, with the name that the service gives for the key, such as ${kind === 'program' ? 'API_KEY' : 'X-API-Key'}.`,
      )
    if (draft.keys.some(k => k.stored && !k.value && !isStored(k)))
      throw new Error(
        `Paste the key again, because you changed its name${kind === 'program' ? '' : ' or kind'}. To go on without this key, remove it.`,
      )
    const keys = draft.keys.filter(k => nameOf(k) && (k.value || k.stored || (kind !== 'api' && !fixed(k.place))))
    if (new Set(keys.map(nameOf)).size < keys.length)
      throw new Error('Two of the keys have the same name, so only one would be sent. Remove one of them.')
    if (kind === 'api' && found?.keys.length && !keys.length && !keyless) {
      setKeyless(true)
      throw new Error(
        `This service seems to want a key. Paste it under Your key, or press ${known ? 'Save and connect' : 'Connect'} again to go on without one.`,
      )
    }
    const { keys: _k, hasClientSecret: _h, wantsClient: _w, signsIn: _s, clientSecret, text, ...rest } = draft
    const { id } = await api<{ id: string }>('connections', {
      ...rest,
      ...(text && { text }),
      ...(found && !found.kept && { fresh: true }),
      ...(clientSecret && { clientSecret }),
      secrets: Object.fromEntries(keys.map(k => [nameOf(k), valueOf(k, kind)])),
      places: Object.fromEntries(keys.map(k => [nameOf(k), k.place])),
      enabled: true,
    })
    if (latest.current) onDone(id)
  }
  const submit = async () => {
    setBusy(true)
    await run(reading ? read() : connect())
    setBusy(false)
  }

  return (
    <form
      className="form"
      onSubmit={e => {
        e.preventDefault()
        void submit()
      }}
    >
      {!known && (
        <Field label="Type">
          {id => (
            <Select
              id={id}
              label="Type"
              value={kind}
              options={KINDS}
              onChange={kind => {
                setFound(null)
                set({ kind, keys: [noKey(kind)] })
              }}
            />
          )}
        </Field>
      )}
      {!reading && (
        <Field label="Name" note="Any name you like, with letters, numbers and spaces.">
          {id => (
            <Input
              id={id}
              required
              maxLength={40}
              placeholder="Files"
              value={draft.name}
              onChange={name => set({ name })}
            />
          )}
        </Field>
      )}
      {kind === 'program' && <ProgramFields draft={draft} set={set} />}
      {kind === 'address' && (
        <Field
          label="Address"
          note={
            draft.signsIn
              ? 'You need no key here. Press Connect, then press Sign in. Your browser opens the page of the service, and you sign in there.'
              : 'Copy it from the help page of the service. If the service wants you to sign in, a button for that appears after you connect.'
          }
        >
          {id => (
            <Input
              id={id}
              required
              type="url"
              placeholder="https://example.com/mcp"
              value={draft.url}
              onChange={url => set({ url })}
            />
          )}
        </Field>
      )}
      {kind === 'api' && (
        <ApiFields
          draft={draft}
          found={found}
          set={change => {
            // Another description can mean another service, so it is read before anything is sent.
            const other = 'url' in change || 'text' in change
            if (other) setFound(null)
            set(other ? { ...change, server: '' } : change)
          }}
        />
      )}
      {!reading &&
        (kind === 'address' && draft.signsIn ? (
          <details>
            <summary>Use a key instead of signing in</summary>
            <div className="form">
              <Keys draft={draft} found={found} set={set} />
            </div>
          </details>
        ) : (
          <Keys draft={draft} found={found} set={set} />
        ))}
      {kind === 'address' && (
        <details open={wanted}>
          <summary>The service gave me a client ID</summary>
          <div className="form">
            <p className="note">
              Most people can skip this. Some services only let in apps they know, and give you a client ID for this
              app. When the service asks for a redirect address, give it this one:
            </p>
            <div className="bar">
              <code className="stretch">{signInAddress}</code>
              <CopyButton text={signInAddress}>Copy address</CopyButton>
            </div>
            <Field label="Client ID">
              {id => <Input id={id} value={draft.clientId} onChange={clientId => set({ clientId })} />}
            </Field>
            <Field label="Client secret, if there is one">
              {id => (
                <Input
                  id={id}
                  type="password"
                  autoComplete="off"
                  placeholder={draft.hasClientSecret ? 'Stored. Leave empty to keep it' : ''}
                  value={draft.clientSecret}
                  onChange={clientSecret => set({ clientSecret })}
                />
              )}
            </Field>
          </div>
        </details>
      )}
      <ErrorText text={error} />
      <div className="bar end">
        <Button onClick={onCancel}>Cancel</Button>
        <Button type="submit" look="solid" disabled={busy}>
          {reading ? (busy ? 'Reading' : 'Next') : known ? 'Save and connect' : 'Connect'}
        </Button>
      </div>
    </form>
  )
}

type Part = { draft: Draft; set: (change: Partial<Draft>) => void }
function ProgramFields({ draft, set }: Part) {
  return (
    <>
      <Field
        label="Command"
        note={
          draft.command === CLAUDE_CODE
            ? 'This gives your agent the tools that Claude Code has for files and commands. They work outside the sandbox. It does not give you Claude itself. To let Claude do the work, start a new chat, press Code or Agent, and pick Claude Code in the prompt box.'
            : 'Copy the whole command from the help page of the program. The program must be made for MCP. The first start can take a few minutes, because it may download the program.'
        }
      >
        {id => (
          <Input
            id={id}
            required
            placeholder="npx -y @modelcontextprotocol/server-memory"
            value={draft.command}
            onChange={command => set({ command })}
          />
        )}
      </Field>
      <Switch
        on={draft.sandbox}
        onChange={sandbox => set({ sandbox })}
        label="Run in the sandbox"
        note="The sandbox is a closed area that keeps the program away from your files. When this is off, the program can open, change and delete all your files. Only turn it off for programs you trust."
      />
    </>
  )
}

function ApiFields({ draft, found, set }: Part & { found: Found | null }) {
  const pasted = draft.text !== null
  const to = siteOf(draft.server),
    from = siteOf(draft.url)
  return (
    <>
      <Field
        label={pasted ? 'Description of the API' : 'Address of the API description'}
        note={`This is a file that lists what the service can do. Look for "OpenAPI" or "Swagger" on the service's pages for developers. The name of the file often ends in .json or .yaml.`}
      >
        {id =>
          pasted ? (
            <textarea
              id={id}
              className="input"
              rows={6}
              required={!draft.id}
              placeholder={draft.id ? 'Stored. Paste a new one to replace it' : 'Paste the whole file'}
              value={draft.text ?? ''}
              onChange={e => set({ text: e.target.value })}
            />
          ) : (
            <Input
              id={id}
              required
              type="url"
              placeholder="https://api.example.com/openapi.json"
              value={draft.url}
              onChange={url => set({ url })}
            />
          )
        }
      </Field>
      <div className="bar">
        <Button look="ghost" onClick={() => set(pasted ? { text: null } : { text: '', url: '' })}>
          {pasted ? 'Enter an address instead' : 'Paste the description instead'}
        </Button>
      </div>
      {(found || draft.server) && (
        <>
          {found && (
            <p>
              Found {found.title || 'a description'}. The service can do {found.operations.toLocaleString()} things.
              Each one becomes a tool for your agent. You can choose later which tools it gets.
            </p>
          )}
          <Field
            label="Address of the service"
            note={
              !to
                ? 'The description does not say where the service is. Enter its address.'
                : from && to !== from
                  ? `Careful: the description came from another site, ${from}. Your key and requests go to ${to}, so check that this address belongs to the service.`
                  : `Your key and requests go to ${to} and nowhere else.`
            }
          >
            {id => (
              <Input
                id={id}
                required
                type="url"
                placeholder="https://api.example.com/v1"
                value={draft.server}
                onChange={server => set({ server })}
              />
            )}
          </Field>
        </>
      )}
    </>
  )
}

/** Names and values of keys, as many as the service needs. */
function Keys({ draft, found, set }: Part & { found: Found | null }) {
  const { keys, kind } = draft
  const change = (i: number, now: Partial<Key>) => set({ keys: keys.map((k, n) => (n === i ? { ...k, ...now } : k)) })
  const program = kind === 'program'
  const notes = [
    program
      ? 'The help page of the program lists them, often as environment variables. The name looks like API_KEY.'
      : 'A key is like a password for apps. You make one on the website of the service, often under "API keys". Leave this empty if the service needs none or lets you sign in.',
    ...(found?.keys.map(k => k.note) ?? []),
  ].filter(Boolean)
  return (
    <Field label={program ? 'Keys and settings, if the program needs any' : 'Your key'} note={notes.join(' ')}>
      {id => (
        <div className="form tight">
          {keys.map((k, i) => (
            <div className="bar" key={i}>
              {!program && (
                <Select
                  label={`Kind of key ${i + 1}`}
                  value={k.place}
                  options={kind === 'api' ? PLACES : PLACES.slice(0, 2)}
                  onChange={place => change(i, { place })}
                />
              )}
              {!fixed(k.place) && (
                <Input
                  className="stretch"
                  aria-label={`Name of key ${i + 1}`}
                  placeholder={`Its name, such as ${program ? 'API_KEY' : 'X-API-Key'}`}
                  value={k.name}
                  onChange={name => change(i, { name })}
                />
              )}
              <Input
                id={i ? undefined : id}
                className="stretch"
                type="password"
                autoComplete="off"
                aria-label={`Value of key ${i + 1}`}
                placeholder={
                  isStored(k)
                    ? 'Stored. Leave empty to keep it'
                    : k.place === 'basic'
                      ? 'name:password'
                      : program
                        ? 'The key or value'
                        : 'Paste the key here'
                }
                value={k.value}
                onChange={value => change(i, { value })}
              />
              {(keys.length > 1 || k.stored) && (
                <IconButton
                  icon="trash"
                  label={`Remove key ${i + 1}`}
                  onClick={() => set({ keys: keys.length > 1 ? keys.filter((_, n) => n !== i) : [noKey(kind)] })}
                />
              )}
            </div>
          ))}
          <div className="bar">
            <Button
              look="ghost"
              icon="plus"
              onClick={() => set({ keys: [...keys, { ...noKey(kind), place: 'header' }] })}
            >
              Add another key
            </Button>
          </div>
        </div>
      )}
    </Field>
  )
}
