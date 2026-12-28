// The first start, step by step: where things go, what to install, a real try of it, and shortcuts.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { setupState } from '../../../server/setup.ts'
import { api, gb, MODES, type Mode, type State } from '../api.ts'
import { Arch } from '../components/Arch.tsx'
import { Button, Switch } from '../components/controls.tsx'
import { Icon } from '../components/Icon.tsx'
import { FolderPicker } from '../FolderPicker.tsx'
import { usePolling } from '../hooks.ts'
import { useLook } from '../looks/index.ts'
import type { Effects } from '../looks/look.tsx'
import { ErrorText, useAction } from './page.tsx'
import { JobItem, Missing } from './Setup.tsx'

type Info = Awaited<ReturnType<typeof setupState>>
type Feature = Info['features'][number]['id']
const STEPS = ['Welcome', 'Where it goes', 'What you want', 'Download', 'Finish']
const MODE: Record<Feature, Mode> = { chat: 'chat', code: 'code', image: 'image', video: 'video' }

/** Everything the picked features need, each thing once. */
function neededBy(info: Info, picked: Feature[]) {
  const list = info.features.filter(f => picked.includes(f.id))
  return [
    ...info.parts.filter(p => list.some(f => f.parts.includes(p.id as never))),
    ...info.models.filter(m => list.some(f => f.models.includes(m.id))),
  ]
}
/** Without its libraries the engine can't start, and everything here needs it. Nothing else holds anyone back. */
const stuck = (info: Info) =>
  info.parts.some(p => p.id === 'engine' && !p.ready) && info.checks.find(c => c.id === 'engine' && !c.ok)
/** What is still to download, in bytes. */
const size = (info: Info, picked: Feature[]) =>
  neededBy(info, picked).reduce((n, x) => n + (x.ready ? 0 : x.left * 1e9), 0)

/** Installed programs take more room than their download, and 10 GB always stays free. The server checks the same. */
const short = (info: Info, picked: Feature[]) => {
  const n = size(info, picked) / 1e9
  return n > 0 && info.place.freeGb < n * 1.1 + 10
}

