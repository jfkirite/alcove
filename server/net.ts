// Everything agents do online goes through here: the whole public internet is open,
// this computer and the local network are not.
import dns from 'node:dns'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import type { LookupFunction, Socket } from 'node:net'

const blocked = new net.BlockList()
for (const [a, p] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const)
  blocked.addSubnet(a, p, 'ipv4')
// Only global unicast IPv6 (2000::/3) is public. 6to4, Teredo and NAT64 can carry private IPv4 addresses.
const publicV6 = new net.BlockList()
publicV6.addSubnet('2000::', 3, 'ipv6')
const tunnelV6 = new net.BlockList()
tunnelV6.addSubnet('2002::', 16, 'ipv6')
tunnelV6.addSubnet('2001::', 32, 'ipv6')

// This computer's own addresses and everything on the same networks, which can be public addresses too, above all with IPv6.
let own = { at: 0, ipv4: new net.BlockList(), ipv6: new net.BlockList() }
function nearby(type: 'ipv4' | 'ipv6'): net.BlockList {
  if (Date.now() - own.at < 5000) return own[type]
  const next = { at: Date.now(), ipv4: new net.BlockList(), ipv6: new net.BlockList() }
  for (const a of Object.values(os.networkInterfaces()).flat()) {
    if (!a) continue
    const type = a.family === 'IPv6' ? 'ipv6' : 'ipv4',
      bits = Number(a.cidr?.split('/')[1] ?? (type === 'ipv6' ? 128 : 32))
    // Homes usually get a /56 or smaller, so other rooms of the same network are covered too.
    next[type].addSubnet(
      a.address,
      type === 'ipv6' && publicV6.check(a.address, 'ipv6') ? Math.min(bits, 56) : bits,
      type,
    )
  }
  own = next
  return own[type]
}
export function isPublicAddress(ip: string): boolean {
  const family = net.isIP(ip)
  if (family && nearby(family === 6 ? 'ipv6' : 'ipv4').check(ip, family === 6 ? 'ipv6' : 'ipv4')) return false
  if (family === 4) return !blocked.check(ip, 'ipv4')
  if (family === 6) return publicV6.check(ip, 'ipv6') && !tunnelV6.check(ip, 'ipv6')
  return false
}

const refuse = (host: string) =>
  Object.assign(new Error(`${host} is on this computer or the local network, which agents can't reach.`), {
    code: 'EPRIVATE',
  })

/** Checks the address that is actually connected to, so a name can't change between check and use. */
const guardedLookup: LookupFunction = (hostname, options, cb) => {
  dns.lookup(hostname, { ...options, all: true }, (err, found) => {
    if (err) return cb(err, '', 0)
    const list = found as unknown as dns.LookupAddress[]
    if (!list.length || list.some(a => !isPublicAddress(a.address))) return cb(refuse(hostname), '', 0)
    if (options.all) (cb as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, list)
    else cb(null, list[0].address, list[0].family)
  })
}

const bare = (h: string) => h.replace(/^\[|\]$/g, '')
export function assertHost(hostname: string) {
  const h = bare(hostname)
  if (net.isIP(h) ? !isPublicAddress(h) : /(^|\.)localhost$/i.test(h)) throw refuse(h)
}

export const isHere = (u: URL) => ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)
/** An address of a service the user connects to: https, or http on this computer, where nobody sits in between. */
export function serviceAddress(raw: string): URL {
  const url = URL.parse(raw)
  if (!url) throw new Error('Enter a full web address. It starts with https://')
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isHere(url)))
    throw new Error('Use an https address, or http on this computer.')
  if (url.username || url.password) throw new Error('Leave names and passwords out of the address.')
  return url
}
export const tooLarge = (max: number) => new Error(`The answer is larger than ${Math.round(max / 1e6)} MB.`)
/** Reads an answer to its end, but never more than this many bytes. */
export async function readUpTo(r: Response, max: number): Promise<Buffer> {
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const c of (r.body ?? []) as AsyncIterable<Uint8Array>) {
    if ((size += c.length) > max) throw tooLarge(max)
    chunks.push(c)
  }
  return Buffer.concat(chunks)
}
/** fetch only says "fetch failed". This says which service, and why. */
export function unreachable(e: unknown, url: string | URL): Error {
  const { message, cause } = e as Error & { cause?: { code?: string; message?: string } }
  if (message !== 'fetch failed') return e as Error
  const at = new URL(url),
    why = cause?.code ?? cause?.message
  if (/^(ECONNREFUSED|ENOTFOUND|EAI_AGAIN)$/.test(why ?? ''))
    return new Error(
      `${at.host} can't be reached. ${isHere(at) ? 'Check that it is running.' : 'Check your internet connection and the address.'}`,
    )
  return new Error(`${at.host} can't be reached${why ? ` (${why})` : ''}.`)
}
/** Ordinary settings travel with the keys, and hiding those would garble text. The name tells most keys apart. */
const NAMED_SECRET = /key|token|secret|pass|pwd|auth(?!or(_|$))|cred|dsn/i
/** Addresses and files are no secret, but an address can carry a password. */
const PLACE = /^(https?:\/\/[^@]+|[~/].*\.\w{1,5})$/
const secretsIn = (values: Record<string, string>, looks: (word: string) => boolean, places: Record<string, string>) =>
  Object.entries(values)
    .flatMap(([name, v]) =>
      NAMED_SECRET.test(name) || (places[name] ?? 'header') !== 'header' ? [v] : v.split(/\s+/).filter(looks),
    )
    .filter(s => !PLACE.test(s))
