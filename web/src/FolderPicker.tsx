// Picks a folder on this computer for a project.
import { useEffect, useState } from 'react'
import { api } from './api.ts'
import { Button, IconButton } from './components/controls.tsx'
import { Dialog } from './components/Dialog.tsx'
import { Icon } from './components/Icon.tsx'

type Folder = { path: string; parent: string; folders: string[]; problem: string; places: string[] }
const placeName = (p: string) =>
  p.startsWith('/home/') ? 'Home' : ({ '/mnt': 'Other drives', '/run/media': 'Removable drives' }[p] ?? p)

type Props = { onPick: (folder: string) => Promise<unknown>; onClose: () => void }
export function FolderPicker({ onPick, onClose }: Props) {
  const [at, setAt] = useState<Folder | null>(null)
  const [error, setError] = useState('')
  const fail = (e: Error) => setError(e.message)
  const go = (path: string) => {
    setError('')
    api<Folder>(`folders?path=${encodeURIComponent(path)}`).then(setAt, fail)
  }
  useEffect(() => go(''), [])

  return (
    <Dialog wide title="Open a folder as a project" onClose={onClose}>
      <p className="note">
        Agents in this project can read and change the real files in this folder, and nothing outside it.
      </p>
      <div className="folder-path">
        <IconButton icon="up" label="Up one folder" disabled={!at?.parent} onClick={() => at && go(at.parent)} />
        <span>{at?.path}</span>
      </div>
      <div className="folder-list">
        {at?.folders.map(f => (
          <button type="button" key={f} onClick={() => go(`${at.path}/${f}`)}>
            <Icon name="folder" size={16} />
            {f}
          </button>
        ))}
        {at && !at.folders.length && <p className="note">No folders in here.</p>}
      </div>
      <div className="folder-places">
        {at?.places.map(p => (
          <button type="button" className="link" key={p} onClick={() => go(p)}>
            {placeName(p)}
          </button>
        ))}
      </div>
      {error ? <p className="error">{error}</p> : at?.problem && <p className="note">{at.problem}</p>}
      <div className="dialog-actions">
        <Button onClick={onClose}>Cancel</Button>
        <Button look="solid" disabled={!at || !!at.problem} onClick={() => at && onPick(at.path).catch(fail)}>
          Open this folder
        </Button>
      </div>
    </Dialog>
  )
}
