// The panel on the right with the files agents make.
import { useEffect, useState, type Ref } from 'react'
import { api, gb } from './api.ts'
import { Button, IconButton } from './components/controls.tsx'
import { Icon } from './components/Icon.tsx'
import { SourceCode } from './components/Markdown.tsx'

type Entry = { path: string; size: number; changed: number }
type Props = {
  ref?: Ref<HTMLElement>
  project: string
  previewKey: string
  folder: string
  /** Changes whenever the files may have changed. */
  tick: string
  onClose: () => void
}
/** The files of the workspace or project. Web pages open as pages, everything else as text. */
export function FilesPanel({ ref, project, previewKey, folder, tick, onClose }: Props) {
  const [files, setFiles] = useState<Entry[]>([])
  const [path, setPath] = useState('')
  const [text, setText] = useState('')
  const [asCode, setAsCode] = useState(false)
  const [error, setError] = useState('')
  const [listError, setListError] = useState('')

  const isPage = /\.html?$/i.test(path)
  const isPicture = /\.(png|jpe?g|webp|gif|svg)$/i.test(path)
  const asText = path !== '' && !isPicture && (!isPage || asCode)
  const changed = files.find(f => f.path === path)?.changed ?? 0
  const address = `/preview/${previewKey}/${project || 'default'}/${path.split('/').map(encodeURIComponent).join('/')}?v=${changed}`

  useEffect(() => {
    api<Entry[]>(`files?project=${project}`).then(
      list => {
        setFiles(list)
        setListError('')
      },
      e => setListError(e.message),
    )
  }, [tick, project])
  useEffect(() => {
    setError('')
    if (!asText) return
    let current = true
    api<{ text: string }>(`file?project=${project}&path=${encodeURIComponent(path)}`).then(
      r => current && setText(r.text),
      e => current && (setText(''), setError(e.message)),
    )
    return () => {
      current = false
    }
  }, [path, changed, asText, project])

  const view = () => {
    if (!path) {
      if (!files.length)
        return <p className="note">Files made by code and agents appear here. They are kept in {folder}.</p>
      return (
        <div className="file-list">
          {files.map(f => (
            <button
              type="button"
              key={f.path}
              onClick={() => {
                setPath(f.path)
                setAsCode(false)
              }}
            >
              <Icon name="file" size={16} />
              <span className="truncate">{f.path}</span>
              <span className="note">{gb(f.size)}</span>
            </button>
          ))}
        </div>
      )
    }
    if (isPicture) return <img src={address} alt={path} />
    if (asText) return <SourceCode text={text} file={path} />
    return <iframe key={address} src={address} sandbox="allow-scripts" title={path} />
  }

  const problem = error || (path ? '' : listError)
  return (
    <aside className="files" aria-label="Files" ref={ref} tabIndex={-1}>
      <div className="files-head">
        {path ? (
          <>
            <Button look="ghost" icon="left" style={{ marginLeft: -8 }} onClick={() => setPath('')}>
              All files
            </Button>
            <span className="truncate note">{path}</span>
            {isPage && (
              <Button look="ghost" onClick={() => setAsCode(!asCode)}>
                {asCode ? 'Show page' : 'Show code'}
              </Button>
            )}
          </>
        ) : (
          <b>Files</b>
        )}
        <IconButton icon="close" label="Close files" onClick={onClose} />
      </div>
      <div className="files-body">{problem ? <p className="error">{problem}</p> : view()}</div>
    </aside>
  )
}