/** The keys among the variables of a program, where regions, user names and databases are entered too. */
export const secretVariables = (values: Record<string, string>) =>
  secretsIn(values, s => /:\/\/[^/]*@/.test(s) || /^[^./@]{20,}$/.test(s), {})
/** The keys among the headers and the parts of an address, where most of what a user enters is a key. */
export const secretHeaders = (values: Record<string, string>, places: Record<string, string> = {}) =>
  secretsIn(values, s => (s.length >= 16 || (s.length >= 8 && /\d/.test(s))) && s[0] !== '/', places)
/** Services sometimes repeat a key in an error or an answer. It must not reach a chat or the screen from there. */
export const hide = (text: string, secrets: string[]) =>
  secrets
    .flatMap(s => s.split(/\s+/))
    .filter(s => s.length >= 6 && !/^(bearer|basic)$/i.test(s))
    .sort((a, b) => b.length - a.length) // one key can be the beginning of another
    .reduce((t, s) => t.replaceAll(s, '•••'), text)

export type Page = { url: string; status: number; type: string; body: Buffer }
type GetOptions = {
  signal?: AbortSignal
  /** Gets a whole file of at most this many bytes, and only over https. Without it, long pages are cut. */
  file?: number
}

export async function guardedGet(raw: string, opts: GetOptions = {}): Promise<Page> {
  let url = new URL(raw)
  for (let hop = 0; hop < 6; hop++) {
    if (opts.file && url.protocol !== 'https:') throw new Error('Files are only fetched over https.')
    if (url.protocol !== 'http:' && url.protocol !== 'https:')
      throw new Error('Only http and https pages can be opened.')
    assertHost(url.hostname)
    const r = await once(url, opts)
    if ('redirect' in r) {
      url = new URL(r.redirect, url)
      continue
    }
    return r
  }
  throw new Error('The page redirected too many times.')
}

function once(url: URL, o: GetOptions): Promise<Page | { redirect: string }> {
  const max = o.file ?? 3_000_000
  const timeout = AbortSignal.timeout(o.file ? 300_000 : 25_000)
  const signal = o.signal ? AbortSignal.any([o.signal, timeout]) : timeout
  return new Promise((resolve, reject) => {
    const mod = url.protocol === 'https:' ? https : http
    const req = mod.get(
      url,
      {
        lookup: guardedLookup,
        signal,
        agent: false,
        headers: {
          'user-agent': 'local-assistant/0.1',
          accept: 'text/html,application/json,text/*;q=0.9,*/*;q=0.5',
          'accept-encoding': 'identity',
        },
      },
      res => {
        const status = res.statusCode ?? 0
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
          res.destroy()
          return resolve({ redirect: res.headers.location })
        }
        const chunks: Buffer[] = []
        let size = 0
        const finish = () =>
          resolve({ url: url.href, status, type: res.headers['content-type'] ?? '', body: Buffer.concat(chunks) })
        res.on('data', (c: Buffer) => {
          if (size + c.length > max) {
            if (o.file) {
              res.destroy()
              return reject(new Error(`It is larger than ${Math.round(max / 1e6)} MB.`))
            }
            chunks.push(c.subarray(0, max - size))
            finish()
            res.destroy()
            return
          }
          size += c.length
          chunks.push(c)
        })
        res.on('end', finish)
        res.on('error', reject)
      },
    )
    req.on('error', reject)
  })
}

