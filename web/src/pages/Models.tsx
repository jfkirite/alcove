// Models on this computer, and finding more.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { api, gb, type Download, type HubFile, type Model, type State, type Status } from '../api.ts'
import { fitNote, modelInUse } from '../choice.ts'
import { Button, Input } from '../components/controls.tsx'
import { Icon } from '../components/Icon.tsx'
import { Select } from '../components/Select.tsx'
import { ErrorText, Item, Page, Section, useAction } from './page.tsx'
import { OtherServices } from './Services.tsx'
import { DeleteButton, MediaModels, Space, useStored } from './Stored.tsx'
import { Spending } from './Spending.tsx'

type Hit = { id: string; downloads: number; license: string; vision: boolean }
type Kind = 'chat' | 'diffusion_models' | 'text_encoders' | 'vae' | 'loras'
const KINDS: { value: Kind; label: string }[] = [
  { value: 'chat', label: 'Language' },
  { value: 'diffusion_models', label: 'Image or video' },
  { value: 'text_encoders', label: 'Text encoder' },
  { value: 'vae', label: 'VAE' },
  { value: 'loras', label: 'LoRA' },
]
const USES = [
  { mode: 'chat', key: 'chatModel', name: 'Chat' },
  { mode: 'code', key: 'codeModel', name: 'Code and agents' },
] as const

type Props = { state: State; status: Status | null; reload: () => void; onDefault: () => void }
export function ModelsPage({ state, status, reload, onDefault }: Props) {
  const { error, run } = useAction()
  const jobs = status?.downloads ?? []
  const storage = useStored(jobs.map(j => j.id + j.state).join(), reload)
  const sizeOf = (m: Model) => storage.list.find(s => s.id === m.id)?.size ?? m.sizeGb * 1e9

  const use = (key: string, id: string) =>
    run(
      api('settings', { [key]: id }).then(() => {
        onDefault()
        reload()
      }),
    )
  return (
    <Page title="Models" lead="The models on this computer, and those of other services if you add any.">
      <ErrorText text={error} />
      {storage.problemOf('')}
      <Section title="On this computer">
        {state.models.length ? (
          <>
            <p className="note">
              Chat uses the lightest model, so it answers quickly. Code and agents use the strongest one this computer
              can run. Press a button to choose yourself.
            </p>
            <ul className="list">
              {state.models.map(m => (
                <Item
                  wraps
                  key={m.id}
                  lead={<Space id={m.id} storage={storage} />}
                  name={m.name}
                  note={`${gb(sizeOf(m))}${m.vision ? ', sees pictures' : ''}`}
                  end={
                    <>
                      <Uses state={state} model={m} onUse={use} />
                      <DeleteButton id={m.id} name={m.name} storage={storage} />
                    </>
                  }
                  more={storage.problemOf(m.id)}
                />
              ))}
            </ul>
          </>
        ) : (
          <p className="empty">No language models yet. Search below to get one.</p>
        )}
      </Section>
      <MediaModels storage={storage} />
      {jobs.length > 0 && (
        <Section title="Downloads">
          <ul className="list">
            {jobs.map(j => (
              <DownloadItem
                key={j.id}
                job={j}
                onStop={() => run(api('hub/stop', { id: j.id }))}
                onResume={() => run(api('hub/download', { repo: j.repo, file: j.file, kind: j.kind }))}
              />
            ))}
          </ul>
        </Section>
      )}
      <Find totalMb={status?.gpu?.totalMb ?? 0} />
      <OtherServices onChange={reload} />
      <Spending tick={state.cloud} />
    </Page>
  )
}

/** Shows what a model is used for, and changes it. */
function Uses({ state, model, onUse }: { state: State; model: Model; onUse: (key: string, id: string) => void }) {
  return (
    <div className="pill-group">
      {USES.map(({ mode, key, name }) => {
        const on = modelInUse(state, { mode, picks: {} })?.id === model.id
        const automatic = !state.models.some(m => m.id === state.settings[key])
        const title = !on
          ? 'Use this model'
          : automatic
            ? 'Picked automatically'
            : 'Your choice. Press to go back to automatic'
        return (
          <button
            type="button"
            className="pill"
            key={key}
            data-mode={mode}
            aria-pressed={on}
            title={title}
            onClick={() => onUse(key, on && !automatic ? '' : model.id)}
          >
            {name}
          </button>
        )
      })}
    </div>
  )
}

