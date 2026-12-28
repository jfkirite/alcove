// The local web server: signs the window in, answers the interface, and serves files and previews.
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import fs from 'node:fs'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import path from 'node:path'
import { pipeline } from 'node:stream'
import { again, show } from './again.ts'
import { clearActivity, listActivity, record, recordFiles, tidyActivity } from './activity.ts'
import { chatOrThrow, runFlow, runFor, runs, send, type Event } from './agent.ts'
import { autostart, refreshAutostart, setAutostart, setShortcuts } from './autostart.ts'
import { canAsk, forget, remembered } from './admin.ts'
import { clearBrowser, closeBrowser, dropPage } from './browser.ts'
import { setBrowserProxy } from './browser-chrome.ts'
import { adoptPage, panel, restPages, startPanel } from './browser-panel.ts'
import { DATA, ROOT, saveSettings, secretFile, settings } from './config.ts'
import * as db from './db.ts'
import { desktopActive, desktopOwner, onDesktopEnd, stopDesktop } from './desktop.ts'
import {
  autoModels,
  complete,
  engineState,
  gpuSettingsChanged,
  gpuInfo,
  listModels,
  modelFor,
  onFree,
  shutdownEngine,
  unloadAll,
  warmUp,
  type ChatMessage,
} from './engine.ts'
import { addAgent, harnesses, listAgents, removeAgent } from './harness.ts'
import { listDownloads, repoFiles, searchHub, startDownload, stopDownload } from './hub.ts'
import {
  chooseTools,
  closeMcp,
  completeSignIn,
  connectAll,
  listConnections,
  lookAtApi,
  mcpKey,
  removeConnection,
  saveConnection,
  serveMcp,
  setMcpProxy,
  signOut,
  startSignIn,
  toolsOf,
  type Shared,
} from './mcp.ts'
import { generate, howLong, listWorkflows, mediaFile, saveImage } from './media.ts'
import { startProxies } from './net.ts'
import { setSignInAddress, signInAddress } from './oauth.ts'
import {
  cancelAll,
  cancelInstall,
  getFeatures,
  getModel,
  install,
  loading,
  setPlace,
  setupState,
  tidyInstalls,
  tryOut,
  type PartId,
} from './setup.ts'
import { listInside, openInside, readInside } from './files.ts'
import { LOOKS } from './looks.ts'
import { endOutside } from './sandbox.ts'
import { hasEngine, installSystem } from './system.ts'
import { checkNew, listFolders, placeFor } from './projects.ts'
import { cloudModels, isCloud, listProviders, offeredModels, removeProvider, saveProvider } from './providers.ts'
import { readAll, search } from './search.ts'
import { deleteModel, listStored } from './stored.ts'
import { setLimits, setPrice, spending, tidySpending } from './spending.ts'
import { sockets } from './tools.ts'
import { webFetch, webSearch } from './web.ts'
import { mend, undo, undoIn } from './undo.ts'
import { forgetCopies, keptCopies } from './undo-store.ts'

const PORT = Number(process.env.ALCOVE_PORT ?? 7345),
  HOST = '127.0.0.1',
  ORIGIN = `http://${HOST}:${PORT}`
const DIST = process.env.ALCOVE_DIST ?? path.join(ROOT, 'dist')
const TOKEN = secretFile('session-key'),
  PREVIEW = randomBytes(24).toString('hex')
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.weba': 'audio/webm',
  '.glb': 'model/gltf-binary',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
}
const APP_CSP = `default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; frame-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`
const VIEW_CSP = `sandbox allow-scripts; default-src ${ORIGIN}/preview/ https: data: blob: 'unsafe-inline' 'unsafe-eval'; connect-src https:; form-action 'none'`