/** A web proxy with the same rules, for the agent's browser and its sandboxed commands. */
function createGuardProxy(): http.Server {
  const connect = (host: string, port: number): Socket => {
    assertHost(host)
    return net.connect({ host: bare(host), port, lookup: guardedLookup })
  }
  const server = http.createServer((req, res) => {
    const fail = (e: unknown) => {
      if (res.destroyed) return
      if (!res.headersSent) res.writeHead(403, { 'content-type': 'text/plain' })
      res.end(String((e as Error).message ?? e))
    }
    try {
      const url = new URL(req.url ?? '')
      if (url.protocol !== 'http:') throw new Error('Unsupported address.')
      assertHost(url.hostname)
      const headers = { ...req.headers }
      delete headers['proxy-connection']
      delete headers['proxy-authorization']
      const up = http.request(url, { method: req.method, headers, lookup: guardedLookup, agent: false }, r => {
        try {
          r.on('error', () => res.destroy())
          res.writeHead(r.statusCode ?? 502, r.headers)
          r.pipe(res)
        } catch (e) {
          r.destroy()
          fail(e)
        }
      })
      up.on('error', fail)
      req.on('error', () => up.destroy())
      res.on('error', () => up.destroy())
      req.pipe(up)
      res.on('close', () => up.destroy())
    } catch (e) {
      fail(e)
    }
  })
  server.on('connect', (req, client: Socket, head: Buffer) => {
    client.on('error', () => {})
    try {
      const u = new URL('http://' + req.url)
      const up = connect(u.hostname, Number(u.port || (req.url?.endsWith(':80') ? 80 : 443)))
      up.on('connect', () => {
        client.write('HTTP/1.1 200 Connection established\r\n\r\n')
        if (head.length) up.write(head)
        up.pipe(client)
        client.pipe(up)
      })
      up.on('error', () => client.destroyed || client.end('HTTP/1.1 403 Forbidden\r\n\r\n'))
      up.on('close', () => client.destroy())
      client.on('close', () => up.destroy())
    } catch {
      client.end('HTTP/1.1 403 Forbidden\r\n\r\n')
    }
  })
  return server
}

export async function startProxies(dir: string): Promise<{ socket: string; port: number; close: () => void }> {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const socket = path.join(dir, 'proxy.sock')
  fs.rmSync(socket, { force: true })
  const a = createGuardProxy(),
    b = createGuardProxy()
  await new Promise<void>((ok, no) => a.once('error', no).listen(socket, ok))
  await new Promise<void>((ok, no) => b.once('error', no).listen(0, '127.0.0.1', ok))
  return {
    socket,
    port: (b.address() as net.AddressInfo).port,
    close: () => {
      a.close()
      b.close()
      a.closeAllConnections()
      b.closeAllConnections()
    },
  }
}

const ENT: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
}
export const decodeEntities = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => {
    if (e[0] !== '#') return ENT[e.toLowerCase()] ?? m
    const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ''
  })

export function htmlToText(html: string, base: string): string {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? ''
  let h = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|svg|template|iframe|head|nav|footer|form)\b[\s\S]*?<\/\1\s*>/gi, ' ')
  const main = /<(main|article)\b[^>]*>([\s\S]*)<\/\1>/i.exec(h)
  if (main && main[2].length > 600) h = main[2]
  h = h
    .replace(/<a\b[^>]*?href\s*=\s*["']([^"'#][^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href: string, t: string) => {
      const label = t
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
      if (!label) return ''
      try {
        const u = new URL(decodeEntities(href), base)
        return u.protocol.startsWith('http') ? `[${label}](${u.href})` : label
      } catch {
        return label
      }
    })
    .replace(/<h([1-6])\b[^>]*>/gi, (_, n: string) => '\n\n' + '#'.repeat(Number(n)) + ' ')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<(br|\/p|\/div|\/h[1-6]|\/tr|\/li|\/section|\/pre)\b[^>]*>/gi, '\n')
    .replace(/<\/t[dh]>/gi, ' | ')
    .replace(/<[^>]+>/g, '')
  const text = decodeEntities(h)
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return (title ? `# ${decodeEntities(title).trim()}\n\n` : '') + text
}

/** Converts a page off the main thread, so a page built to be slow can't freeze the app. */
export function pageText(html: string, base: string): Promise<string> {
  return new Promise((ok, no) => {
    const w = new Worker(new URL('./html-worker.ts', import.meta.url), {
      workerData: { html: html.slice(0, 600_000), base },
    })
    const t = setTimeout(() => {
      void w.terminate()
      no(new Error('That page could not be read in time.'))
    }, 4000)
    w.once('message', s => {
      clearTimeout(t)
      ok(s)
    })
    w.once('error', e => {
      clearTimeout(t)
      no(e)
    })
  })
}
