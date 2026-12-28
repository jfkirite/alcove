// The Browser panel: the agent's own browser, inside the app window. The server asks for what the agent does, over the
// private channel it was started with. The interface says where the panel is and which button the user pressed.
const { Menu, WebContentsView, app, ipcMain, nativeTheme, session } = require('electron')
const path = require('node:path')
const without = require('./page-preload.cjs')

/** Pages that are kept ready at the same time. Each one needs memory. */
const MOST_PAGES = 5
const wait = ms => new Promise(r => setTimeout(r, ms))
const SLOW = 'The page does not answer. Open it again, or try another one.'
const within = (ms, work, why = SLOW) => {
  let timer
  const late = new Promise((_, no) => {
    timer = setTimeout(() => no(new Error(why)), ms)
  })
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}
/** Otherwise a word list for spelling is fetched from Google at the first start, straight and not through the guard proxy. */
const noSpelling = s => {
  s.setSpellCheckerLanguages([])
  s.setSpellCheckerEnabled(false)
}
/** No proxy is there, so nothing gets out. */
const NOWHERE = 'http://127.0.0.1:1'
const isWeb = url => /^https?:$/.test(URL.parse(url)?.protocol ?? '')
/** Why a page did not open, in words that help. */
function failure(code, name, url) {
  const host = URL.parse(url)?.host || 'This page'
  if (code <= -200 && code > -300)
    return `${host} can't prove that it is the real site, because its certificate is not valid. The page was not opened.`
  if (code === -130) return 'The part of the app that guards the internet has stopped. Quit the app and open it again.'
  if (code === -111)
    return `${host} can't be reached. Check the address and your internet connection. Pages on this computer or your home network can't be opened here.`
  return `${host} can't be opened (${name}).`
}