const json = (res: ServerResponse, v: unknown, code = 200) => {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  res.end(JSON.stringify(v ?? { ok: true }))
}
async function readBody(req: IncomingMessage, max = 30_000_000): Promise<Record<string, unknown>> {
  const c: Buffer[] = []
  let n = 0
  for await (const b of req) {
    n += (b as Buffer).length
    if (n > max) throw new Error('That is too large to send.')
    c.push(b as Buffer)
  }
  if (!n) return {}
  const v = JSON.parse(Buffer.concat(c).toString())
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('Unexpected request.')
  return v
}
function serve(req: IncomingMessage, res: ServerResponse, fd: number, name: string, headers: Record<string, string>) {
  const st = fs.fstatSync(fd),
    type = TYPES[path.extname(name).toLowerCase()] ?? 'text/plain; charset=utf-8'
  const h: Record<string, string | number> = {
    'content-type': type,
    'x-content-type-options': 'nosniff',
    'accept-ranges': 'bytes',
    ...headers,
  }
  const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '')
  let start = 0,
    end = st.size - 1
  if (m && Number(m[1]) < st.size && (!m[2] || Number(m[2]) >= Number(m[1]))) {
    start = Number(m[1])
    end = Math.min(m[2] ? Number(m[2]) : end, end)
    res.writeHead(206, { ...h, 'content-range': `bytes ${start}-${end}/${st.size}`, 'content-length': end - start + 1 })
  } else res.writeHead(200, { ...h, 'content-length': st.size })
  if (!st.size || end < start) {
    fs.closeSync(fd)
    res.end()
    return
  }
  pipeline(fs.createReadStream('', { fd, start, end }), res, () => {}) // the visitor leaving early is not an error
}
function file(req: IncomingMessage, res: ServerResponse, f: string, headers: Record<string, string>) {
  const fd = fs.openSync(f, 'r')
  if (!fs.fstatSync(fd).isFile()) {
    fs.closeSync(fd)
    throw new Error('That is not a file.')
  }
  serve(req, res, fd, f, headers)
}

const shared: Shared[] = [
  {
    name: 'ask_local_model',
    description: 'Ask the language model running on this computer. It has no tools and no memory of earlier questions.',
    inputSchema: { type: 'object', properties: { prompt: { type: 'string' } }, required: ['prompt'] },
    run: async (a, signal) =>
      (
        await complete({
          model: await modelFor('chat'),
          activity: 'chat',
          messages: [{ role: 'user', content: String(a.prompt) }],
          signal,
          say() {},
          onText() {},
          onThinking() {},
        })
      ).text,
  },
  {
    name: 'generate_image',
    description: 'Make a picture on this computer. Returns the file path.',
    inputSchema: {
      type: 'object',
      properties: { prompt: { type: 'string' }, width: { type: 'integer' }, height: { type: 'integer' } },
      required: ['prompt'],
    },
    run: async (a, s) => {
      const r = await generate('image', a, () => {}, s)
      return r.files.map(mediaFile).join('\n')
    },
  },
  {
    name: 'generate_video',
    description: 'Make a short video on this computer. Takes several minutes. Returns the file path.',
    inputSchema: {
      type: 'object',
      properties: { prompt: { type: 'string' }, seconds: { type: 'integer' } },
      required: ['prompt'],
    },
    run: async (a, s) => {
      const r = await generate('video', a, () => {}, s)
      return [...r.files.map(mediaFile), r.summary.replace(' The user can already see the result.', '')].join('\n')
    },
  },
  {
    name: 'web_search',
    description: 'Search open web sources.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    run: (a, signal) => webSearch(String(a.query), { signal }),
  },
  {
    name: 'web_fetch',
    description:
      'Read a public web page as text. A long page comes in parts, or only the places with the word in find.',
    inputSchema: {
      type: 'object',
      properties: { url: { type: 'string' }, part: { type: 'integer' }, find: { type: 'string' } },
      required: ['url'],
    },
    run: (a, signal) => webFetch(String(a.url), { signal, part: a.part, find: a.find }),
  },
]
/** What other programs have this app do is on the list of everything that was done too. */
const noted = shared.map(t => ({
  ...t,
  run: async (args: Record<string, unknown>, signal: AbortSignal) => {
    const who = { chatId: '', messageId: randomUUID(), agent: 'Another program', modelName: '' }
    const step = (state: 'running' | 'done' | 'failed') =>
      record(who, { type: 'tool', id: who.messageId, name: t.name, args, state })
    step('running')
    try {
      const r = await t.run(args, signal)
      step('done')
      return r
    } catch (e) {
      step('failed')
      throw e
    }
  },
}))

