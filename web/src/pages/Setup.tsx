// Looks at the computer and installs what it needs.
import { useCallback, useEffect, useState } from 'react'
import type { setupState } from '../../../server/setup.ts'
import { api, gb, type State, type Status } from '../api.ts'
import { Button, CopyButton } from '../components/controls.tsx'
import { Icon } from '../components/Icon.tsx'
import { usePolling } from '../hooks.ts'
import { ErrorText, Item, Page, Section, useAction } from './page.tsx'

type Info = Awaited<ReturnType<typeof setupState>>
type Part = Info['parts'][number]
type Offer = Info['models'][number]
const READY = <span className="tag">Ready</span>

type Props = { state: State; status: Status | null; reload: () => void; onDone: () => void }
export function SetupPage({ state, status, reload, onDone }: Props) {
  const { error, run } = useAction()
  const [info, setInfo] = useState<Info | null>(null)
  const [checking, setChecking] = useState(false)
  const load = useCallback((fresh = false) => api<Info>(`setup${fresh ? '?fresh=1' : ''}`).then(setInfo), [])
  useEffect(() => void run(load()), [load, run])
  usePolling(load, 2000)

  const first = !state.settings.setupDone
  const title = first ? 'Get this computer ready' : 'Setup'
  if (!info) return <Page title={title} lead={error || 'Looking at this computer'} />

  const { system } = info
  const engine = info.parts.find(p => p.id === 'engine')!
  const usable = engine.ready && state.models.length > 0
  const act = (path: string, body: object) => run(api(path, body).then(() => load()))
  const finish = () =>
    run(
      api('settings', { setupDone: true }).then(() => {
        reload()
        onDone()
      }),
    )
  const recheck = async () => {
    setChecking(true)
    await run(load(true))
    setChecking(false)
  }

  const part = (p: Part) => (
    <PartItem
      key={p.id}
      part={p}
      onInstall={() => act('setup/install', { part: p.id })}
      onStop={() => act('setup/cancel', { part: p.id })}
    />
  )
  const model = (m: Offer) => (
    <Item
      key={m.id}
      name={m.name}
      note={`${m.about} ${m.gb} GB.`}
      end={
        m.ready ? (
          READY
        ) : (
          <Button
            look={m.id === info.suggested && !usable ? 'solid' : undefined}
            onClick={() => act('setup/model', { id: m.id })}
          >
            Download
          </Button>
        )
      }
    />
  )
  const shown = info.models.filter(m => m.fits || m.ready)
  const tooLarge = info.models.filter(m => !m.fits && !m.ready)
  return (
    <Page
      title={title}
      lead={
        first
          ? 'You need the engine and one language model to start. Everything else can wait.'
          : 'What is installed, and what this computer can run.'
      }
    >
      <ErrorText text={error || system.problem} />
      <Section title="This computer">
        <p>
          {system.distro}. {system.gpu || 'No graphics card found, so models will run on the processor'}. {system.ramGb}{' '}
          GB of memory. {system.cpu}.
        </p>
      </Section>
      <Section title="Engine">
        <ul className="list">{part(engine)}</ul>
      </Section>
      <Section title="Models">
        <p className="note">
          These are uncensored versions: they rarely refuse, and they are easier to mislead than the originals. You are
          responsible for how you use them.
        </p>
        <ul className="list">{shown.map(model)}</ul>
        <DownloadSummary status={status} />
        {tooLarge.length > 0 && (
          <details>
            <summary>Too large for this computer</summary>
            <ul className="list">{tooLarge.map(model)}</ul>
          </details>
        )}
      </Section>
      <Section title="Extras">
        <ul className="list">{info.parts.filter(p => p !== engine).map(part)}</ul>
      </Section>
      <Section title="What this system allows">
        <ul className="list">
          {info.checks.map(c => (
            <Item
              key={c.id}
              lead={<Icon name={c.ok ? 'check' : 'close'} className={`state-icon ${c.ok ? 'ok' : ''}`} />}
              name={c.name}
              note={c.reason}
              more={
                c.command && (
                  <>
                    <pre className="command">{c.command}</pre>
                    <CopyButton text={c.command} />
                  </>
                )
              }
            />
          ))}
        </ul>
        <Button disabled={checking} onClick={recheck}>
          {checking ? 'Checking' : 'Check again'}
        </Button>
      </Section>
      {first && (
        <div className="bar">
          <Button look="solid" disabled={!usable} onClick={finish}>
            Start using the app
          </Button>
          {!usable && <Button onClick={finish}>Skip for now</Button>}
        </div>
      )}
    </Page>
  )
}

function PartItem({ part: p, onInstall, onStop }: { part: Part; onInstall: () => void; onStop: () => void }) {
  const { job } = p
  const working = job?.state === 'working'
  const note = () => {
    if (!job) return p.ready ? p.about : `${p.about}. ${p.size}`
    if (!working) return <span className="error">{job.error || 'Stopped'}</span>
    return (
      <>
        {job.step}
        {job.size > 0 && `, ${gb(job.done)} of ${gb(job.size)}`}
        <progress max={job.size || undefined} value={job.size ? job.done : undefined} />
      </>
    )
  }
  const end = () => {
    if (working) return <Button onClick={onStop}>Stop</Button>
    if (p.ready) return READY
    return (
      <Button look={p.needed ? 'solid' : undefined} onClick={onInstall}>
        {job ? 'Try again' : 'Install'}
      </Button>
    )
  }
  return <Item name={p.name} note={note()} end={end()} />
}

function DownloadSummary({ status }: { status: Status | null }) {
  const jobs = status?.downloads ?? []
  const going = jobs.filter(j => ['queued', 'downloading', 'checking'].includes(j.state))
  const total = (key: 'done' | 'size') => gb(going.reduce((n, j) => n + j[key], 0))
  return (
    <>
      {going.length > 0 && (
        <p className="note" role="status">
          Downloading {going.length} {going.length === 1 ? 'file' : 'files'}: {total('done')} of {total('size')}
        </p>
      )}
      {jobs
        .filter(j => j.state === 'failed')
        .map(j => (
          <p key={j.id} className="error">
            {j.file}: {j.error}
          </p>
        ))}
    </>
  )
}
