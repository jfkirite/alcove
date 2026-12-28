// The app window and its icon by the clock. All the work happens in a separate local server process; this starts it, shows it and stops it.
const { app, BrowserWindow, Menu, Notification, Tray, dialog, nativeImage, session, shell } = require('electron')
const { execFileSync, spawn } = require('node:child_process')
const fs = require('node:fs')
const net = require('node:net')
const path = require('node:path')

const source = path.join(__dirname, '..'),
  packed = app.isPackaged,
  res = packed ? process.resourcesPath : source
const service = packed ? path.join(res, 'service') : source,
  node = packed ? path.join(res, 'node') : 'node'
const picture = name => (packed ? path.join(res, name) : path.join(source, 'assets', name))
const home =
  process.env.ALCOVE_HOME ||
  path.join(process.env.XDG_DATA_HOME || path.join(app.getPath('home'), '.local/share'), 'alcove')
const marker = path.join(process.env.ALCOVE_DATA || path.join(home, 'data'), 'run', 'link')
app.setPath('userData', path.join(home, 'window'))
let win = null,
  tray = null,
  server = null,
  link = '',
  quitting = false,
  name = 'Alcove'

const free = port =>
  new Promise(ok => {
    const s = net.createServer()
    s.once('error', () => ok(0))
    s.listen(port, '127.0.0.1', () => {
      const p = s.address().port
      s.close(() => ok(p))
    })
  })