const MODES = ['chat', 'code', 'image', 'video', 'agent']
function readParts(b: Record<string, unknown>): db.Part[] {
  const text = String(b.text ?? '').trim(),
    images = (Array.isArray(b.images) ? b.images : []).slice(0, 4).map(i => ({
      type: 'image' as const,
      file: String(i).startsWith('data:') ? saveImage(String(i)) : path.basename(mediaFile(String(i))),
    }))
  if (!text && !images.length) throw new Error('Write a message first.')
  return [...images, ...(text ? [{ type: 'text' as const, text }] : [])]
}
const switches = (b: Record<string, unknown>) => ({ web: b.web !== false, desktop: b.desktop === true })
const pick = async (b: Record<string, unknown>, mode: string) =>
  listModels().some(m => m.id === b.model) || isCloud(String(b.model))
    ? String(b.model)
    : modelFor(mode, Array.isArray(b.images) && b.images.length > 0)
const oneLine = (text: string, most: number) => text.replace(/\s+/g, ' ').trim().slice(0, most)
const titleOf = (p: db.Part[]) => oneLine(p.map(x => (x.type === 'text' ? x.text : '')).find(Boolean) ?? 'Picture', 60)

type Handler = (b: Record<string, unknown>, id: string, q: URLSearchParams) => unknown
const api: Record<string, Handler> = {
  'GET state': async () => {
    const models = listModels()
    return {
      settings: settings(),
      chats: db.listChats(),
      models,
      auto: await autoModels(models),
      cloud: cloudModels(),
      harnesses: harnesses(),
      flows: db.listFlows(),
      projects: db.listProjects(),
      workspace: placeFor('').folder,
      previewKey: PREVIEW,
      /** Whether the app window has the Browser panel. */
      browser: panel.here(),
      workflows: { image: listWorkflows('image'), video: listWorkflows('video') },
    }
  },
  'GET status': async () => ({
    gpu: await gpuInfo(),
    engine: engineState(),
    downloads: listDownloads(),
    desktop: desktopActive(),
    /** Whether changes to the system can be made here, and whether the next one goes ahead without the password. */
    system: { can: canAsk(), open: remembered() },
    running: [...runs.values()].filter(r => !r.ended).map(r => ({ chatId: r.chatId, waiting: r.pending.size > 0 })),
  }),
  'POST settings': b => {
    const { gpuUse, idleMinutes } = settings(),
      s = saveSettings({ ...b, filesDir: settings().filesDir })
    if (s.gpuUse !== gpuUse || s.idleMinutes !== idleMinutes) gpuSettingsChanged(s.gpuUse !== gpuUse)
    if (s.systemAccess !== 'once' || s.fullAccess) forget()
    if (!s.fullAccess) endOutside()
    return s
  },
  'POST estimate': b =>
    howLong(b.mode === 'video' ? 'video' : 'image', { ...(b.size as object), image: b.image === true }),
  'POST warm': async b => ({
    started:
      settings().warmUp &&
      !harnesses().some(h => h.id === b.harness && h.cloud) &&
      warmUp(await pick(b, String(b.mode))),
  }),
  'GET app': () => {
    const e = engineState()
    return {
      ...autostart(),
      name: settings().appName,
      ground: ground(),
      activity: e.activity,
      loaded: !!e.loaded,
      waiting: [...runs.values()].some(r => !r.ended && r.pending.size > 0),
    }
  },
  'POST app/autostart': b => setAutostart(b.on === true),
  'POST app/quit': () => {
    setTimeout(() => void quit(), 150)
  },
  'GET setup': (_b, _i, q) => setupState(q.has('fresh')),
  'POST setup/install': b => install(String(b.part) as PartId),
  'POST setup/cancel': b => {
    cancelInstall(String(b.part))
  },
  'POST setup/model': b => getModel(String(b.id)),
  'POST setup/place': b => setPlace(String(b.folder ?? '')),
  'POST setup/features': b => getFeatures(Array.isArray(b.features) ? b.features.map(String) : []),
  'POST setup/shortcuts': b => setShortcuts({ menu: b.menu === true, desktop: b.desktop === true }),
  'POST setup/system': b => installSystem(String(b.id)),
  'POST access/forget': () => forget(),
  'POST setup/try': b => tryOut(String(b.what), AbortSignal.timeout(280_000)),
  'GET chats/:id': (_b, id) => {
    const chat = chatOrThrow(id),
      messages = db.getMessages(id)
    return { chat, messages, runId: runFor(id)?.id, versions: db.versionsOf(id, messages), how: db.howOf(id) }
  },
  'GET search': (_b, _i, q) => search(q.get('q') ?? ''),
  'POST chats/:id/title': (b, id) => {
    const title = oneLine(String(b.title ?? ''), 120)
    if (!title) throw new Error('Give the chat a name first.')
    db.renameChat(chatOrThrow(id).id, title)
    void readAll() // after a restart, a new name of the same length would not be noticed
  },
  'POST chats/:id/show': (b, id) => show(chatOrThrow(id), String(b.message)),
  'POST chats/:id/again': async (b, id) => {
    const run = await again(
      chatOrThrow(id),
      {
        message: String(b.message),
        parts: b.text === undefined ? undefined : readParts(b),
        picked: String(b.picked ?? ''),
        now: { model: String(b.model ?? ''), harness: String(b.harness || 'alcove'), size: b.size as object },
        switches: switches(b),
      },
      (model, mode, pictures) => pick({ model, images: pictures ? [model] : [] }, mode),
    )
    return { chatId: id, runId: run.id }
  },
  'DELETE chats/:id': (_b, id) => {
    runFor(id)?.ctl.abort()
    db.deleteChat(id)
    dropPage(id)
    void readAll() // its words leave the search too
  },
  'POST send': async b => {
    const mode = String(b.mode) as db.Mode
    if (!MODES.includes(mode)) throw new Error('Unknown mode.')
    const parts = readParts(b),
      chat = b.chatId
        ? chatOrThrow(String(b.chatId))
        : db.createChat(mode, titleOf(parts), placeFor(String(b.projectId ?? '')).id)
    if (!b.chatId) adoptPage(chat.id)
    const run = send(chat, parts, {
      mode,
      model: await pick(b, mode),
      switches: switches(b),
      harness: ['code', 'agent'].includes(mode) ? String(b.harness || 'alcove') : 'alcove',
      size: b.size as object,
    })
    return { chatId: chat.id, runId: run.id }
  },
  'POST flows/:id/run': async (b, id) => {
    const f = db.listFlows().find(x => x.id === id)
    if (!f) throw new Error('That flow no longer exists.')
    const p = readParts(b),
      c = db.createChat('agent', `${f.name}: ${titleOf(p)}`.slice(0, 80), placeFor(String(b.projectId ?? '')).id)
    return { chatId: c.id, runId: runFlow(c, f, String(b.text), await pick(b, 'agent'), switches(b)).id }
  },
  'POST flows': b => {
    const steps = (Array.isArray(b.steps) ? b.steps : [])
      .slice(0, 12)
      .map(s => ({
        title: String(s.title ?? '')
          .trim()
          .slice(0, 80),
        instructions: String(s.instructions ?? '').slice(0, 4000),
        mode: (['chat', 'code', 'agent'].includes(s.mode) ? s.mode : 'chat') as 'chat',
      }))
      .filter(s => s.title)
    if (!String(b.name ?? '').trim() || !steps.length)
      throw new Error('A flow needs a name and at least one named step.')
    return db.saveFlow({ id: b.id ? String(b.id) : undefined, name: String(b.name).trim().slice(0, 80), steps })
  },
  'DELETE flows/:id': (_b, id) => db.deleteFlow(id),
  'POST runs/:id/stop': (_b, id) => {
    runs.get(id)?.ctl.abort()
  },
  'POST runs/:id/answer': (b, id) => {
    const d = String(b.decision)
    if (!['yes', 'always', 'no'].includes(d)) throw new Error('Unknown answer.')
    const f = runs.get(id)?.pending.get(String(b.part))
    if (!f) throw new Error('That question is no longer open.')
    f(d as 'yes')
  },
  'POST browser/clear': () => clearBrowser(),
  'POST desktop/stop': () => {
    runs.get(desktopOwner())?.ctl.abort()
    stopDesktop()
  },
  'GET hub/search': (_b, _i, q) => searchHub(q.get('q') ?? '', q.get('kind') ?? 'chat'),
  'GET hub/files': (_b, _i, q) => repoFiles(q.get('repo') ?? ''),
  'POST hub/download': b => startDownload(String(b.repo), String(b.file), String(b.kind)),
  'POST hub/stop': b => stopDownload(String(b.id)),
  'GET models': () => listStored(),
  'POST models/delete': b => deleteModel(String(b.id)),
  'GET connections': () => ({
    list: listConnections(),
    signInAddress: signInAddress(),
    serve: settings().mcpServe ? { url: `${ORIGIN}/mcp`, key: mcpKey() } : null,
  }),
  'POST connections': b => saveConnection(b),
  'POST connections/describe': b => lookAtApi(b),
  'GET connections/:id/tools': (_b, id) => toolsOf(id),
  'POST connections/:id/tools': (b, id) => chooseTools(id, b.names),
  'POST connections/:id/signin': (_b, id) => startSignIn(id),
  'POST connections/:id/signout': (_b, id) => signOut(id),
  'DELETE connections/:id': (_b, id) => removeConnection(id),
  'GET providers': () => listProviders(),
  'POST providers': b => saveProvider(b),
  'POST providers/models': b => offeredModels(b),
  'DELETE providers/:id': (_b, id) => removeProvider(id),
  'GET spending': () => spending(),
  'POST spending': b => setLimits(b),
  'POST spending/price': b => setPrice(b),
  'GET undo': (_b, _i, q) => undoIn(q.get('chat') ?? ''),
  'POST undo': b => {
    const [step, reply, redo] = ['step', 'reply', 'redo'].map(k => (b[k] ? String(b[k]) : undefined))
    return undo({ step, reply, redo }, b.how === 'all' || b.how === 'skip' ? b.how : 'ask')
  },
  'DELETE undo': () => forgetCopies(),
  'GET activity': (_b, _i, q) => ({
    ...listActivity({ kind: q.get('kind') ?? '', q: q.get('q') ?? '', before: Number(q.get('before')) || 0 }),
    copies: keptCopies(),
  }),
  'DELETE activity': () => clearActivity(),
  'GET agents': () => listAgents(),
  'POST agents': b => addAgent(b),
  'DELETE agents/:id': (_b, id) => removeAgent(id),
  'GET folders': (_b, _i, q) => listFolders(q.get('path') ?? ''),
  'POST projects': b => {
    const folder = checkNew(String(b.folder ?? ''))
    return db.addProject(path.basename(folder), folder)
  },
  'DELETE projects/:id': (_b, id) => {
    for (const c of db.listChats())
      if (c.projectId === id) {
        runFor(c.id)?.ctl.abort()
        dropPage(c.id)
      }
    db.removeProject(id)
    void readAll()
    if (/^[\w-]{36}$/.test(id)) fs.rmSync(path.join(DATA, 'sandbox-home', id), { recursive: true, force: true })
  },
  'GET files': (_b, _i, q) =>
    listInside(placeFor(q.get('project') ?? '').folder)
      .filter(f => !f.folder)
      .sort((a, b) => b.changed - a.changed),
  'GET file': (_b, _i, q) => ({
    text: readInside(placeFor(q.get('project') ?? '').folder, q.get('path') ?? '', 1_000_000),
  }),
}

