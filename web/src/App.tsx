// The whole window: sidebar, page or chat, and the files panel.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { api, MODES, type Chat, type Part, type Project, type State, type ToolPart } from './api.ts'
import { agentInUse, loadChoice, modelInUse, saveChoice, sentTo, sizeOf, type Choice } from './choice.ts'
import { Arch } from './components/Arch.tsx'
import { Button, IconButton } from './components/controls.tsx'
import { ask, Questions } from './components/Dialog.tsx'
import { Composer, EMPTY, type Draft } from './Composer.tsx'
import { FilesPanel } from './FilesPanel.tsx'
import { FolderPicker } from './FolderPicker.tsx'
import { useChat, useFollowBottom, useNarrow, useStatus, useTheme } from './hooks.ts'
import { ConnectionsPage } from './pages/Connections.tsx'
import { FlowsPage } from './pages/Flows.tsx'
import { ModelsPage } from './pages/Models.tsx'
import { SettingsPage } from './pages/Settings.tsx'
import { SetupPage } from './pages/Setup.tsx'
import { Wizard } from './pages/Wizard.tsx'
import { Sidebar, type View } from './Sidebar.tsx'
import { Thread } from './Thread.tsx'

function greeting(name: string) {
  const h = new Date().getHours()
  const part = h < 5 ? 'evening' : h < 12 ? 'morning' : h < 18 ? 'afternoon' : 'evening'
  return `Good ${part}${name ? `, ${name}` : ''}`
}
const isTool = (p: Part): p is ToolPart => p.type === 'tool'