type WizardProps = {
  state: State
  reload: () => void
  /** The first picture is being made, so the graphics card has no time to spare. */
  making: boolean
  effects: Effects
}
export function Wizard({ state, reload, making, effects }: WizardProps) {
  const look = useLook()
  const { error, run } = useAction()
  const [info, setInfo] = useState<Info | null>(null)
  const saved = state.settings.features.split(',').filter(Boolean) as Feature[]
  const [step, setStep] = useState(saved.length ? 3 : 0)
  const [picked, setPicked] = useState<Feature[]>(saved.length ? saved : ['chat'])
  const [busy, setBusy] = useState(false)
  const [tried, setTried] = useState(false)
  const load = useCallback(() => api<Info>('setup').then(setInfo), [])
  useEffect(() => void run(load()), [load, run])
  usePolling(load, step === 3 ? 1500 : 6000)
  // Picks up a download that was going when the app was closed.
  const resumed = useRef(false)
  useEffect(() => {
    if (resumed.current || !info || !saved.length) return
    resumed.current = true
    if (neededBy(info, saved).some(x => !x.ready && !x.job))
      void run(api('setup/features', { features: saved }).then(load))
  }, [info])
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => heading.current?.focus(), [step])

  const name = state.settings.appName
  if (!info)
    return <div className="center-page">{error ? <ErrorText text={error} /> : <p>Looking at this computer</p>}</div>

  // What this computer can't run right now is left out, but stays picked for the next start.
  const able = info.features.filter(f => picked.includes(f.id) && !f.why)
  const dropped = info.features.filter(f => picked.includes(f.id) && f.why)
  const work = neededBy(
    info,
    able.map(f => f.id),
  )
  const total = work.reduce((n, x) => n + x.gb, 0)
  const done = work.reduce((n, x) => n + (x.ready ? x.gb : 'kind' in x ? x.gb - x.left : 0), 0)
  const ready = work.length > 0 && work.every(x => x.ready)
  const finish = () => run(api('settings', { setupDone: true }).then(reload))
  const during = async (job: Promise<unknown>) => {
    setBusy(true)
    const ok = await run(job)
    setBusy(false)
    return ok
  }
  const start = async () => {
    if (await during(api('setup/features', { features: picked }).then(load))) setStep(3)
  }

  const pages: { title: string; lead: string; body: ReactNode; next?: ReactNode }[] = [
    {
      title: `Welcome to ${name}`,
      lead: 'Your own AI, running on this computer. A few steps and it is ready.',
      body: <Welcome info={info} />,
      next: (
        <Button look="solid" disabled={!!info.system.problem && !info.place.away} onClick={() => setStep(1)}>
          Next
        </Button>
      ),
    },
    {
      title: 'Where should everything go?',
      lead: 'Models are large, so pick a place with room. Your chats and settings stay in your home folder.',
      body: <Place info={info} onPick={folder => run(api('setup/place', { folder }).then(load))} />,
      next: (
        <Button look="solid" onClick={() => setStep(2)}>
          Next
        </Button>
      ),
    },
    {
      title: 'What do you want to do with it?',
      lead: 'Pick as much as you like. Anything you leave out can be added later under Setup.',
      body: <Features info={info} picked={picked} onChange={setPicked} onSystem={load} />,
      next: (
        <Button look="solid" disabled={busy || !picked.length || short(info, picked) || !!stuck(info)} onClick={start}>
          {busy ? 'Starting' : size(info, picked) ? `Download ${gb(size(info, picked))}` : 'Next'}
        </Button>
      ),
    },
    {
      title: ready ? 'Everything is here' : 'Downloading',
      lead: ready
        ? 'One real try, to be sure that it works on this computer.'
        : `${gb(done * 1e9)} of ${gb(total * 1e9)}. You can use your computer in the meantime. If you stop now, it picks up from here next time.`,
      body: (
        <>
          {!ready && (
            <ul className="list">
              {work.map(x => (
                <JobItem
                  key={x.id}
                  item={{ ...x, needed: true, size: gb(x.gb * 1e9) }}
                  onStart={() =>
                    run(
                      ('kind' in x ? api('setup/model', { id: x.id }) : api('setup/install', { part: x.id })).then(
                        load,
                      ),
                    )
                  }
                  onStop={() => run(api('setup/cancel', { part: x.id }).then(load))}
                />
              ))}
            </ul>
          )}
          {dropped.map(f => (
            <p key={f.id} className="note">
              {f.name} is left out for now. {f.why}
            </p>
          ))}
          {ready && (
            <Try pictures={able.some(f => f.id === 'image' || f.id === 'video')} onDone={() => setTried(true)} />
          )}
        </>
      ),
      next: (
        <Button look="solid" disabled={!ready || !tried} onClick={() => setStep(4)}>
          Next
        </Button>
      ),
    },
    {
      title: ready ? `${name} is ready` : 'Almost there',
      lead: ready
        ? 'Last question, then you can start.'
        : 'What is still downloading carries on. The Setup page shows it, and has everything you left out.',
      body: <Finish info={info} name={name} onDone={finish} />,
    },
  ]
  const page = pages[step]
  // The five steps have the colours of the five kinds of work.
  const mode = MODES[step].id
  const wide = look.reach === 'window'
  const scenery = (
    <look.Scenery
      mode={mode}
      place="setup"
      phase={step === 3 && !tried ? 'working' : 'rest'}
      making={making}
      share={step < 3 ? step * 0.2 : step > 3 || ready ? 1 : 0.4 + (0.6 * done) / (total || 1)}
      effects={effects}
    />
  )
  return (
    <div className="wizard" data-mode={mode}>
      {wide && scenery}
      <aside className="wizard-rail">
        <Arch
          level={step < 3 ? step * 0.06 : step > 3 || ready ? 1 : done / total}
          size={96}
          busy={step === 3 && !ready}
        />
        <ol>
          {STEPS.map((s, i) => (
            <li key={s} aria-current={i === step ? 'step' : undefined} className={i < step ? 'done' : ''}>
              {i < step ? <Icon name="check" size={14} /> : <span>{i + 1}</span>}
              {s}
            </li>
          ))}
        </ol>
      </aside>
      <main className="wizard-main">
        {!wide && scenery}
        <div className="wizard-page">
          <header>
            <h1 ref={heading} tabIndex={-1}>
              {page.title}
            </h1>
            <p className="page-lead">{page.lead}</p>
            <look.Trim />
          </header>
          {page.body}
          <ErrorText text={error} />
        </div>
        {page.next && (
          <footer>
            <Button look="ghost" onClick={step === 3 ? () => setStep(4) : finish}>
              {step === 3 ? 'Skip the rest' : 'Set up later'}
            </Button>
            <span className="space" />
            {step > 0 && (step < 3 || (step === 3 && info.place.away)) && (
              <Button disabled={busy} onClick={() => setStep(step - 1)}>
                Back
              </Button>
            )}
            {page.next}
            <look.Edge />
          </footer>
        )}
      </main>
    </div>
  )
}