/** `make` gives the app window, and makes one that stays hidden if there is none. `now` only gives it if it is there. */
module.exports = function browserPanel({ service, make, now, origin }) {
  const { CHANGED, NO_ENTER, UNCHECKED, addressFor, pageTools, plain } = require(
    path.join(service, 'server', 'page.ts'),
  )
  /** Each chat has a page of its own, so chats never mix pages. The start screen is the chat ''. */
  const pages = new Map()
  let ses = null, // without it there is no page, and it is only there once everything goes through the guard proxy
    guard = null,
    shown = { chat: '', box: null },
    seq = 0,
    soon = null,
    lost = null // the chat whose page had the keyboard and went away

  // What pages may do -----------------------------------------------------
  async function start({ proxyPort }) {
    if (!Number.isInteger(proxyPort)) throw new Error('There is no guard proxy.')
    const s = session.fromPartition('persist:browser')
    noSpelling(s)
    s.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, 'page-preload.cjs') })
    s.setPermissionRequestHandler((_w, _what, answer) => answer(false))
    s.setPermissionCheckHandler(() => false)
    s.setDevicePermissionHandler(() => false)
    s.setDisplayMediaRequestHandler((_q, answer) => answer(null))
    // Without the name of this app and of Electron, which some sites turn away.
    s.setUserAgent(s.getUserAgent().replace(/ (?!AppleWebKit|Chrome|Safari)[^ /()]+\/[\d.]+/g, ''))
    s.on('will-download', (e, item, wc) => {
      e.preventDefault()
      const t = [...pages.values()].flatMap(p => p.tabs).find(x => x.wc === wc)
      if (!t) return
      note(t, `The file "${item.getFilename()}" was not downloaded. This browser can't save files.`)
      t.file = true
    })
    // Addresses on this computer go through the guard proxy too, which refuses them. If it is gone, nothing opens at all.
    const rules = { mode: 'fixed_servers', proxyRules: `http://127.0.0.1:${proxyPort}` }
    guard = { ...rules, proxyBypassRules: '<-loopback>' }
    await s.setProxy(guard)
    // Names are only looked up by the guard proxy as well. A page can ask for one without opening it, and that would go
    // past the proxy, so the lookup of the window itself leads nowhere. The web pages in the Files panel use it too.
    app.configureHostResolver({ secureDnsMode: 'secure', secureDnsServers: ['https://127.0.0.1:1/dns-query'] })
    await session.defaultSession.setProxy(rules)
    await s.closeAllConnections()
    ses = s
  }
  const rules = () => ({
    session: ses,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInSubFrames: true, // only means that the script above also runs in frames
    webviewTag: false,
    spellcheck: false,
    navigateOnDragDrop: false,
    focusOnNavigation: false, // the user may be typing in the chat
    disableDialogs: true, // a message of a page must not lock the app
    autoplayPolicy: 'document-user-activation-required',
  })

  // Pages -----------------------------------------------------------------
  const top = p => p?.tabs.at(-1)
  function pageOf(chat) {
    if (typeof chat !== 'string') throw new Error('Unknown chat.')
    if (!pages.has(chat))
      pages.set(chat, { chat, tabs: [], busy: 0, used: Date.now(), notice: '', problem: '', saved: null })
    return pages.get(chat)
  }
  const onScreen = p => p.chat === shown.chat && !!shown.box && !!now()?.isVisible() && !now().isMinimized()

  function note(t, text) {
    if (t.notes.length < 10) t.notes.push(text)
    t.page.notice = text
    news()
  }
  const say = what => now()?.webContents.send('browser', what)
  /** Lets the interface know how the page it shows is doing. */
  function news() {
    soon ??= setTimeout(() => {
      soon = null
      const p = pages.get(shown.chat),
        t = top(p)
      say({
        page: {
          chat: shown.chat,
          // Until there is something to see, the address that was asked for. A page can make it endless.
          url: plain(
            (t ? ((t.error || !t.here) && t.asked) || t.wc.getURL() : p?.saved?.entries[p.saved.index].url) || '',
          ).slice(0, 20_000),
          title: t?.wc.getTitle() || '',
          loading: !!(t?.next || t?.wc.isLoading()),
          back: !!t && (p.tabs.length > 1 || t.wc.navigationHistory.canGoBack()),
          forward: !!t?.here && t.wc.navigationHistory.canGoForward(),
          problem: t?.error || p?.problem || '',
          notice: p?.notice || '',
          here: !!t?.here && !t.error,
        },
      })
    }, 30)
  }
  /** Lays the page of the chat on screen over the empty box in the interface, and takes all others away. */
  function place() {
    const w = now()
    let seen = null
    for (const p of pages.values())
      for (const t of p.tabs) {
        const on = !!w && p.chat === shown.chat && !!shown.box && t === top(p) && t.here && !t.error
        if (on) t.view.setBounds(shown.box)
        if (on) seen = t
        t.wc.setAudioMuted(!on || !w.isVisible()) // no sound from something that can't be seen
        if (on === t.on) continue
        if (!on && t.wc.isFocused()) lost = p
        t.on = on
        t.view.setVisible(on)
      }
    // The keyboard must not stay in something that is gone. A page that a page opened gets it from that one.
    if (lost && w) (seen?.page === lost ? seen.wc : w.webContents).focus()
    lost = null
    news()
  }
  function remove(t) {
    t.page.tabs = t.page.tabs.filter(x => x !== t)
    if (!t.wc.isDestroyed() && t.wc.isFocused()) lost = t.page
    now()?.contentView.removeChildView(t.view)
    if (!t.wc.isDestroyed()) t.wc.close()
  }
  function drop({ chat }) {
    const p = pages.get(chat)
    pages.delete(chat)
    for (const t of p?.tabs ?? []) remove(t)
    place()
  }
  /** Gives back the memory of a page. It opens again at the same address when somebody needs it. */
  function release(p) {
    const t = top(p)
    if (!t) return
    // Only addresses are kept, so a form that was sent is never sent again.
    const h = t.wc.navigationHistory,
      all = h.getAllEntries().map(({ url, title }) => ({ url, title })),
      at = all[h.getActiveIndex()],
      entries = all.filter(e => isWeb(e.url))
    p.saved = at && entries.includes(at) ? { entries, index: entries.indexOf(at) } : null
    for (const x of p.tabs) remove(x)
    place()
  }
  function rest({ idleMs, keep }) {
    for (const p of pages.values())
      if (!p.busy && !onScreen(p) && !keep.includes(p.chat) && Date.now() - p.used >= idleMs) release(p)
  }
  /** The page to go on with. One that froze is thrown away. */
  function usable(p) {
    const t = top(p)
    if (t && !t.frozen) return t
    if (t) remove(t)
    return addTab(p)
  }
  function makeRoom(but) {
    const idle = [...pages.values()].filter(p => p !== but && p.tabs.length && !p.busy && !onScreen(p))
    for (const p of idle.sort((a, b) => a.used - b.used).slice(0, -MOST_PAGES)) release(p)
  }
  function wake(p) {
    if (p.tabs.length || !p.saved || !ses) return top(p)
    const { entries, index } = p.saved,
      t = addTab(p, null, entries)
    p.saved = null
    t.asked = entries[index].url
    t.arriving = arrive(t, () => once(t, () => t.wc.navigationHistory.goToIndex(index + 1)))
    t.arriving.catch(() => {})
    return t
  }

  /** Does this as soon as the page has its limits. When more is asked for until then, only the last counts. */
  function once(t, go) {
    if (t.set) go()
    else t.next = go
  }
  const EMPTY = 'about:blank'
  /** `options`: a page opened it. `past`: where it was before. */
  function addTab(page, options, past = []) {
    if (!ses) throw new Error('The browser is not ready yet. Try again in a moment.')
    makeRoom(page)
    const view = new WebContentsView({ ...options, webPreferences: { ...options?.webPreferences, ...rules() } }),
      wc = view.webContents
    // `here`: it has something to show. `asked`: the address it was sent to last.
    const t = {
      id: ++seq,
      page,
      view,
      wc,
      notes: [],
      error: '',
      asked: '',
      arrive: null,
      arriving: null,
      here: !!options,
      on: false,
      began: false,
      came: false,
      set: !!options,
      next: null,
    }
    wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
    wc.setAudioMuted(true)
    view.setVisible(false)
    view.setBounds(shown.box ?? { x: 0, y: 0, width: 1000, height: 800 })
    if (!options) make().contentView.addChildView(view)
    page.tabs.push(t)

    // A page always comes from the web. Only parts of it may be made by the page itself.
    const allowed = e => isWeb(e.url) || (!e.isMainFrame && /^(about|blob|data):/.test(e.url))
    wc.on('will-frame-navigate', e => allowed(e) || e.preventDefault())
    wc.on('will-redirect', e => allowed(e) || e.preventDefault())
    wc.setWindowOpenHandler(({ url }) => {
      if (url && url !== 'about:blank' && !isWeb(url)) return { action: 'deny' }
      // One that lies below could otherwise cover the page in use, and take the keyboard from it.
      if (t !== top(page)) {
        note(t, 'The page tried to open too many windows. The last one was stopped.')
        return { action: 'deny' }
      }
      const createWindow = o => {
        const next = addTab(page, o)
        if (page.tabs.length > 5) remove(page.tabs[0]) // the oldest makes room, so links go on working
        // Chromium gives it the keyboard right after this, which only fails while it is not a part of the window yet.
        setImmediate(() => {
          if (next.wc.isDestroyed()) return
          make().contentView.addChildView(next.view)
          place()
        })
        return next.wc
      }
      const overrideBrowserWindowOptions = { webPreferences: rules() }
      return { action: 'allow', outlivesOpener: true, overrideBrowserWindowOptions, createWindow }
    })
    wc.on('will-prevent-unload', e => e.preventDefault()) // no page can keep anybody from leaving it
    wc.on('select-client-certificate', (e, _url, _list, answer) => {
      e.preventDefault() // otherwise it sends the first one there is, which can name the user
      answer()
    })
    wc.on('select-bluetooth-device', (e, _list, answer) => {
      e.preventDefault()
      answer('')
    })
    wc.on('did-start-navigation', e => {
      if (!e.isMainFrame || e.url === EMPTY) return
      t.began = true
      if (e.isSameDocument) return
      t.error = page.problem = page.notice = ''
      t.asked = e.url
    })
    wc.on('did-navigate', (_e, url) => {
      if (url === EMPTY) return
      t.here = t.came = true
      forget()
      place()
    })
    /** The empty page at the start is no place to go back to. */
    const forget = () => {
      const h = wc.navigationHistory
      if (h.getActiveIndex() > 0 && h.getEntryAtIndex(0).url === EMPTY) h.removeEntryAtIndex(0)
    }
    // The page before may still report something, which says nothing about the one that is awaited.
    wc.on('dom-ready', () => t.came && t.arrive?.ok())
    wc.on('did-stop-loading', () => t.began && !wc.isLoading() && t.arrive?.ok())
    wc.on('did-fail-load', (_e, code, name, url, main) => {
      if (main && code !== -3) broken(failure(code, name, url)) // -3: another page or a file came instead
    })
    wc.on('render-process-gone', (_e, d) => d.reason === 'clean-exit' || broken('This page stopped working.'))
    const broken = why => {
      if (!wc.isDestroyed()) forget()
      t.error = why
      t.arrive?.no(new Error(why))
      place()
    }
    for (const e of ['did-navigate-in-page', 'did-start-loading', 'did-stop-loading', 'page-title-updated'])
      wc.on(e, () => news())
    wc.on('destroyed', () => {
      if (!page.tabs.includes(t)) return
      remove(t)
      place()
    })
    wc.on('before-input-event', (e, k) => {
      const use =
        k.type === 'keyDown' && keys[`${k.control ? 'ctrl+' : ''}${k.alt ? 'alt+' : ''}${k.key.toLowerCase()}`]
      if (!use) return
      e.preventDefault()
      use(page)
    })
    wc.on('context-menu', (_e, m) => {
      if (!m.isEditable && !m.selectionText) return
      const can = m.editFlags
      const items = [
        { role: 'cut', enabled: can.canCut, visible: m.isEditable },
        { role: 'copy', enabled: can.canCopy },
        { role: 'paste', enabled: can.canPaste, visible: m.isEditable },
      ]
      Menu.buildFromTemplate(items).popup({ window: make() })
    })
    const d = wc.debugger
    d.attach('1.3')
    d.on('message', (_e, what, p) => {
      if (what === 'Page.javascriptDialogOpening' && p.type !== 'beforeunload')
        note(t, `The page showed the message "${p.message.slice(0, 300)}". It was closed without a yes.`)
      if (what === 'Page.fileChooserOpened') note(t, 'The page asked for a file. Only the user can choose one.')
    })
    // Limits that are sent to a page on its way come after its first scripts. So a new one starts empty and gets them there.
    if (!options) {
      const entries = [EMPTY, ...past.map(e => e.url)].map((url, i) => ({ url, title: past[i - 1]?.title ?? '' }))
      wc.navigationHistory.restore({ entries, index: 0 }).catch(() => {})
    }
    const limits = [
      ['Page.enable'],
      ['Emulation.setFocusEmulationEnabled', { enabled: true }], // it works the same whether or not the user is in it
      ['Page.addScriptToEvaluateOnNewDocument', { source: `(${without})()`, runImmediately: true }],
    ].map(([what, how]) => d.sendCommand(what, how).catch(() => {}))
    Promise.all(limits).then(() => {
      if (wc.isDestroyed()) return
      const go = t.next
      Object.assign(t, { set: true, next: null })
      go?.()
    })
    return t
  }

  // What the user does ----------------------------------------------------
  function back(p) {
    const t = top(p),
      h = t?.wc.navigationHistory
    if (h?.canGoBack()) move(t, () => h.goBack())
    else if (p?.tabs.length > 1) {
      remove(t) // back to the page that opened this one
      place()
    }
  }
  /** Ends what is loading, but not the empty page at the start, which the limits need. */
  function halt(t) {
    if (t?.set) t.wc.stop()
    else if (t) t.next = null
  }
  /** Goes on to another page. One that froze holds up whatever comes after it, so a new one takes its place. */
  function move(t, go) {
    const sign = alive(t)
    go()
    sign.catch(() => {
      if (!t.frozen || top(t.page) !== t) return
      t.arrive?.no(new Error(SLOW))
      remove(t)
      const next = addTab(t.page)
      next.asked = t.asked
      once(next, () => next.wc.loadURL(next.asked).catch(() => {}))
      place()
    })
  }
  function send(t, url) {
    t.asked = url
    move(t, () => once(t, () => t.wc.loadURL(url).catch(() => {}))) // what goes wrong is shown through its events
  }
  const intoApp = () => now()?.webContents.focus()
  const buttons = {
    place({ chat, box }) {
      const old = pages.get(shown.chat)
      if (old) old.used = Date.now()
      const zoom = now().webContents.getZoomFactor(),
        side = n => Math.max(0, Math.round(Number(n) * zoom)) || 0
      shown = {
        chat: String(chat),
        box: box && { x: side(box.x), y: side(box.y), width: side(box.width), height: side(box.height) },
      }
      const p = pages.get(shown.chat)
      if (p) {
        p.used = Date.now()
        if (shown.box) wake(p)
      }
      place()
    },
    go({ chat, text }) {
      const p = pageOf(chat)
      try {
        const url = addressFor(String(text)),
          t = usable(p)
        p.saved = null
        p.problem = ''
        send(t, url)
      } catch (e) {
        p.problem = e.message
        if (top(p)) p.notice = e.message // the page that is open stays
      }
      news()
    },
    back: q => back(pages.get(q.chat)),
    forward(q) {
      const t = top(pages.get(q.chat))
      if (t) move(t, () => t.wc.navigationHistory.goForward())
    },
    reload(q) {
      const t = top(pages.get(q.chat))
      if (!t) return
      if ((t.error || !t.here) && t.asked) return send(t, t.asked)
      move(t, () => {
        t.wc.reload()
        // The result of a form does not load again, because that would send the form again. Only its address is opened.
        if (!t.wc.isLoading()) t.wc.loadURL(t.wc.getURL()).catch(() => {})
      })
    },
    stop(q) {
      halt(top(pages.get(q.chat)))
      news()
    },
    seen(q) {
      if (pages.has(q.chat)) pages.get(q.chat).notice = ''
      news()
    },
    focus: () =>
      [...pages.values()]
        .flatMap(p => p.tabs)
        .find(t => t.on)
        ?.wc.focus(),
    drop,
    theme: ({ theme }) => {
      if (['system', 'light', 'dark'].includes(theme)) nativeTheme.themeSource = theme
    },
  }
  const keys = {
    f6: intoApp,
    'ctrl+l'() {
      intoApp()
      say({ address: true })
    },
    f5: p => buttons.reload(p),
    'ctrl+r': p => buttons.reload(p),
    'alt+arrowleft': back,
    'alt+arrowright': p => buttons.forward(p),
  }
  ipcMain.on('browser', (e, q) => {
    const w = now(),
      from = e.senderFrame
    if (!w || e.sender !== w.webContents || from !== w.webContents.mainFrame || from.origin !== origin()) return
    if (Object.hasOwn(buttons, q?.do)) buttons[q.do](q)
  })

  // What the agent does ---------------------------------------------------
  const cdp = (t, what, how) =>
    within(8000, t.wc.debugger.sendCommand(what, how)).then(
      answer => {
        t.frozen = false
        return answer
      },
      e => {
        if (e.message === SLOW) t.frozen = true
        throw e
      },
    )
  /** Fails when the page froze. It is asked before the next one is on its way, because nothing answers after that. */
  async function alive(t) {
    halt(t)
    if (!t.here || t.error) return
    const ask = () => cdp(t, 'Runtime.evaluate', { expression: '1' })
    // It fails at once when the next page is about to come in, which a frozen one never lets happen. So ask again then.
    await ask().catch(e => {
      if (e.message === SLOW) throw e
      return ask()
    })
  }
  const worldName = 'alcove',
    tools = `(globalThis.alcove ??= Object.assign((${pageTools})(), { held: new Map() }))`
  /** The page itself first, then the frames in it, without those that Chromium keeps apart. */
  async function framesOf(t) {
    const all = ({ frame, childFrames = [] }) => [frame.id, ...childFrames.flatMap(all)]
    return all((await cdp(t, 'Page.getFrameTree')).frameTree)
  }
  /** Runs one of the page tools in a world of their own, where the scripts of the page can't reach or change them. */
  const run = async (t, job, ...args) => (await evaluate(t, job, args, true)).value
  async function evaluate(t, job, args, returnByValue, frame) {
    const frameId = frame ?? (await framesOf(t))[0],
      { executionContextId } = await cdp(t, 'Page.createIsolatedWorld', { frameId, worldName })
    const changing = () => new Error('The page is just changing. Call browser_read and try again.')
    const r = await cdp(t, 'Runtime.callFunctionOn', {
      executionContextId,
      functionDeclaration: `function (...a) { return (${job})(${tools}, ...a) }`,
      arguments: args.map(value => ({ value })),
      returnByValue,
      awaitPromise: true,
    }).catch(e => {
      throw e.message === SLOW ? e : changing()
    })
    if (r.exceptionDetails) throw changing()
    return r.result
  }
  async function unmark(p) {
    for (const t of p?.tabs ?? []) {
      if (!t.marked) continue
      t.marked = false
      for (const what of ['Overlay.disable', 'DOM.disable']) await cdp(t, what).catch(() => {})
    }
  }
  /** Shows the user which control the question is about. The page can neither see nor change this mark. */
  async function mark(t, key) {
    const { objectId } = await evaluate(
      t,
      (x, k) => {
        const e = x.held.get(k)
        e.scrollIntoView({ block: 'center', behavior: 'instant' })
        return e
      },
      [key],
      false,
    )
    const fill = { r: 255, g: 170, b: 0, a: 0.25 },
      highlightConfig = { contentColor: fill, paddingColor: fill, borderColor: { r: 200, g: 90, b: 0, a: 1 } }
    t.marked = true
    for (const what of ['DOM.enable', 'Overlay.enable']) await cdp(t, what)
    await cdp(t, 'Overlay.highlightNode', { objectId, highlightConfig })
  }
  const arrive = (t, begin) =>
    within(
      40_000,
      new Promise((ok, no) => {
        t.arrive = { ok, no }
        t.began = t.came = false
        begin()
      }),
      'The page took too long to open.',
    ).finally(() => {
      t.arrive = null
    })
  /** Waits until the page is there and has stopped changing for a moment. */
  async function settle(t, most) {
    const end = Date.now() + most
    for (let still = true; still && !t.wc.isDestroyed();) {
      while (!t.wc.isDestroyed() && t.wc.isLoading() && Date.now() < end) await wait(50)
      still = false
      // It fails when another page comes in the meantime, which is then waited for in the same way.
      await run(t, (x, ms) => x.quiet(ms), 2500).catch(() => (still = !t.frozen && Date.now() < end))
    }
  }
  async function follow(t) {
    await wait(150) // a press can start to open a page
    await settle(t, 8000)
    const next = top(t.page)
    if (next && next !== t) await settle(next, 8000)
  }
  async function work({ chat }, job) {
    const p = pageOf(chat),
      awake = on => p.tabs.forEach(t => t.wc.isDestroyed() || t.wc.setBackgroundThrottling(!on))
    p.busy++
    p.halt = false
    awake(true) // it also works while the window is closed
    try {
      await unmark(p)
      return await job(p, () => awake(true))
    } finally {
      p.busy--
      p.used = Date.now()
      if (!p.busy) awake(false)
    }
  }
  /** The open page of a chat. One whose memory was given back opens again first. */
  async function current(p, awake) {
    const t = wake(p)
    if (!t) throw new Error('No page is open in this chat. Open one with browser_open first.')
    awake()
    const { arriving } = t
    t.arriving = null
    if (arriving) await arriving.then(() => settle(t, 4000))
    if (t.error) throw new Error(t.error)
    return t
  }
  /** Called right before anything is pressed or typed: the user may have stopped the reply in the meantime. */
  const goOn = p => {
    if (p.halt) throw new Error('Stopped.')
  }
  /** The control the user was asked about, if it still is what they were shown. */
  async function same(t, { ref, label, link, secret, url }) {
    const still = (x, key) => {
      const e = x.held.get(key)
      return e?.isConnected ? x.describe(e) : null
    }
    const d = t.id === ref.tab && plain(t.wc.getURL()) === url && (await run(t, still, ref.key).catch(() => null))
    if (!d || d.label !== label || d.link !== link || d.secret !== secret) throw new Error(CHANGED)
    return ref.key
  }
  /** For a while after a press of the agent, the page can't open a window to choose a file. */
  async function noChooser(t) {
    clearTimeout(t.chooser)
    await cdp(t, 'Page.setInterceptFileChooserDialog', { enabled: true })
    t.chooser = setTimeout(() => {
      if (!t.wc.isDestroyed()) cdp(t, 'Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {})
    }, 6000)
  }
  async function press(t, key, code, text) {
    const what = { key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code }
    await cdp(t, 'Input.dispatchKeyEvent', { ...what, type: 'keyDown', text })
    await cdp(t, 'Input.dispatchKeyEvent', { ...what, type: 'keyUp' })
  }
  /** Types into this control and nowhere else, also when the page moves the keyboard or another page comes meanwhile. */
  async function into(t, key, why, type) {
    const source = `${tools}.shut()`,
      { identifier } = await cdp(t, 'Page.addScriptToEvaluateOnNewDocument', { source, worldName })
    const inFrames = async job => {
      const [, ...inner] = await framesOf(t)
      await Promise.all(inner.map(f => evaluate(t, job, [], true, f).catch(() => {}))) // one can go away meanwhile
    }
    try {
      await inFrames(x => x.shut())
      await run(t, (x, k) => x.hold(x.held.get(k)), key)
      goOn(t.page)
      // Nothing is shut in a frame of another website. This is asked at the moment of the press, so there is no gap.
      if (t.wc.focusedFrame && t.wc.focusedFrame !== t.wc.mainFrame) throw new Error(why)
      await type()
      // It says null when what was typed has opened another page.
      if ((await run(t, x => x.landed()).catch(() => null)) === false) throw new Error(why)
    } finally {
      await cdp(t, 'Page.removeScriptToEvaluateOnNewDocument', { identifier }).catch(() => {})
      await run(t, x => x.unguard()).catch(() => {})
      await inFrames(x => x.unguard()).catch(() => {})
    }
  }

  const requests = {
    start,
    rest,
    drop,
    /** The question about a control is answered. */
    unmark: q => unmark(pages.get(q.chat)),
    adopt({ chat }) {
      const p = pages.get('')
      if (!p) return
      pages.delete('')
      p.chat = chat
      pages.set(chat, p)
      if (shown.chat === '') shown.chat = chat
      place()
    },
    open: q =>
      work(q, async (p, awake) => {
        if (top(p)) await alive(top(p)).catch(() => {})
        const t = usable(p)
        awake()
        p.saved = null
        t.file = false
        await arrive(t, () => {
          t.asked = q.url
          once(t, () =>
            t.wc.loadURL(q.url).then(
              () => t.arrive?.ok(),
              () => {}, // what goes wrong is told through its events
            ),
          )
          news()
        })
        await settle(t, 4000)
        if (t.file) throw new Error("That address is a file to download, not a page. This browser can't save files.")
      }),
    read: q =>
      work(q, async (p, awake) => {
        const t = await current(p, awake),
          notes = p.tabs.flatMap(x => x.notes.splice(0))
        return { ...(await run(t, x => x.number())), url: plain(t.wc.getURL()), notes }
      }),
    find: q =>
      work(q, async (p, awake) => {
        const t = await current(p, awake)
        const found = await run(
          t,
          (x, n) => {
            const e = x.get(n),
              key = String(Math.random())
            if (e) x.held.set(key, e)
            return e && { ...x.describe(e), key }
          },
          q.n,
        )
        if (!found) return null
        const { key, ...about } = found
        await mark(t, key).catch(() => {}) // only a help for the eye
        return { ...about, url: plain(t.wc.getURL()), ref: { tab: t.id, key } }
      }),
    click: q =>
      work(q, async (p, awake) => {
        const t = await current(p, awake),
          key = await same(t, q.target)
        if (await run(t, (x, k) => x.held.get(k).tagName === 'SELECT', key))
          throw new Error('This is a list. Use browser_type with the words of the choice instead.')
        const covered = new Error('Something on the page lies over this control. Close that first, then try again.')
        const spot = await run(t, (x, k) => x.aim(x.held.get(k)), key)
        if (!spot) throw covered
        await noChooser(t)
        await run(t, (x, k, label, link) => x.guard(x.held.get(k), label, link), key, q.target.label, q.target.link)
        const zoom = t.wc.getZoomFactor(),
          at = { x: spot.x * zoom, y: spot.y * zoom, button: 'left', clickCount: 1 }
        try {
          await cdp(t, 'Input.dispatchMouseEvent', { ...at, type: 'mouseMoved', button: 'none' })
          // The page can react to the pointer, so look again. What comes even later is caught by the guard.
          if (!(await run(t, (x, k, { x: a, y: b }) => x.under(x.held.get(k), a, b), key, spot))) throw covered
          goOn(p)
          await cdp(t, 'Input.dispatchMouseEvent', { ...at, type: 'mousePressed' })
          // It says null once the press has opened another page.
          const landed = await run(t, x => x.landed()).catch(() => null)
          // The press is only a click when it is let go at the same place.
          if (landed === false) await cdp(t, 'Input.dispatchMouseEvent', { ...at, type: 'mouseReleased', x: -9, y: -9 })
          if (landed === false) throw new Error(CHANGED)
          await cdp(t, 'Input.dispatchMouseEvent', { ...at, type: 'mouseReleased' })
        } finally {
          await run(t, x => x.unguard()).catch(() => {})
        }
        await follow(t)
      }),
    type: q =>
      work(q, async (p, awake) => {
        const t = await current(p, awake),
          key = await same(t, q.target)
        goOn(p)
        const how = await run(t, (x, k, text) => x.prepare(x.held.get(k), text), key, q.text)
        if (how !== 'type' && how !== 'set') throw new Error(how)
        if (how === 'type')
          await into(t, key, CHANGED, () =>
            q.text ? cdp(t, 'Input.insertText', { text: q.text }) : press(t, 'Delete', 46),
          )
        if (q.enter) {
          await noChooser(t)
          await into(t, key, NO_ENTER, () => press(t, 'Enter', 13, '\r'))
        }
        await follow(t)
      }),
    picture: q =>
      work(q, async (p, awake) => {
        const t = await current(p, awake)
        if (await run(t, x => x.exposed())) return null
        // Shops often have the field for the card in a frame of another site, which has to be asked by itself.
        const [, ...inner] = t.wc.mainFrame.framesInSubtree,
          asked = inner.map(f => f.executeJavaScript(`(${pageTools})().exposed()`)),
          found = await within(8000, Promise.all(asked)).catch(() => {
            throw new Error(UNCHECKED)
          })
        if (found.includes(true)) return null
        const image = await within(8000, t.wc.capturePage())
        if (image.isEmpty()) throw new Error('No picture could be taken. Use browser_read instead.')
        const small = image.getSize().width > 1280 ? image.resize({ width: 1280 }) : image
        return small.toJPEG(75).toString('base64')
      }),
    stop(q) {
      const p = pages.get(q.chat)
      if (!p) return
      p.halt = true
      halt(top(p))
    },
    async clear() {
      const s = ses,
        open = [...pages.values()].flatMap(p => p.tabs),
        closed = open.map(t => new Promise(ok => t.wc.once('destroyed', ok)))
      if (!s) return end()
      ses = null // nothing opens meanwhile
      try {
        // A page can still store and send something while it closes, and the answer would bring a cookie back. So it is
        // cut off from the internet first, and everything is wiped once it is gone.
        await s.setProxy({ ...guard, proxyRules: NOWHERE })
        end()
        await Promise.race([Promise.all(closed), wait(3000)])
        await s.closeAllConnections()
        await wait(300)
        await Promise.all([s.clearData(), s.clearStorageData(), s.clearAuthCache(), s.clearHostResolverCache()])
        await s.cookies.flushStore()
      } finally {
        await s.setProxy(guard)
        ses = s
      }
    },
  }
  function end() {
    for (const chat of [...pages.keys()]) drop({ chat })
  }

  return {
    noSpelling,
    end,
    /** Answers what the server asks over the private channel. */
    serve(server) {
      server.on('message', async q => {
        const answer = { id: q?.id }
        try {
          if (!Object.hasOwn(requests, q?.do)) throw new Error('Unknown request.')
          answer.value = await requests[q.do](q)
        } catch (e) {
          answer.error = e.message
        }
        if (server.connected) server.send(answer, () => {})
      })
    },
    /** Keeps the pages in step with the app window. */
    follow(w) {
      w.webContents.on('did-start-navigation', e => {
        if (!e.isMainFrame || e.isSameDocument) return
        shown = { ...shown, box: null } // the interface starts again and says where the page goes
        place()
      })
      for (const e of ['show', 'restore'])
        w.on(e, () => {
          const p = pages.get(shown.chat)
          if (p && shown.box) wake(p)
          place()
        })
      w.on('hide', place) // silences the page
      w.on('closed', end)
    },
  }
}