export function App() {
  const [state, setState] = useState<State | null>(null)
  const [error, setError] = useState('')
  const [view, setView] = useState<View>('chat')
  const [choice, setChoiceAll] = useState<Choice>(loadChoice)
  const [draft, setDraft] = useState<Draft>(EMPTY)
  const [projectId, setProjectId] = useState(() => localStorage.getItem('project') ?? '')
  const [picking, setPicking] = useState(false)
  const [stopped, setStopped] = useState(false)
  const narrow = useNarrow()
  const [sidebar, setSidebar] = useState(!narrow)
  const [wasNarrow, setWasNarrow] = useState(narrow)
  if (narrow !== wasNarrow) {
    // Making the window smaller should not lay the sidebar over the page, and a wide window has room for it.
    setWasNarrow(narrow)
    setSidebar(!narrow)
  }
  const [files, setFiles] = useState(false)

  const fail = useCallback((e: unknown) => setError((e as Error).message), [])
  const reload = useCallback(() => void api<State>('state').then(setState, fail), [fail])
  const setChoice = useCallback((c: Partial<Choice>) => setChoiceAll(old => ({ ...old, ...c })), [])
  const { status, offline } = useStatus(reload)
  const chat = useChat(fail, reload)
  const question = chat.live?.filter(isTool).find(p => p.state === 'waiting')
  const { scroller, onScroll } = useFollowBottom(`${view} ${chat.chatId}`, question?.id ?? '')

  const settings = state?.settings
  const name = settings?.appName ?? 'Alcove'
  useTheme(settings?.theme)
  // Setup and downloads change what there is to choose from.
  const downloaded = status?.downloads.filter(d => d.state === 'ready').length ?? 0
  useEffect(reload, [view, downloaded, reload])
  useEffect(() => saveChoice(choice), [choice])
  useEffect(() => localStorage.setItem('project', projectId), [projectId])
  useEffect(() => {
    document.title = name
  }, [name])

  // The panel opens by itself the first time a reply writes a file, if there is room.
  const wrote = !!chat.live?.some(p => isTool(p) && ['write_file', 'edit_file'].includes(p.name) && p.state === 'done')
  useEffect(() => {
    if (wrote && innerWidth > 1100) setFiles(true)
  }, [wrote])

  // In a narrow window the sidebar lies over the page: focus moves into it and back.
  const side = useRef<HTMLElement>(null)
  const opener = useRef<HTMLDivElement>(null)
  const over = narrow && sidebar
  useEffect(() => {
    if (!over) return
    side.current?.querySelector('button')?.focus()
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setSidebar(false)
    addEventListener('keydown', esc)
    return () => {
      removeEventListener('keydown', esc)
      opener.current?.querySelector('button')?.focus()
    }
  }, [over])

  if (stopped) {
    return (
      <div className="center-page">
        <div>
          <Arch level={0} size={72} />
          <h1>{name} has stopped</h1>
          <p>The model is unloaded and its memory is free. You can close this window.</p>
        </div>
      </div>
    )
  }
  if (!state || !settings)
    return <div className="center-page">{error ? <p className="error">{error}</p> : <p>Opening</p>}</div>

  if (!settings.setupDone)
    return (
      <>
        <Wizard state={state} reload={reload} />
        <Questions />
      </>
    )

  const project = state.projects.find(p => p.id === projectId)
  const activeProject = project?.id ?? ''
  const tuckAway = () => narrow && setSidebar(false)
  const go = (v: View) => {
    setView(v)
    tuckAway()
  }
  const showAccess = () => {
    go('settings')
    // Once the page is there.
    requestAnimationFrame(() => {
      const s = document.getElementById('full-access')
      s?.scrollIntoView({ block: 'center' })
      s?.focus()
    })
  }
  const newChat = () => {
    chat.leave()
    setError('')
    go('chat')
  }
  const openChat = (id: string) => {
    chat.leave(id)
    setError('')
    go('chat')
    chat.load(id).then(r => {
      if (!r) return
      setChoice({ mode: r.chat.mode })
      setProjectId(r.chat.projectId)
    }, fail)
  }
  const enterProject = (id: string) => {
    setProjectId(id)
    newChat()
  }

  // The model loads while the first words are typed, so it is ready sooner.
  const warm = () => {
    if (choice.mode === 'image' || choice.mode === 'video') return
    const model = modelInUse(state, choice, draft.images.length > 0)?.id
    api('warm', { mode: choice.mode, model, harness: agentInUse(state, choice).id }).catch(() => {})
  }
  const send = async () => {
    const sent = draft
    const mine = chat.visit.current
    setError('')
    setDraft(EMPTY)
    try {
      const model = modelInUse(state, choice, sent.images.length > 0)?.id
      const body = {
        ...choice,
        ...sent,
        model,
        harness: agentInUse(state, choice).id,
        chatId: chat.chatId || undefined,
        projectId: activeProject,
        size: sizeOf(choice),
      }
      const r = await api<{ chatId: string }>('send', body)
      if (mine === chat.visit.current) await chat.load(r.chatId)
      reload()
    } catch (e) {
      // Put the message back, in front of anything typed since.
      setDraft(now => ({
        text: [sent.text, now.text].filter(Boolean).join('\n'),
        images: [...sent.images, ...now.images].slice(0, 4),
      }))
      fail(e)
    }
  }
  const animate = (file: string) => {
    setChoice({ mode: 'video' })
    setDraft({ text: '', images: [file] })
  }

  const deleteChat = async (c: Chat) => {
    const body = `"${c.title}" will be gone for good.`
    if (!(await ask({ title: 'Delete this chat?', body, action: 'Delete chat', danger: true }))) return
    if (c.id === chat.chatId) chat.leave()
    api(`chats/${c.id}`, {}, 'DELETE').then(reload, fail)
  }
  const removeProject = async (p: Project) => {
    const body = `"${p.name}" leaves this app and its chats are deleted. The folder and its files stay as they are.`
    if (!(await ask({ title: 'Remove this project?', body, action: 'Remove project', danger: true }))) return
    if (p.id === activeProject) enterProject('')
    api(`projects/${p.id}`, {}, 'DELETE').then(reload, fail)
  }
  const addProject = async (folder: string) => {
    const p = await api<{ id: string }>('projects', { folder })
    setPicking(false)
    reload()
    enterProject(p.id)
    if (choice.mode !== 'agent') setChoice({ mode: 'code' })
  }
  const quit = async () => {
    const working = status?.running.length ? 'An agent or chat is still working and will stop. ' : ''
    const loading = status?.downloads.some(d => ['queued', 'downloading'].includes(d.state))
      ? 'A download will pause. '
      : ''
    const body = `${working}${loading}The model is unloaded, and its graphics memory and RAM are freed.`
    if (!(await ask({ title: `Quit ${name}?`, body, action: `Quit ${name}` }))) return
    setStopped(true)
    api('app/quit', {}).catch(e => {
      setStopped(false)
      fail(e)
    })
  }

  const composer = (
    <Composer
      state={state}
      choice={choice}
      setChoice={setChoice}
      draft={draft}
      setDraft={setDraft}
      busy={chat.busy}
      totalMb={status?.gpu?.totalMb ?? 0}
      onSend={send}
      onStart={warm}
      onStop={() => api(`runs/${chat.runId}/stop`, {}).catch(fail)}
      onView={v => (v === 'access' ? showAccess() : go(v))}
    />
  )
  const home = () => {
    const model = modelInUse(state, choice)
    const works = choice.mode !== 'image' && choice.mode !== 'video' // pictures and videos are always made here
    const agent = agentInUse(state, choice)
    const cloudAgent = works && agent.cloud
    const leaves = cloudAgent || (works && sentTo(model))
    let lead: ReactNode = leaves ? 'What are we making?' : 'Everything runs on this computer. What are we making?'
    if (project) {
      lead = (
        <>
          Code and Agent work directly in <b>{project.folder}</b>
        </>
      )
    } else if (!state.models.length && !model && works && agent.id === 'alcove' && state.cloud.length) {
      lead = 'Press "Pick a model" in the box below to choose the model you added.'
    } else if (!state.models.length && !model && !cloudAgent) {
      lead = (
        <>
          First,{' '}
          <button type="button" className="link" onClick={() => go('setup')}>
            finish setup
          </button>
          . Then everything runs on this computer.
        </>
      )
    }
    return (
      <div className="home">
        <div className="home-inner">
          <h1>{project?.name ?? greeting(settings.userName)}</h1>
          <p className="lead">{lead}</p>
          {composer}
          <ul className="ideas">
            {MODES.find(m => m.id === choice.mode)?.tries.map(t => (
              <li key={t}>
                <button type="button" onClick={() => setDraft({ ...draft, text: t })}>
                  {t}
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>
    )
  }
  const conversation = () => (
    <>
      <div className="scroll" ref={scroller} onScroll={onScroll}>
        <Thread
          messages={chat.messages}
          live={chat.live}
          runId={chat.runId}
          details={settings.verbose}
          onAnimate={animate}
        />
      </div>
      <div className="dock">{composer}</div>
    </>
  )
  const page = () => {
    switch (view) {
      case 'setup':
        return <SetupPage />
      case 'models':
        return <ModelsPage state={state} status={status} reload={reload} onDefault={() => setChoice({ picks: {} })} />
      case 'flows':
        return (
          <FlowsPage
            state={state}
            projectId={activeProject}
            web={choice.web}
            model={modelInUse(state, { mode: 'agent', picks: choice.picks })}
            reload={reload}
            onRun={id => {
              reload()
              openChat(id)
            }}
          />
        )
      case 'connections':
        return <ConnectionsPage state={state} reload={reload} />
      case 'settings':
        return <SettingsPage state={state} status={status} reload={reload} onQuit={quit} />
      case 'chat':
        return chat.chatId ? conversation() : home()
    }
  }

  const inChat = view === 'chat'
  const toolbar = inChat || !sidebar || over || status?.desktop
  return (
    <div className="app">
      {sidebar && (
        <Sidebar
          ref={side}
          state={state}
          status={status}
          view={view}
          chatId={chat.chatId}
          project={project}
          onView={go}
          onHide={() => setSidebar(false)}
          onNewChat={newChat}
          onChat={openChat}
          onDeleteChat={deleteChat}
          onProject={enterProject}
          onRemoveProject={removeProject}
          onAddProject={() => setPicking(true)}
          onQuit={quit}
        />
      )}
      {over && (
        <button
          type="button"
          tabIndex={-1}
          className="backdrop"
          aria-label="Close sidebar"
          onClick={() => setSidebar(false)}
        />
      )}
      <main className="main" inert={over}>
        {toolbar && (
          <div className="toolbar" ref={opener}>
            {(!sidebar || over) && <IconButton icon="sidebar" label="Show sidebar" onClick={() => setSidebar(true)} />}
            <span className="space" />
            {status?.desktop && (
              <Button look="danger" icon="stop" onClick={() => api('desktop/stop', {}).catch(fail)}>
                Stop screen control
              </Button>
            )}
            {inChat && (
              <>
                <Button
                  look="ghost"
                  icon="eye"
                  aria-pressed={settings.verbose}
                  title="Show reasoning, tool input, results and timing"
                  onClick={() => api('settings', { verbose: !settings.verbose }).then(reload, fail)}
                >
                  Details
                </Button>
                <Button look="ghost" icon="panel" aria-pressed={files} onClick={() => setFiles(!files)}>
                  Files
                </Button>
              </>
            )}
          </div>
        )}
        {offline && (
          <div className="banner" role="alert">
            <p>The app has stopped. Start it again and this window will reconnect.</p>
          </div>
        )}
        {error && (
          <div className="banner" role="alert">
            <p>{error}</p>
            <IconButton small icon="close" label="Dismiss" onClick={() => setError('')} />
          </div>
        )}
        {page()}
      </main>
      {files && inChat && (
        <FilesPanel
          key={activeProject}
          project={activeProject}
          previewKey={state.previewKey}
          folder={project?.folder ?? state.workspace}
          tick={`${chat.busy} ${chat.live?.length ?? 0}`}
          onClose={() => setFiles(false)}
        />
      )}
      {picking && (
        <FolderPicker
          title="Open a folder as a project"
          note={
            settings.fullAccess
              ? 'Agents in this project work with the real files in this folder. Full access is on, so they can reach all your other files too.'
              : 'Agents in this project can read and change the real files in this folder, and nothing outside it.'
          }
          action="Open this folder"
          onPick={addProject}
          onClose={() => setPicking(false)}
        />
      )}
      <Questions />
    </div>
  )
}
