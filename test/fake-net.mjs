// Loaded before the server in a test. It leads made-up public names to web servers of the test, so the guard proxy can
// stay exactly as it is: names ending in .example get a public address, and only the very last step goes elsewhere.
import dns from 'node:dns'
import net from 'node:net'

const PUBLIC = '203.0.113.7'
const to = JSON.parse(process.env.ALCOVE_TEST_NET ?? '{}')
const real = dns.lookup
dns.lookup = (host, options, cb) => {
  // This name points at this computer, as a page of an attacker could.
  const address = host === 'rebind.example' ? '127.0.0.1' : host.endsWith('.example') ? PUBLIC : ''
  if (!address) return real(host, options, cb)
  process.nextTick(cb, null, options.all ? [{ address, family: 4 }] : address, 4)
}
const connect = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...args) {
  const o = Array.isArray(args[0]) ? args[0][0] : args[0]
  const port = typeof o === 'object' && to[o.port]
  if (!port || !String(o.host).endsWith('.example')) return connect.apply(this, args)
  // The rules of the app decide first, as always.
  o.lookup(o.host, {}, (e, address) => {
    if (e || address !== PUBLIC) this.destroy(e ?? new Error('refused'))
    else connect.call(this, { host: '127.0.0.1', port })
  })
  return this
}
