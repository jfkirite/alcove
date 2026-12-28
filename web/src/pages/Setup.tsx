// Looks at the computer and installs what it needs.
import { useCallback, useEffect, useState } from 'react'
import type { setupState } from '../../../server/setup.ts'
import { api, gb } from '../api.ts'
import { Button, CopyButton } from '../components/controls.tsx'
import { Icon } from '../components/Icon.tsx'
import { usePolling } from '../hooks.ts'
import { ErrorText, Item, Page, Section, useAction } from './page.tsx'
import { Place } from './Wizard.tsx'

type Info = Awaited<ReturnType<typeof setupState>>
type Part = Info['parts'][number]
type Offer = Info['models'][number]
const READY = <span className="tag">Ready</span>

export function SetupPage() {
  const { error, run } = useAction()
  const [info, setInfo] = useState<Info | null>(null)
  const [checking, setChecking] = useState(false)
  const load = useCallback((fresh = false) => api<Info>(`setup${fresh ? '?fresh=1' : ''}`).then(setInfo), [])
  useEffect(() => void run(load()), [load, run])
  usePolling(load, 2000)

  if (!info) return <Page title="Setup" lead={error || 'Looking at this computer'} />
  const { system } = info
  const act = (path: string, body: object) => run(api(path, body).then(() => load()))
  const recheck = async () => {
    setChecking(true)
    await run(load(true))
    setChecking(false)
  }

  const part = (p: Part) => (
    <JobItem
      key={p.id}
      item={p}
      onStart={() => act('setup/install', { part: p.id })}
      onStop={() => act('setup/cancel', { part: p.id })}
    />
  )
  const model = (m: Offer) => (
    <JobItem
      key={m.id}
      item={{ ...m, size: gb(m.gb * 1e9), needed: false }}
      verb="Download"
      onStart={() => act('setup/model', { id: m.id })}
      onStop={() => act('setup/cancel', { part: m.id })}
    />
  )
  const engine = info.parts.find(p => p.id === 'engine')!
  const shown = info.models.filter(m => m.fits || m.ready)
  const tooLarge = info.models.filter(m => !m.fits && !m.ready)
  return (
    <Page title="Setup" lead="What is installed, and what this computer can run.">
      <ErrorText text={error || system.problem} />
      {info.place.away && (
        <Section title="Where everything goes">
          <Place info={info} onPick={folder => run(api('setup/place', { folder }).then(() => load()))} />
        </Section>
      )}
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
              more={c.command && <Missing check={c} onDone={() => load(true)} />}
            />
          ))}
        </ul>
        <Button disabled={checking} onClick={recheck}>
          {checking ? 'Checking' : 'Check again'}
        </Button>
      </Section>
    </Page>
  )
}

/** A system program that is missing: a button that installs it, and the command for people who prefer that. */
export function Missing({ check, onDone }: { check: Info['checks'][number]; onDone: () => Promise<unknown> }) {
  const { error, run } = useAction()
  const [busy, setBusy] = useState(false)
  const install = async () => {
    setBusy(true)
    if (await run(api('setup/system', { id: check.id }))) await run(onDone())
    setBusy(false)
  }
  return (
    <>
      {check.ask && (
        <>
          <Button look="solid" disabled={busy} onClick={install}>
            {busy ? 'Installing' : 'Install it for me'}
          </Button>
          <p className="note">Your system opens its own password window for this. Alcove never sees the password.</p>
        </>
      )}
      <ErrorText text={error} />
      <details>
        <summary>{check.ask ? 'Do it yourself instead' : 'Run this in a terminal'}</summary>
        <pre className="command">{check.command}</pre>
        <CopyButton text={check.command} />
      </details>
    </>
  )
}

type Job = { state: string; step: string; done: number; size: number; error?: string }
type JobItemProps = {
  item: { name: string; about: string; size: string; ready: boolean; needed: boolean; job: Job | null }
  verb?: string
  onStart: () => void
  onStop: () => void
}
/** Something that can be installed, with how far it is. */
export function JobItem({
  item: { name, about, size, ready, needed, job },
  verb = 'Install',
  onStart,
  onStop,
}: JobItemProps) {
  const working = job?.state === 'working'
  const plain = about.replace(/\.$/, '')
  const note = () => {
    if (ready) return about
    if (!job) return `${plain}. ${size}`
    if (!working) return <span className="error">{job.error || 'Stopped'}</span>
    return (
      <>
        {job.step}
        {job.size > 0 && job.done > 0 && `, ${gb(job.done)} of ${gb(job.size)}`}
        <progress max={job.size || undefined} value={job.size ? job.done : undefined} />
      </>
    )
  }
  const end = () => {
    if (ready) return READY
    if (working) return <Button onClick={onStop}>Stop</Button>
    return (
      <Button look={needed ? 'solid' : undefined} onClick={onStart}>
        {job ? 'Try again' : verb}
      </Button>
    )
  }
  return <Item name={name} note={note()} end={end()} />
}