/** While an agent controls the screen it could click in this app too, so the app accepts nothing that would loosen its limits. */
function duringScreenControl(key: string, id: string) {
  if (!desktopActive()) return
  if (
    /^(POST settings|POST connections|DELETE connections|GET oauth|POST providers|DELETE providers|POST agents|DELETE agents|POST projects|DELETE projects|POST app\/autostart|POST hub|POST setup|POST flows|POST send|POST chats\/:id\/again|POST models|POST spending|POST undo|DELETE undo|DELETE activity)/.test(
      key,
    ) ||
    (key === 'POST runs/:id/answer' && id !== desktopOwner())
  )
    throw new Error('An agent is using your screen. Stop screen control first, then try again.')
}
onDesktopEnd(run => runs.get(run)?.ctl.abort())

function events(req: IncomingMessage, res: ServerResponse, id: string) {
  const run = runs.get(id)
  if (!run) return json(res, { error: 'That run has ended.' }, 404)
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
  const put = (e: Event | { t: 'all'; parts: db.Part[] }) => {
    res.write(`data: ${JSON.stringify(e)}\n\n`)
    if (e.t === 'end') res.end()
  }
  put({ t: 'all', parts: run.parts })
  if (run.ended) return put({ t: 'end' })
  run.subs.add(put)
  const beat = setInterval(() => res.write(': \n\n'), 15_000)
  req.on('close', () => {
    run.subs.delete(put)
    clearInterval(beat)
  })
}