function Welcome({ info: { system } }: { info: Info }) {
  return (
    <>
      <dl className="facts strong">
        {[
          ['System', system.distro],
          ['Graphics', system.gpu || 'No graphics card found, so models run on the processor'],
          ['Memory', `${system.ramGb} GB`],
          ['Processor', system.cpu],
        ].map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <ErrorText text={system.problem} />
      <p className="note">
        The suggested models are uncensored versions: they rarely refuse, and they are easier to mislead than the
        originals. You are responsible for how you use them.
      </p>
    </>
  )
}

export function Place({ info: { place }, onPick }: { info: Info; onPick: (folder: string) => Promise<unknown> }) {
  const [picking, setPicking] = useState(false)
  const usual = place.folder === place.usual
  const room = (n: number) => `${gb(n * 1e9)} free`
  return (
    <div className="cards" role="group" aria-label="Where everything goes">
      <Card
        radio
        on={usual}
        disabled={place.fixed}
        icon="folder"
        title="The usual place"
        note={place.usual}
        end={room(place.usualFreeGb)}
        onClick={() => void onPick('')}
      />
      <Card
        radio
        on={!usual}
        disabled={place.fixed}
        icon="folder"
        title="Another folder or drive"
        note={usual ? 'Choose where. A folder named Alcove is made there.' : place.folder}
        end={usual ? '' : room(place.freeGb)}
        onClick={() => setPicking(true)}
      />
      {place.fixed && (
        <p className="note">Something is installed already or being installed, so the place can't be changed now.</p>
      )}
      {picking && (
        <FolderPicker
          title="Where should models and engines go?"
          note="A folder named Alcove is made inside the one you pick."
          action="Use this folder"
          onPick={async folder => {
            await onPick(folder)
            setPicking(false)
          }}
          onClose={() => setPicking(false)}
        />
      )}
    </div>
  )
}

type FeaturesProps = {
  info: Info
  picked: Feature[]
  onChange: (f: Feature[]) => void
  /** A system program was installed, so look again. */
  onSystem: () => Promise<unknown>
}
function Features({ info, picked, onChange, onSystem }: FeaturesProps) {
  const able = info.features.filter(f => !f.why).map(f => f.id)
  const all = able.length > 1 && able.every(f => picked.includes(f))
  const flip = (f: Feature) => onChange(picked.includes(f) ? picked.filter(x => x !== f) : [...picked, f])
  /** What this one adds on top of the others, because they share files. */
  const adds = (f: Feature) => {
    const others = picked.filter(x => x !== f)
    const n = size(info, [...others, f]) - size(info, others)
    return n ? `${others.length ? '+ ' : ''}${gb(n)}` : 'Included'
  }
  const engine = stuck(info)
  const sandbox = picked.includes('code') && info.checks.find(c => c.id === 'sandbox' && !c.ok)
  return (
    <div className="cards">
      <Card
        on={all}
        disabled={able.length < 2}
        icon="flow"
        title="All of it"
        note="Everything this computer can run."
        end={gb(size(info, able))}
        onClick={() => onChange(all ? ['chat'] : able)}
      />
      {info.features.map(f => (
        <Card
          key={f.id}
          mode={MODE[f.id]}
          on={picked.includes(f.id)}
          disabled={!!f.why}
          icon={({ chat: 'chat', code: 'file', image: 'eye', video: 'play' } as const)[f.id]}
          title={f.name}
          note={f.why || f.about}
          end={f.why ? '' : adds(f.id)}
          onClick={() => flip(f.id)}
        />
      ))}
      <p className="note">
        {gb(size(info, picked))} to download. {gb(info.place.freeGb * 1e9)} free there.
      </p>
      {engine && (
        <div className="missing">
          <p>
            <b>The model engine can't start yet, and everything here needs it.</b> {engine.reason}
          </p>
          {engine.command && <Missing check={engine} onDone={onSystem} />}
        </div>
      )}
      {sandbox && (
        <div className="missing">
          <p>
            <b>Agents can't run commands yet.</b> {sandbox.reason}
          </p>
          <p>You can go on without it{sandbox.command && ', and do this later under Setup'}.</p>
          {sandbox.command && <Missing check={sandbox} onDone={onSystem} />}
        </div>
      )}
      {short(info, picked) && (
        <ErrorText text="That is too much for this place, because 10 GB should stay free. Pick less, or go back and choose another drive." />
      )}
    </div>
  )
}

type CardProps = {
  on: boolean
  radio?: boolean
  disabled?: boolean
  mode?: Mode
  icon: Parameters<typeof Icon>[0]['name']
  title: string
  note: string
  end: string
  onClick: () => void
}
/** A large choice with a note. Several can be picked, or one when it is a radio. */
function Card({ on, radio, disabled, mode, icon, title, note, end, onClick }: CardProps) {
  const look = useLook()
  return (
    <button
      type="button"
      className="card"
      role={radio ? undefined : 'checkbox'}
      aria-checked={radio ? undefined : on}
      aria-pressed={radio ? on : undefined}
      disabled={disabled}
      data-mode={mode}
      onClick={onClick}
    >
      <span className={`tick ${radio ? 'round' : ''}`}>{on && <Icon name="check" size={14} />}</span>
      {mode && <look.Work mode={mode} on={on} />}
      <Icon name={icon} />
      <span className="item-text">
        <b>{title}</b>
        <span className="note">{note}</span>
      </span>
      <span className="note">{end}</span>
    </button>
  )
}

type Tried = { text?: string; file?: string; ms: number }
/** Asks the chat model for a sentence, then makes a small picture if pictures were picked. */
function Try({ pictures, onDone }: { pictures: boolean; onDone: () => void }) {
  const { error, run } = useAction()
  const [chat, setChat] = useState<Tried | null>(null)
  const [picture, setPicture] = useState<Tried | null>(null)
  const [going, setGoing] = useState('')
  const began = useRef(false)
  const test = useCallback(async () => {
    setGoing('Starting the chat model')
    let ok = await run(api<Tried>('setup/try', { what: 'chat' }).then(setChat))
    if (ok && pictures) {
      setGoing('Making a small picture. The first one takes longest')
      ok = await run(api<Tried>('setup/try', { what: 'image' }).then(setPicture))
    }
    setGoing('')
    onDone() // a failure is shown, and does not keep anyone out of the app
  }, [pictures, run, onDone])
  useEffect(() => {
    if (began.current) return
    began.current = true
    void test()
  }, [test])
  const took = (t: Tried) => `${(t.ms / 1000).toFixed(1)} seconds`
  return (
    <div className="tried" aria-live="polite">
      {chat && (
        <figure>
          <blockquote>{chat.text}</blockquote>
          <figcaption className="note">Written by your chat model in {took(chat)}</figcaption>
        </figure>
      )}
      {picture && (
        <figure>
          <img src={`/media/${picture.file}`} alt="A test picture of a stone alcove with a candle" />
          <figcaption className="note">Made on this computer in {took(picture)}</figcaption>
        </figure>
      )}
      {going && <p className="note">{going}</p>}
      {error && (
        <>
          <ErrorText text={error} />
          <Button onClick={() => void test()}>Try again</Button>
        </>
      )}
    </div>
  )
}

function Finish({ info: { shortcuts }, name, onDone }: { info: Info; name: string; onDone: () => Promise<unknown> }) {
  const { error, run } = useAction()
  const [desktop, setDesktop] = useState(true)
  const [menu, setMenu] = useState(true)
  const [login, setLogin] = useState(false)
  const [busy, setBusy] = useState(false)
  const open = async () => {
    setBusy(true)
    const adding = shortcuts.can
      ? api('setup/shortcuts', { desktop, menu }).then(() => login && api('app/autostart', { on: true }))
      : Promise.resolve()
    if (await run(adding)) await onDone()
    setBusy(false)
  }
  return (
    <>
      {shortcuts.can && (
        <div className="switches">
          <Switch label="Shortcut on the desktop" on={desktop} onChange={setDesktop} />
          {shortcuts.menu && <Switch label="Entry in the app menu" on={menu} onChange={setMenu} />}
          <Switch label="Start when I log in" on={login} onChange={setLogin} />
        </div>
      )}
      {shortcuts.oneFile && (desktop || (menu && shortcuts.menu)) && (
        <p className="note">{name} is copied to its own folder, so you can delete the file you downloaded.</p>
      )}
      <ErrorText text={error} />
      <div className="bar">
        <Button look="solid" disabled={busy} onClick={open}>
          {busy ? 'One moment' : `Open ${name}`}
        </Button>
        {error && <Button onClick={() => void onDone()}>Open without shortcuts</Button>}
      </div>
    </>
  )
}