function DownloadItem({ job: j, onStop, onResume }: { job: Download; onStop: () => void; onResume: () => void }) {
  const notes: Record<Download['state'], ReactNode> = {
    queued: 'Waiting',
    downloading: `${gb(j.done)} of ${gb(j.size)}`,
    checking: 'Checking the file',
    ready: 'Ready, checksum matches',
    failed: <span className="error">{j.error ?? 'Failed'}</span>,
    stopped: 'Stopped',
  }
  const going = j.state === 'queued' || j.state === 'downloading'
  const note = (
    <>
      {notes[j.state]}
      {j.state === 'downloading' && <progress max={j.size} value={j.done} />}
    </>
  )
  return (
    <Item
      name={j.file.split('/').pop()}
      note={note}
      end={
        going ? (
          <Button onClick={onStop}>Stop</Button>
        ) : (
          ['failed', 'stopped'].includes(j.state) && <Button onClick={onResume}>Resume</Button>
        )
      }
    />
  )
}

function Find({ totalMb }: { totalMb: number }) {
  const { error, run } = useAction()
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<Kind>('chat')
  const [hits, setHits] = useState<Hit[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [open, setOpen] = useState('')
  const latest = useRef(0) // an answer that comes after the type was changed is dropped

  const search = async () => {
    const mine = ++latest.current
    setHits(null)
    setOpen('')
    setSearching(true)
    const found = api<Hit[]>(`hub/search?kind=${kind}&q=${encodeURIComponent(query)}`)
    await run(found.then(list => mine === latest.current && setHits(list)))
    setSearching(false)
  }
  return (
    <Section title="Find on Hugging Face">
      <form
        className="bar"
        onSubmit={e => {
          e.preventDefault()
          void search()
        }}
      >
        <Select
          label="Type of model"
          value={kind}
          options={KINDS}
          onChange={k => {
            latest.current++
            setKind(k)
            setHits(null)
          }}
        />
        <Input
          type="search"
          className="stretch"
          aria-label="Search"
          placeholder="Model name, such as qwen uncensored"
          value={query}
          onChange={setQuery}
        />
        <Button type="submit" look="solid" disabled={searching} style={{ height: 40 }}>
          {searching ? 'Searching' : 'Search'}
        </Button>
      </form>
      <p className="note">
        Only .gguf and .safetensors files can be downloaded, because older formats can hide programs. Each file is
        checked against its published checksum.
        {kind !== 'chat' &&
          ' Image and video parts are used by a workflow that names the file, so a new one also needs its own workflow in the workflows folder.'}
      </p>
      <ErrorText text={error} />
      {hits?.length === 0 && <p className="empty">Nothing found. Try fewer words.</p>}
      {!!hits?.length && (
        <ul className="list">
          {hits.map(h => (
            <li className="item" key={h.id}>
              <button
                type="button"
                className="item-main"
                aria-expanded={open === h.id}
                onClick={() => setOpen(open === h.id ? '' : h.id)}
              >
                <span className="item-text">
                  <b>{h.id}</b>
                  <span className="note">
                    {h.downloads.toLocaleString()} downloads, license {h.license}
                    {h.vision && ', sees pictures'}
                  </span>
                </span>
                <Icon name="down" />
              </button>
              {open === h.id && <RepoFiles repo={h.id} kind={kind} totalMb={totalMb} />}
            </li>
          ))}
        </ul>
      )}
    </Section>
  )
}

function RepoFiles({ repo, kind, totalMb }: { repo: string; kind: Kind; totalMb: number }) {
  const { error, run } = useAction()
  const [info, setInfo] = useState<{ gated: boolean; files: HubFile[] } | null>(null)
  useEffect(() => {
    void run(api<typeof info>(`hub/files?repo=${encodeURIComponent(repo)}`).then(setInfo))
  }, [repo, run])

  const fit = (f: HubFile) => {
    if (kind !== 'chat') return ''
    if (/mmproj/i.test(f.path)) return ', adds vision to the model beside it'
    const fits = fitNote(f.size, totalMb)
    if (f.size >= 17e9 && !fits.startsWith('fits')) return ', too large for most computers'
    return fits && `, ${fits}`
  }
  if (error) return <ErrorText text={error} />
  if (!info) return <p className="note">Loading files</p>
  if (info.gated) return <p className="note">This model asks you to accept its license on huggingface.co first.</p>
  if (!info.files.length) return <p className="note">No files in a safe format.</p>
  return (
    <div className="item-more">
      <ul className="list">
        {info.files.map(f => (
          <Item
            key={f.path}
            name={f.path}
            note={`${gb(f.size)}${fit(f)}`}
            end={<Button onClick={() => run(api('hub/download', { repo, file: f.path, kind }))}>Download</Button>}
          />
        ))}
      </ul>
    </div>
  )
}
