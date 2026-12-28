// Runs inside the sandbox: offers the web proxy on a local port, then runs the command.
import net from 'node:net'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
const relay = (socket, port) =>
  new Promise(ok =>
    net
      .createServer(c => {
        const up = net.connect(socket)
        c.on('error', () => up.destroy())
        up.on('error', () => c.destroy())
        c.pipe(up)
        up.pipe(c)
      })
      .listen(port, '127.0.0.1', ok),
  )
const jobs = [relay('/run/proxy.sock', 3128)]
if (fs.existsSync('/run/model.sock')) jobs.push(relay('/run/model.sock', 3129))
// Secrets come in a file, because the system's log keeps the command lines of the sandbox.
const secrets = '/run/secrets.json'
const env = { ...process.env, ...(fs.existsSync(secrets) ? JSON.parse(fs.readFileSync(secrets, 'utf8')) : {}) }
Promise.all(jobs).then(() => {
  const p = spawn('/usr/bin/bash', ['-c', process.argv[2]], { stdio: 'inherit', env })
  p.on('exit', (code, sig) => process.exit(sig ? 128 : (code ?? 1)))
})
