// The space that models take, and deleting them.
import { useCallback, useEffect, useState } from 'react'
import { api, gb, type Stored } from '../api.ts'
import { Arch } from '../components/Arch.tsx'
import { IconButton } from '../components/controls.tsx'
import { ask } from '../components/Dialog.tsx'
import { ErrorText, Item, Section } from './page.tsx'

const again = (m: Stored) =>
  m.kind === 'part'
    ? ''
    : m.inSetup
      ? 'You can download it again under Setup.'
      : 'To get it back, you have to download it again.'
const stays = (m: Stored) => (m.stays ? ` ${gb(m.stays)} stays, because ${m.neededBy.join(' and ')} needs it too.` : '')

/** `change` is anything that is different once models were added or removed. */
export function useStored(change: string, onDeleted: () => void) {
  const [list, setList] = useState<Stored[]>([])
  const [problem, setProblem] = useState({ id: '', text: '' })
  const [deleting, setDeleting] = useState('')
  const load = useCallback(async () => {
    const all = await api<Stored[]>('models')
    setList(all)
    return all
  }, [])
  useEffect(() => void load().catch(e => setProblem({ id: '', text: e.message })), [load, change])

  const remove = async (id: string) => {
    setProblem({ id: '', text: '' })
    try {
      const m = (await load()).find(x => x.id === id) // what stops working can be different by now
      if (!m) return
      if (m.blocked) throw new Error(m.blocked)
      const body = [`This frees ${gb(m.frees)}.${stays(m)}`, m.stops.join(' ') || 'Nothing stops working.', again(m)]
      const question = { title: `Delete ${m.name}?`, body: body.filter(Boolean).join('\n\n'), action: 'Delete' }
      if (!(await ask({ ...question, danger: true }))) return
      setDeleting(id)
      await api('models/delete', { id }).finally(load)
      onDeleted()
    } catch (e) {
      setProblem({ id, text: (e as Error).message })
    } finally {
      setDeleting('')
    }
  }
  /** What went wrong with a model, to show below it. */
  const problemOf = (id: string) => problem.id === id && problem.text && <ErrorText text={problem.text} />
  return { list, problemOf, deleting, remove }
}
export type Storage = ReturnType<typeof useStored>

export function DeleteButton({ id, name, storage }: { id: string; name: string; storage: Storage }) {
  const busy = storage.deleting === id
  return (
    <IconButton
      icon="trash"
      label={busy ? `Deleting ${name}` : `Delete ${name}`}
      disabled={!!storage.deleting}
      onClick={() => storage.remove(id)}
    />
  )
}

/** How much room a model takes, beside the largest one: the fuller the arch, the more there is to free. */
export function Space({ id, storage }: { id: string; storage: Storage }) {
  // Empty until the sizes are there, so that nothing moves aside when they come.
  const { kind, size } = storage.list.find(m => m.id === id) ?? { kind: 'chat', size: 0 }
  return (
    <span className="space-taken" data-mode={kind === 'part' ? 'idle' : kind}>
      <Arch level={size / Math.max(1, ...storage.list.map(m => m.size))} size={34} />
    </span>
  )
}

const noteOf = (m: Stored) => {
  if (m.kind !== 'part') return m.whole ? '' : ', not complete. Finish it under Setup, or delete it'
  return !m.whole
    ? ', an unfinished download'
    : m.stops.length
      ? ', used by your own workflow'
      : ', not used by anything'
}
/** The models for pictures and videos, and files that belong to no model. */
export function MediaModels({ storage }: { storage: Storage }) {
  const list = storage.list.filter(m => m.kind !== 'chat')
  if (!list.length) return null
  return (
    <Section title="For pictures and videos">
      <p className="note">Alcove uses the best one that this computer can run. Get more of them under Setup.</p>
      <ul className="list">
        {list.map(m => (
          <Item
            key={m.id}
            lead={<Space id={m.id} storage={storage} />}
            name={m.name}
            note={gb(m.size) + noteOf(m)}
            end={<DeleteButton id={m.id} name={m.name} storage={storage} />}
            more={storage.problemOf(m.id)}
          />
        ))}
      </ul>
    </Section>
  )
}
