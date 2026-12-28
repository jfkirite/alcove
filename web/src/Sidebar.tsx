// Pages, projects, chats, and the graphics card at the bottom.
import type { ReactNode, Ref } from 'react'
import type { Chat, Project, State, Status } from './api.ts'
import { Arch } from './components/Arch.tsx'
import { Button, IconButton } from './components/controls.tsx'
import { Icon, type IconName } from './components/Icon.tsx'

export type View = 'chat' | 'models' | 'flows' | 'connections' | 'setup' | 'settings'
const PAGES: [View, IconName, string][] = [
  ['models', 'cube', 'Models'],
  ['flows', 'flow', 'Flows'],
  ['connections', 'plug', 'Connections'],
  ['setup', 'download', 'Setup'],
  ['settings', 'settings', 'Settings'],
]
const DOING: Record<string, string> = {
  idle: 'Idle',
  chat: 'Chatting',
  code: 'Coding',
  agent: 'Agent working',
  image: 'Making an image',
  video: 'Making a video',
}

type ItemProps = {
  current: boolean
  icon: ReactNode
  name: string
  title: string
  needsYou?: boolean
  onOpen: () => void
}
function Item({
  current,
  icon,
  name,
  title,
  needsYou,
  onOpen,
  onRemove,
}: ItemProps & { onRemove?: { label: string; run: () => void } }) {
  return (
    <div className={`side-item ${onRemove ? 'removable' : ''}`} aria-current={current || undefined}>
      <button type="button" title={title} onClick={onOpen}>
        {icon}
        <span className="truncate">{name}</span>
        {needsYou && <span className="needs">needs you</span>}
      </button>
      {onRemove && <IconButton small icon="trash" label={onRemove.label} onClick={onRemove.run} />}
    </div>
  )
}

type Props = {
  ref?: Ref<HTMLElement>
  state: State
  status: Status | null
  view: View
  chatId: string
  project: Project | undefined
  onView: (v: View) => void
  onHide: () => void
  onNewChat: () => void
  onChat: (id: string) => void
  onDeleteChat: (c: Chat) => void
  onProject: (id: string) => void
  onRemoveProject: (p: Project) => void
  onAddProject: () => void
  onQuit: () => void
}
export function Sidebar(props: Props) {
  const { ref, state, status, view, chatId, project, onView } = props
  const chats = state.chats.filter(c => c.projectId === (project?.id ?? ''))
  const waiting = new Set(status?.running.filter(r => r.waiting).map(r => r.chatId))
  const running = new Set(status?.running.map(r => r.chatId))
  const waitsIn = (projectId: string) => state.chats.some(c => c.projectId === projectId && waiting.has(c.id))
  return (
    <aside className="sidebar" ref={ref}>
      <div className="brand">
        <Arch mark level={0.35} size={26} />
        <b className="truncate">{state.settings.appName}</b>
        <IconButton icon="sidebar" label="Hide sidebar" onClick={props.onHide} />
      </div>
      <Button icon="plus" onClick={props.onNewChat}>
        New chat
      </Button>
      <nav className="nav">
        {PAGES.map(([v, icon, name]) => (
          <button type="button" key={v} aria-current={view === v ? 'page' : undefined} onClick={() => onView(v)}>
            <Icon name={icon} />
            {name}
          </button>
        ))}
      </nav>

      <h2 className="side-heading">Projects</h2>
      <div className="side-list projects">
        <Item
          current={!project}
          icon={<Icon name="chat" size={16} />}
          name="No project"
          title={state.workspace}
          needsYou={waitsIn('')}
          onOpen={() => props.onProject('')}
        />
        {state.projects.map(p => (
          <Item
            key={p.id}
            current={p.id === project?.id}
            icon={<Icon name="folder" size={16} />}
            name={p.name}
            title={p.folder}
            needsYou={waitsIn(p.id)}
            onOpen={() => props.onProject(p.id)}
            onRemove={{ label: `Remove project ${p.name}`, run: () => props.onRemoveProject(p) }}
          />
        ))}
        <Item
          current={false}
          icon={<Icon name="plus" size={16} />}
          name="Open a folder"
          title="Work on a folder as a project"
          onOpen={props.onAddProject}
        />
      </div>

      <h2 className="side-heading truncate">{project ? `Chats in ${project.name}` : 'Chats'}</h2>
      <div className="side-list fill">
        {chats.map(c => (
          <Item
            key={c.id}
            current={view === 'chat' && c.id === chatId}
            icon={<i className={`dot ${running.has(c.id) ? 'live' : ''}`} data-mode={c.mode} />}
            name={c.title}
            title={c.title}
            needsYou={waiting.has(c.id)}
            onOpen={() => props.onChat(c.id)}
            onRemove={{ label: `Delete ${c.title}`, run: () => props.onDeleteChat(c) }}
          />
        ))}
        {!chats.length && (
          <p className="note">
            {project ? 'Chats about this folder will be listed here.' : 'Your chats will be listed here.'}
          </p>
        )}
      </div>
      <Meter status={status} name={state.settings.appName} onQuit={props.onQuit} />
    </aside>
  )
}

/** What the graphics card is doing, with the button that stops everything. */
function Meter({ status, name, onQuit }: { status: Status | null; name: string; onQuit: () => void }) {
  const activity = status?.engine.activity ?? 'idle'
  const gpu = status?.gpu
  const gb = (mb: number, digits: number) => (mb / 1024).toFixed(digits)
  return (
    <div className="meter" data-mode={activity}>
      <Arch level={gpu ? gpu.usedMb / gpu.totalMb : 0} size={50} busy={activity !== 'idle'} />
      <div className="meter-text">
        <b>{activity === 'idle' && status?.engine.loaded ? 'Model ready' : DOING[activity]}</b>
        {gpu ? (
          <>
            <span className="note truncate">
              {gb(gpu.usedMb, 1)} of {gb(gpu.totalMb, 0)} GB in use
            </span>
            <span className="note truncate">{gpu.temp ? `${gpu.name}, ${Math.round(gpu.temp)} °C` : gpu.name}</span>
          </>
        ) : (
          <span className="note">No graphics card found</span>
        )}
      </div>
      <IconButton icon="power" label={`Quit ${name} and free its memory`} onClick={onQuit} />
    </div>
  )
}