const call = async (what, body) => {
  const u = new URL(link),
    r = await fetch(`${u.origin}/api/${what}`, {
      method: body ? 'POST' : 'GET',
      body: body && JSON.stringify(body),
      headers: { cookie: `alcove=${u.searchParams.get('key')}`, 'x-alcove': '1' },
      signal: AbortSignal.timeout(5000),
    })
  const j = await r.json()
  if (!r.ok) throw new Error(j.error)
  return j
}
/** The packaged file changes library paths for itself. Programs it starts must see the system's own. */
function cleanEnv() {
  const launch = process.env.APPIMAGE
    ? [process.env.APPIMAGE]
    : packed
      ? [process.execPath]
      : [path.join(source, 'start')]
  const env = { ...process.env, ALCOVE_HOME: home, ALCOVE_LAUNCH: JSON.stringify(launch) },
    mount = env.APPDIR
  for (const k of ['LD_LIBRARY_PATH', 'PATH', 'XDG_DATA_DIRS', 'GSETTINGS_SCHEMA_DIR', 'PERLLIB', 'QT_PLUGIN_PATH'])
    if (mount && env[k]) {
      env[k] = env[k]
        .split(':')
        .filter(p => p && !p.startsWith(mount))
        .join(':')
      if (!env[k]) delete env[k]
    }
  for (const k of ['APPDIR', 'APPIMAGE', 'ARGV0', 'OWD', 'ELECTRON_RUN_AS_NODE']) delete env[k]
  return env
}
async function start() {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 })
  // One may be running already, for example without a window. Use it instead of starting a second.
  try {
    link = fs.readFileSync(marker, 'utf8')
    await call('app')
    return
  } catch {
    link = ''
  }
  const port = (await free(7345)) || (await free(0)),
    log = path.join(home, 'server.log'),
    out = fs.openSync(log, 'w', 0o600)
  fs.rmSync(marker, { force: true })
  server = spawn(node, [path.join(service, 'server', 'index.ts')], {
    cwd: packed ? home : source,
    env: { ...cleanEnv(), ALCOVE_PORT: String(port) },
    stdio: ['ignore', out, out],
  })
  server.on('error', e => {
    server = null
    dialog.showErrorBox('The app could not start', e.message)
    app.quit()
  })
  server.on('exit', code => {
    server = null
    if (quitting) return
    if (code)
      dialog.showErrorBox('The app stopped', `Its background service ended (code ${code}). Details are in ${log}`)
    app.quit()
  })
  for (let i = 0; i < 300 && server; i++) {
    if (fs.existsSync(marker)) {
      link = fs.readFileSync(marker, 'utf8')
      return
    }
    await new Promise(r => setTimeout(r, 100))
  }
  throw new Error(`The app did not start. Details are in ${log}`)
}
function show() {
  if (win) {
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
    return
  }
  const origin = new URL(link).origin
  win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 380,
    minHeight: 480,
    show: false,
    title: name,
    autoHideMenuBar: true,
    backgroundColor: '#1b2321',
    icon: picture('icon.png'),
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
  })
  const outside = url => {
    try {
      if (['https:', 'http:'].includes(new URL(url).protocol) && new URL(url).origin !== origin)
        void shell.openExternal(url)
    } catch {
      /* not an address */
    }
  }
  win.webContents.setWindowOpenHandler(({ url }) => {
    outside(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (new URL(url).origin !== origin) {
      e.preventDefault()
      outside(url)
    }
  })
  win.on('close', e => {
    if (!quitting && tray && keepRunning()) {
      e.preventDefault()
      win.hide()
    }
  })
  win.once('ready-to-show', () => win.show())
  win.on('closed', () => {
    win = null
  })
  void win.loadURL(link)
}
let saved = null
/** The Download button saves straight to Downloads, beside earlier files and never over them. */
function download(event, item) {
  if (!item.getURL().startsWith(`${new URL(link).origin}/media/`)) return event.preventDefault()
  const dir = app.getPath('downloads')
  const { name: base, ext } = path.parse(path.basename(item.getFilename()))
  let to = path.join(dir, base + ext)
  try {
    fs.mkdirSync(dir, { recursive: true })
    for (let n = 2; ; n++) {
      try {
        fs.writeFileSync(to, '', { flag: 'wx' }) // takes the name at once, so two quick clicks get two files
        break
      } catch (e) {
        if (e.code !== 'EEXIST') throw e
        to = path.join(dir, `${base} (${n})${ext}`)
      }
    }
  } catch (e) {
    event.preventDefault()
    dialog.showErrorBox('The file could not be saved', e.message)
    return
  }
  item.setSavePath(to)
  item.once('done', (_e, state) => {
    if (state !== 'completed') {
      fs.rmSync(to, { force: true })
      dialog.showErrorBox('The file could not be saved', `The download of ${path.basename(to)} did not finish.`)
      return
    }
    saved = new Notification({
      title: `Saved to ${path.basename(dir)}`,
      body: path.basename(to),
      icon: picture('icon.png'),
    })
    saved.on('click', () => shell.showItemInFolder(to))
    saved.show()
  })
}
const keepRunning = () => {
  try {
    return (
      JSON.parse(fs.readFileSync(path.join(path.dirname(marker), '..', 'settings.json'), 'utf8')).closeToTray !== false
    )
  } catch {
    return true
  }
}
/** Some desktops, such as plain GNOME, have no place for icons. There, closing the window quits, so the app can't get lost. */
function canTray() {
  try {
    return /true/.test(
      execFileSync(
        'gdbus',
        [
          'call',
          '--session',
          '--dest',
          'org.freedesktop.DBus',
          '--object-path',
          '/org/freedesktop/DBus',
          '--method',
          'org.freedesktop.DBus.NameHasOwner',
          'org.kde.StatusNotifierWatcher',
        ],
        { timeout: 3000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
      ),
    )
  } catch {
    return false
  }
}
let shown = ''
async function menu() {
  if (!tray || quitting) return
  const a = await call('app').catch(() => null)
  if (!tray || quitting) return
  if (a) name = a.name
  const doing = !a
    ? 'Not responding'
    : a.waiting
      ? 'Waiting for you'
      : a.activity !== 'idle'
        ? 'Working'
        : a.loaded
          ? 'Ready, model loaded'
          : 'Ready, no model loaded'
  const now = JSON.stringify([name, doing, a?.on, a?.can])
  if (now === shown) return
  shown = now
  tray.setToolTip(`${name}: ${doing}`)
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: `Open ${name}`, click: show },
      { label: doing, enabled: false },
      { type: 'separator' },
      {
        label: 'Start when I log in',
        type: 'checkbox',
        checked: !!a?.on,
        enabled: !!a?.can,
        click: i =>
          void call('app/autostart', { on: i.checked })
            .catch(e => dialog.showErrorBox(name, e.message))
            .finally(() => {
              shown = ''
              return menu()
            }),
      },
      { type: 'separator' },
      { label: `Quit ${name}`, click: () => app.quit() },
    ]),
  )
}
if (!app.requestSingleInstanceLock({ file: process.env.APPIMAGE || '', version: app.getVersion() })) app.quit()
else {
  app.on('second-instance', (_e, _args, _dir, other) => {
    if (quitting) return
    if (link) show()
    const parts = v =>
      String(v || 0)
        .split('.')
        .map(Number)
    const [a, b] = [parts(other?.version), parts(app.getVersion())]
    const newer = other?.file && (a[0] - b[0] || a[1] - b[1] || a[2] - b[2]) > 0
    if (!newer) return
    const choice = dialog.showMessageBoxSync({
      message: `You opened a newer version of ${name}.`,
      detail: 'Quit this one, then open the new file again. It takes the place of the old version by itself.',
      buttons: ['Quit now', 'Later'],
      cancelId: 1,
    })
    if (choice === 0) app.quit()
  })
  app.whenReady().then(async () => {
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([{ role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' }]),
    )
    // Otherwise a word list for spelling is fetched from Google at the first start, and nothing should be without asking.
    session.defaultSession.setSpellCheckerLanguages([])
    session.defaultSession.setSpellCheckerEnabled(false)
    session.defaultSession.on('will-download', download)
    session.defaultSession.setPermissionRequestHandler((_w, what, answer) =>
      answer(what === 'clipboard-sanitized-write'),
    )
    try {
      await start()
    } catch (e) {
      if (!quitting) dialog.showErrorBox('The app could not start', String(e.message || e))
      app.quit()
      return
    }
    name = await call('app')
      .then(a => a.name)
      .catch(() => name)
    if (canTray()) {
      tray = new Tray(nativeImage.createFromPath(picture('tray.png')))
      tray.on('click', () => (win?.isVisible() && win.isFocused() ? win.hide() : show()))
      await menu()
      setInterval(menu, 5000)
    }
    if (!(tray && process.argv.includes('--hidden'))) show()
  })
  app.on('window-all-closed', () => {
    if (!tray || !keepRunning()) app.quit()
  })
  app.on('before-quit', () => {
    quitting = true
  })
  app.on('will-quit', e => {
    if (!server && !link) return
    e.preventDefault()
    tray?.destroy()
    tray = null
    const s = server,
      l = link
    link = ''
    if (!s) {
      link = l
      void call('app/quit', {})
        .catch(() => {})
        .finally(() => {
          link = ''
          app.quit()
        })
      return
    }
    server = null
    const t = setTimeout(() => s.kill('SIGKILL'), 12_000)
    s.once('exit', () => {
      clearTimeout(t)
      app.quit()
    })
    s.kill('SIGTERM')
  })
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => app.quit())
}
