// The whole window: sidebar, page or chat, and the panel on the right.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { api, MODES, type Chat, type Part, type Project, type State, type ToolPart } from './api.ts'
import { agentInUse, loadChoice, modelInUse, saveChoice, sentTo, sizeOf, type Choice } from './choice.ts'
import { BrowserPanel } from './BrowserPanel.tsx'
import { Arch } from './components/Arch.tsx'
import { Button, IconButton } from './components/controls.tsx'
import { ask, Questions } from './components/Dialog.tsx'
import { Composer, EMPTY, type Draft } from './Composer.tsx'
import { FilesPanel } from './FilesPanel.tsx'
import { FolderPicker } from './FolderPicker.tsx'
import { useChat, useEffects, useFollowBottom, useNarrow, useStatus, useTheme } from './hooks.ts'
import { useLook, wear } from './looks/index.ts'
import { ActivityPage } from './pages/Activity.tsx'
import { ConnectionsPage } from './pages/Connections.tsx'
import { FlowsPage } from './pages/Flows.tsx'
import { ModelsPage } from './pages/Models.tsx'
import { SettingsPage } from './pages/Settings.tsx'
import { SetupPage } from './pages/Setup.tsx'
import { Wizard } from './pages/Wizard.tsx'
import { shell } from './shell.ts'
import { Sidebar, type View } from './Sidebar.tsx'
import { Thread } from './Thread.tsx'
import { UndoProvider } from './Undo.tsx'
import { useGoal, type Goal } from './found.ts'
import { turnsOf } from './turns.ts'