const plain = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)
/** Where a service sends the user's browser after a sign-in. That browser is not signed in to the app, so anyone may call this. */
async function signInCallback(res: ServerResponse, q: URLSearchParams) {
  let title = 'You are signed in',
    text = 'Go back to Alcove.',
    code = 200
  try {
    duringScreenControl('GET oauth/callback', '')
    await completeSignIn(q)
  } catch (e) {
    title = 'The sign-in did not work'
    text = `${(e as Error).message} Go back to Alcove and press Sign in again.`
    code = 400
  }
  res.writeHead(code, {
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
  })
  res.end(
    `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light dark"><title>${title}</title><body style="font:18px/1.5 system-ui;max-width:32em;margin:20vh auto;padding:0 24px"><h1 style="font-size:24px">${title}.</h1><p>${plain(text)}</p>`,
  )
}

/** The colour of the empty window, by day and by night. */
const ground = () => {
  const { look, theme } = settings(),
    [day, night] = LOOKS[look]
  return theme === 'light' ? [day, day] : theme === 'dark' ? [night, night] : [day, night]
}
/** The page, marked with the chosen look before anything is drawn, so that no other one shows for a moment. */
function page(res: ServerResponse) {
  const { look, theme } = settings(),
    fixed = theme === 'light' || theme === 'dark' ? ` data-theme="${theme}"` : '',
    marks = `data-look="${look}"${fixed} style="--ground:light-dark(${LOOKS[look]})"`
  res.writeHead(200, {
    'content-type': TYPES['.html'],
    'x-content-type-options': 'nosniff',
    'content-security-policy': APP_CSP,
    'referrer-policy': 'no-referrer',
    'cache-control': 'no-store',
  })
  res.end(fs.readFileSync(path.join(DIST, 'index.html'), 'utf8').replace('<html', `<html ${marks}`))
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  // Only this exact address is served, which stops other sites from reaching the app through a borrowed name.
  if (req.headers.host !== `${HOST}:${PORT}`) {
    res.writeHead(421).end()
    return
  }
  const url = new URL(req.url ?? '/', ORIGIN),
    p = decodeURIComponent(url.pathname)
  if (p === '/mcp') {
    if (!settings().mcpServe || req.headers.origin || !same(req.headers.authorization ?? '', `Bearer ${mcpKey()}`)) {
      res.writeHead(401).end()
      return
    }
    if (req.method !== 'POST') {
      res.writeHead(405).end()
      return
    }
    return serveMcp(req, res, await readBody(req), noted)
  }
  if (p === '/oauth/callback' && req.method === 'GET') return signInCallback(res, url.searchParams)
  if (p.startsWith('/preview/')) {
    const [key, project, ...rest] = p.slice(9).split('/')
    if (!same(key, PREVIEW) || !project) {
      res.writeHead(403).end()
      return
    }
    const f = openInside(placeFor(project === 'default' ? '' : project).folder, rest.join('/'))
    return serve(req, res, f.fd, f.rel, {
      'content-security-policy': VIEW_CSP,
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
    })
  }
  if (p === '/' && url.searchParams.has('key')) {
    if (!same(url.searchParams.get('key')!, TOKEN)) {
      res.writeHead(403, { 'content-type': 'text/plain' }).end('This link is not valid. Start the app again.')
      return
    }
    res
      .writeHead(303, {
        location: '/',
        'set-cookie': `alcove=${TOKEN}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`,
      })
      .end()
    return
  }
  const cookie = /(?:^|;\s*)alcove=([0-9a-f]+)/.exec(req.headers.cookie ?? '')?.[1] ?? ''
  if (!same(cookie, TOKEN)) {
    res
      .writeHead(403, { 'content-type': 'text/plain' })
      .end('Open the app itself instead of this address, so it can sign you in.')
    return
  }
  if (p.startsWith('/media/'))
    return file(req, res, mediaFile(p.slice(7)), {
      'cache-control': 'private, max-age=86400',
      'content-security-policy': "default-src 'none'; sandbox",
    })
  if (p.startsWith('/api/')) {
    if (req.headers.origin && req.headers.origin !== ORIGIN) return json(res, { error: 'Not allowed.' }, 403)
    const seg = p.slice(5).split('/')
    if (req.method === 'GET' && seg[0] === 'runs' && seg[2] === 'events') return events(req, res, seg[1])
    if (req.headers['x-alcove'] !== '1') return json(res, { error: 'Not allowed.' }, 403)
    const key = [`${req.method} ${seg.join('/')}`, `${req.method} ${[seg[0], ':id', ...seg.slice(2)].join('/')}`].find(
      k => k in api,
    )
    if (!key) return json(res, { error: 'Not found.' }, 404)
    duringScreenControl(key, seg[1] ?? '')
    return json(res, await api[key](req.method === 'GET' ? {} : await readBody(req), seg[1] ?? '', url.searchParams))
  }
  const f = path.join(DIST, path.normalize(p)),
    ok = f.startsWith(DIST + path.sep) && fs.existsSync(f) && fs.statSync(f).isFile()
  const index = path.join(DIST, 'index.html')
  if (!fs.existsSync(index)) {
    res.writeHead(500, { 'content-type': 'text/plain' }).end('The interface is not built. Run: npm run build')
    return
  }
  if (!ok || f === index) return page(res)
  file(req, res, f, {
    'content-security-policy': APP_CSP,
    'referrer-policy': 'no-referrer',
    'cache-control': p.startsWith('/assets/') ? 'max-age=31536000, immutable' : 'no-cache',
  })
}
const server = http.createServer((req, res) => {
  handle(req, res).catch(e => {
    if (!res.headersSent) json(res, { error: (e as Error).message || 'Something went wrong.' }, 400)
    else res.destroy()
  })
})

