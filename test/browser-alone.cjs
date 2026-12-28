// The Browser panel without the app and without Playwright, under which a closing page can't do anything any more.
// It says which cookies are there before the browsing data is cleared, and two seconds after.
const { BrowserWindow, app, session } = require('electron')
const { EventEmitter } = require('node:events')
const http = require('node:http')
const path = require('node:path')

app.setPath('userData', path.join(process.env.ALCOVE_HOME, 'alone'))
// With a worker, the program behind the page lives on for a moment when the page closes.
const page = `<script>
  navigator.serviceWorker.register('/worker.js')
  document.cookie = 'plain=1; max-age=999'
  addEventListener('pagehide', () => {
    document.cookie = 'mine=1; max-age=999'
    navigator.sendBeacon('/late')
    fetch('/late', { keepalive: true })
  })
</script>`
/** Stands in for the guard proxy and for the website, which gives its visitor a name a moment later. */
const web = http.createServer((q, r) => {
  if (q.url.endsWith('.js')) return r.writeHead(200, { 'content-type': 'text/javascript' }).end('onfetch = null')
  if (!q.url.endsWith('/late')) return r.writeHead(200, { 'content-type': 'text/html' }).end(page)
  setTimeout(() => r.writeHead(200, { 'set-cookie': 'late=1; max-age=999' }).end(), 900)
})
app.whenReady().then(async () => {
  await new Promise(ok => web.listen(0, '127.0.0.1', ok))
  const win = new BrowserWindow({ show: false }),
    service = path.join(__dirname, '..'),
    panel = require('../desktop-app/browser.cjs')({ service, now: () => win, make: () => win, origin: () => '' }),
    server = Object.assign(new EventEmitter(), { connected: true })
  panel.serve(server)
  const ask = q =>
    new Promise(ok => {
      server.send = ok
      server.emit('message', { id: 1, ...q })
    })
  const cookies = async () => {
    const all = await session.fromPartition('persist:browser').cookies.get({})
    return all.map(c => c.name)
  }
  await ask({ do: 'start', proxyPort: web.address().port })
  await ask({ do: 'open', chat: '', url: 'http://shop.example/' })
  const before = await cookies()
  await ask({ do: 'clear' })
  await new Promise(r => setTimeout(r, 2000))
  console.log(JSON.stringify({ before, after: await cookies() }))
  app.exit()
})