/** Up to this width, the panel on the right lies over the chat. */
const OVER = 1100
type PanelName = 'files' | 'browser'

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
  const wide = !useNarrow(OVER)
  const [sidebar, setSidebar] = useState(!narrow)
  const [wasNarrow, setWasNarrow] = useState(narrow)
  if (narrow !== wasNarrow) {
    // Making the window smaller should not lay the sidebar over the page, and a wide window has room for it.
    setWasNarrow(narrow)
    setSidebar(!narrow)
  }
  /** What is typed in the search. It stays while the sidebar is away. */
  const [find, setFind] = useState('')
  const [panel, setPanel] = useState<'' | PanelName>('')
  /** The reply for which each panel was closed by the user. */
  const shut = useRef<{ [p in PanelName]?: string }>({})
  const look = useLook()
  /** The first message has just opened this chat, which some looks show. */
  const [entering, setEntering] = useState(false)
  /** Counts what was undone, because that changes files too. */
  const [undone, setUndone] = useState(0)
  const countUndone = useCallback(() => setUndone(n => n + 1), [])

  const fail = useCallback((e: unknown) => setError((e as Error).message), [])
  const reload = useCallback(() => void api<State>('state').then(setState, fail), [fail])
  const setChoice = useCallback((c: Partial<Choice>) => setChoiceAll(old => ({ ...old, ...c })), [])
  const { status, offline } = useStatus(reload)
  const chat = useChat(fail, reload)
  const ended = chat.live?.filter(p => isTool(p) && !['running', 'waiting'].includes(p.state)).length ?? 0
  const question = chat.live?.filter(isTool).find(p => p.state === 'waiting')
  const { scroller, onScroll, stay } = useFollowBottom(`${view} ${chat.chatId}`, question?.id ?? '')
  const [goal, setGoal] = useState<Goal | null>(null)
  useGoal(scroller, goal, stay)

  const settings = state?.settings
  const name = settings?.appName ?? 'Alcove'
  useTheme(settings?.theme)
  const made = chat.live?.filter(isTool).find(p => p.state === 'running' && p.name.startsWith('generate_'))
  const making = !!made || ['image', 'video'].includes(status?.engine.activity ?? '')
  const effects = useEffects(settings?.effects, making, !!question)
  useEffect(() => {
    if (settings) wear(settings.look).catch(fail)
  }, [settings, fail]) // also when the same look is picked once more, which tries again to load it
  // Setup and downloads change what there is to choose from.
  const downloaded = status?.downloads.filter(d => d.state === 'ready').length ?? 0
  useEffect(reload, [view, downloaded, reload])
  useEffect(() => saveChoice(choice), [choice])
  useEffect(() => localStorage.setItem('project', projectId), [projectId])
  useEffect(() => {
    document.title = name
  }, [name])

  // The panel opens by itself the first time a reply writes a file, if there is room. One that the user closed stays
  // closed for that reply, also after a look at another chat.
  const mayOpen = (p: PanelName) => innerWidth > OVER && shut.current[p] !== chat.runId
  const wrote = !!chat.live?.some(p => isTool(p) && ['write_file', 'edit_file'].includes(p.name) && p.state === 'done')
  useEffect(() => {
    if (wrote && mayOpen('files')) setPanel(now => now || 'files')
  }, [wrote])
  // So does the browser when the AI opens a page. Closing it does not stop the work.
  const canBrowse = !!shell && !!state?.browser
  const browsed = (parts: Part[]) => parts.some(p => isTool(p) && p.name.startsWith('browser_'))
  const browsing = canBrowse && browsed(chat.live ?? [])
  const signIn = canBrowse && question?.needs === 'handover' && (browsing || chat.messages.some(m => browsed(m.parts)))
  useEffect(() => {
    if (browsing && mayOpen('browser')) setPanel('browser')
  }, [browsing])
  useEffect(() => {
    if (!signIn) return
    setPanel('browser')
    return () => {
      // The answer comes in the chat, which the panel would hide.
      if (innerWidth <= OVER) setPanel(now => (now === 'browser' ? '' : now))
    }
  }, [signIn])
  useEffect(() => {
    if (settings) shell?.tell({ do: 'theme', theme: settings.theme })
  }, [settings?.theme])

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
  // So does a panel on the right that opens over the chat. When one closes, the focus goes back to its button.
  const beside = useRef<HTMLElement>(null)
  const shown = view === 'chat' && panel
  useEffect(() => {
    if (!shown) return
    // The width as it is now, which a busy computer tells the app a moment later.
    if (innerWidth <= OVER && !over) {
      // Its ring is for those who opened it with the keyboard, not for a panel that opens by itself.
      const byButton = opener.current?.contains(document.activeElement)
      beside.current?.focus(byButton ? {} : { focusVisible: false })
    }
    return () => {
      const lost = document.activeElement === document.body
      if (lost) opener.current?.querySelector<HTMLElement>(`[data-panel=${shown}]`)?.focus()
    }
  }, [shown, over]) // not when the window gets smaller, because the user may be typing or choosing something
  const covers = !wide && !over && !!shown
  useEffect(() => {
    if (!covers) return
    const esc = (e: KeyboardEvent) => {
      const here = e.target === document.body || beside.current?.contains(e.target as Node)
      if (e.key === 'Escape' && here) setPanel('')
    }
    addEventListener('keydown', esc)
    return () => removeEventListener('keydown', esc)
  }, [covers])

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
        <Wizard state={state} reload={reload} making={making} effects={effects} />
        <Questions />
      </>
    )

  const project = state.projects.find(p => p.id === projectId)
  const activeProject = project?.id ?? ''
  const tuckAway = () => narrow && setSidebar(false)
  const go = (v: View) => {
    setView(v)
    setEntering(false)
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
    shell?.tell({ do: 'drop', chat: '' })
    setPanel(now => (now === 'browser' || innerWidth <= OVER ? '' : now))
    setError('')
    go('chat')
  }
  const openChat = async (id: string, place?: Goal) => {
    const mine = chat.leave(id)
    if (innerWidth <= OVER) setPanel('') // it would hide the chat
    setError('')
    setGoal(null)
    go('chat')
    try {
      // What was found can be in a version that is not shown now.
      if (place) await api(`chats/${id}/show`, { message: place.message }).catch(fail)
      const r = mine === chat.visit.current && (await chat.load(id))
      if (!r) return
      setChoice({ mode: r.chat.mode })
      setProjectId(r.chat.projectId)
      if (place) setGoal(place)
    } catch (e) {
      fail(e)
    }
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
      if (mine === chat.visit.current) {
        setEntering(!chat.chatId)
        await chat.load(r.chatId)
      }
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
    const body = `"${c.title}" will be gone for good. What the AI did in it stays in the list under Activity, where you can clear it.`
    if (!(await ask({ title: 'Delete this chat?', body, action: 'Delete chat', danger: true }))) return
    if (c.id === chat.chatId) chat.leave()
    api(`chats/${c.id}`, {}, 'DELETE').then(reload, fail)
  }
  const removeProject = async (p: Project) => {
    const body = `"${p.name}" leaves this app and its chats are deleted. The folder and its files stay as they are, and so does the list under Activity.`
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

  const composer = (start: boolean) => (
    <Composer
      start={start}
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
          {composer(true)}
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
  const turns = turnsOf({
    ...{ state, choice, chat, stay },
    onStart: () => setError(''),
    onDone: reload,
    onError: fail,
  })
  const conversation = () => (
    <>
      <div className="scroll" ref={scroller} onScroll={onScroll}>
        <UndoProvider
          chat={chat.chatId}
          // A short reply can be over before it was ever seen as busy, but it is always a new message.
          tick={`${chat.busy} ${ended} ${chat.messages.at(-1)?.id}`}
          onChange={countUndone}
        >
          <Thread
            messages={chat.messages}
            live={chat.live}
            runId={chat.runId}
            details={settings.verbose}
            onAnimate={animate}
            turns={turns}
          />
        </UndoProvider>
      </div>
      <div className="dock">{composer(false)}</div>
      {entering && look.Enter && <look.Enter onDone={() => setEntering(false)} />}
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
              void openChat(id)
            }}
          />
        )
      case 'connections':
        return <ConnectionsPage state={state} reload={reload} />
      case 'activity':
        return <ActivityPage onChat={openChat} />
      case 'settings':
        return <SettingsPage state={state} status={status} effects={effects} reload={reload} onQuit={quit} />
      case 'chat':
        return chat.chatId ? conversation() : home()
    }
  }

  const inChat = view === 'chat'
  const toggle = (p: PanelName) => {
    if (panel) shut.current[panel] = chat.runId // also when the other one takes its place
    if (panel !== p) shut.current[p] = ''
    setPanel(panel === p ? '' : p)
  }
  const toolbar = inChat || !sidebar || over || status?.desktop
  const whole = look.reach === 'window'
  const scenery = (
    <look.Scenery
      mode={choice.mode}
      place={!inChat ? 'page' : chat.chatId ? 'chat' : 'home'}
      phase={question ? 'waiting' : chat.busy ? 'working' : 'rest'}
      making={making}
      share={made?.share}
      effects={effects}
    />
  )
  return (
    <div className="app" data-mode={whole ? choice.mode : undefined}>
      {whole && scenery}
      {sidebar && (
        <Sidebar
          ref={side}
          state={state}
          status={status}
          view={view}
          chatId={chat.chatId}
          project={project}
          find={find}
          onFind={setFind}
          onView={go}
          onHide={() => setSidebar(false)}
          onNewChat={newChat}
          onChat={openChat}
          onDeleteChat={deleteChat}
          onRenameChat={(id, title) => api(`chats/${id}/title`, { title }).then(reload, fail)}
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
      <main className="main" data-mode={!whole && inChat ? choice.mode : undefined} inert={over}>
        {!whole && scenery}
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
                {canBrowse && (
                  <Button
                    look="ghost"
                    icon="globe"
                    data-panel="browser"
                    aria-pressed={panel === 'browser'}
                    onClick={() => toggle('browser')}
                  >
                    Browser
                    {browsing && panel !== 'browser' && (
                      <i className="dot live" data-mode="agent" title="The AI is using a page" />
                    )}
                  </Button>
                )}
                <Button
                  look="ghost"
                  icon="panel"
                  data-panel="files"
                  aria-pressed={panel === 'files'}
                  onClick={() => toggle('files')}
                >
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
      {panel === 'files' && inChat && (
        <FilesPanel
          key={activeProject}
          ref={beside}
          project={activeProject}
          previewKey={state.previewKey}
          folder={project?.folder ?? state.workspace}
          tick={`${chat.busy} ${chat.live?.length ?? 0} ${undone}`}
          onClose={() => toggle('files')}
        />
      )}
      {panel === 'browser' && canBrowse && inChat && (
        <BrowserPanel
          ref={beside}
          chat={chat.chatId}
          busy={browsing || signIn}
          question={question}
          runId={chat.runId}
          over={!wide}
          onClose={() => toggle('browser')}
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