/** The language model for sandboxed agents such as Hermes, reachable only through a socket file. */
const modelGate = http.createServer(
  (req, res) =>
    void (async () => {
      const usual = (await modelFor('agent')) || 'local'
      if (req.method === 'GET')
        return json(res, {
          object: 'list',
          data: [
            usual,
            ...listModels()
              .map(m => m.id)
              .filter(m => m !== usual),
          ].map(id => ({ id, object: 'model', context_length: settings().contextSize })),
        })
      if (!req.url?.endsWith('/chat/completions')) return json(res, { error: { message: 'Not found' } }, 404)
      const b = await readBody(req),
        id = listModels().some(m => m.id === b.model) ? String(b.model) : usual
      // The engine is outside the sandbox and would fetch any address it is given, also ones at home.
      let address = false
      JSON.stringify(b.messages, (k, v) => {
        if (k === 'image_url' && !String(v?.url ?? v).startsWith('data:image/')) address = true
        return v
      })
      if (address) return json(res, { error: { message: 'Pictures must be sent as data.' } }, 400)
      const ctl = new AbortController()
      res.on('close', () => ctl.abort())
      const base = { id: 'chat-' + Date.now(), created: Math.floor(Date.now() / 1000), model: id }
      const chunk = (delta: object, finish: string | null = null) => {
        if (b.stream) {
          if (!res.headersSent) res.writeHead(200, { 'content-type': 'text/event-stream' })
          res.write(
            `data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`,
          )
        }
      }
      const r = await complete({
        model: id,
        activity: 'agent',
        messages: b.messages as ChatMessage[],
        tools: b.tools as unknown[],
        signal: ctl.signal,
        say() {},
        onText: s => chunk({ content: s }),
        onThinking: s => chunk({ reasoning_content: s }),
      })
      const calls = r.calls.map((c, index) => ({
          index,
          id: c.id || `call_${index}`,
          type: 'function',
          function: { name: c.name, arguments: c.args },
        })),
        finish = calls.length ? 'tool_calls' : r.finish || 'stop'
      const usage = {
        prompt_tokens: r.promptTokens,
        completion_tokens: r.tokens,
        total_tokens: r.promptTokens + r.tokens,
      }
      if (!b.stream)
        return json(res, {
          ...base,
          object: 'chat.completion',
          usage,
          choices: [
            {
              index: 0,
              finish_reason: finish,
              message: {
                role: 'assistant',
                content: r.text,
                reasoning_content: r.thinking || undefined,
                ...(calls.length ? { tool_calls: calls } : {}),
              },
            },
          ],
        })
      if (calls.length) chunk({ tool_calls: calls })
      chunk({}, finish)
      res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [], usage })}\n\n`)
      res.end('data: [DONE]\n\n')
    })().catch(e => {
      if (!res.headersSent) json(res, { error: { message: (e as Error).message } }, 500)
      else res.destroy()
    }),
)

const RUN = path.join(DATA, 'run')
// Two copies on the same data would undo each other's work, so a second one steps aside.
try {
  const r = await fetch(fs.readFileSync(path.join(RUN, 'link'), 'utf8'), {
    redirect: 'manual',
    signal: AbortSignal.timeout(1500),
  })
  if (r.status === 303) {
    console.error('Alcove is already running.')
    process.exit(3)
  }
} catch {
  /* nothing is running */
}
const proxies = await startProxies(RUN)
sockets.proxy = proxies.socket
sockets.model = path.join(RUN, 'model.sock')
fs.rmSync(sockets.model, { force: true })
modelGate.listen(sockets.model)
setBrowserProxy(proxies.port)
startPanel(proxies.port).catch(e => console.error(e))
/** The pages of chats that are at work stay, also while a question waits for the user. */
const atWork = () => [...runs.values()].filter(r => !r.ended).map(r => r.chatId)
setInterval(() => restPages(10 * 60_000, atWork()), 60_000).unref()
onFree(() => restPages(0, atWork()))
setMcpProxy(proxies.socket)
setSignInAddress(`${ORIGIN}/oauth/callback`)
db.closeInterrupted()
tidyActivity()
tidySpending()
void mend((s, changes) => {
  const who = { chatId: s.chat, messageId: s.message, agent: 'Another agent', modelName: '' }
  recordFiles(who, s.id, changes, s.id === s.message)
})
tidyInstalls()
endOutside() // what an Alcove that crashed left running
// Someone who can use the app already is not sent through the first steps.
const known = settings()
if (!known.setupDone && !known.features && (known.externalUrl || (hasEngine() && listModels().length)))
  saveSettings({ setupDone: true })
server.on('error', e => {
  console.error((e as NodeJS.ErrnoException).code === 'EADDRINUSE' ? 'Alcove is already running.' : e.message)
  process.exit(1)
})
server.listen(PORT, HOST, () => {
  fs.writeFileSync(path.join(RUN, 'link'), `${ORIGIN}/?key=${TOKEN}`, { mode: 0o600 })
  console.log(`Alcove is running at ${ORIGIN}`)
  void connectAll()
  void readAll()
  refreshAutostart()
})
let closing = false
async function quit() {
  if (closing) return
  closing = true
  for (const r of runs.values()) {
    r.ctl.abort()
    r.save()
  }
  forget()
  endOutside()
  stopDesktop()
  cancelAll()
  await Promise.race([Promise.all([unloadAll(), closeBrowser(), closeMcp()]), new Promise(r => setTimeout(r, 8000))])
  fs.rmSync(path.join(RUN, 'link'), { force: true })
  process.exit(0)
}
process.on('exit', shutdownEngine)
// The window crashed. Without it there is no Browser panel, so the next one starts a new server, unless work goes on.
process.once('disconnect', () => {
  if (!atWork().length && !loading()) void quit()
})
for (const e of ['uncaughtException', 'unhandledRejection'] as const)
  process.on(e, x => console.error(new Date().toISOString(), e, x))
process.on('SIGINT', quit)
process.on('SIGTERM', quit)
