// Language models at other addresses: the services the user added, their keys, and the one way requests get to them.
import { randomUUID } from 'node:crypto'
import dns from 'node:dns/promises'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { DATA } from './config.ts'
import { isPublicAddress } from './net.ts'

/** here: this computer. home: another one on the same network. cloud: the internet. */
export type Where = 'here' | 'home' | 'cloud'
type Picked = { id: string; name: string; vision: boolean; context: number }
type Provider = { id: string; name: string; url: string; key: string; where: Where; models: Picked[] }
export type CloudModel = Picked & { provider: string; where: Where }
/** What a service says about one of its models. What it leaves out stays undefined. */
export type Offered = { id: string; name: string; vision?: boolean; context?: number }

/** Used when a service does not say how much its model can read. */
const CONTEXT = 128_000
/** Well-known services, which only fill in the form. `sees`: the list of models leaves it out, but the documentation says every current one sees pictures. */
const PRESETS: { name: string; url: string; sees?: boolean }[] = [
  { name: 'Anthropic (Claude)', url: 'https://api.anthropic.com/v1' },
  { name: 'DeepSeek', url: 'https://api.deepseek.com' },
  { name: 'Google Gemini', url: 'https://generativelanguage.googleapis.com/v1beta/openai', sees: true },
  { name: 'Grok (xAI)', url: 'https://api.grok.com/v1' },
  { name: 'Groq', url: 'https://api.groq.com/openai/v1' },
  { name: 'Mistral', url: 'https://api.mistral.ai/v1' },
  { name: 'OpenAI (ChatGPT)', url: 'https://api.openai.com/v1', sees: true },
  { name: 'OpenRouter', url: 'https://openrouter.ai/api/v1' },
  { name: 'Together', url: 'https://api.together.ai/v1' },
  { name: 'LM Studio on this computer', url: 'http://localhost:1234/v1' },
  { name: 'Ollama on this computer', url: 'http://localhost:11434/v1' },
]

const FILE = path.join(DATA, 'providers.json')
let list: Provider[] = []
try {
  list = JSON.parse(fs.readFileSync(FILE, 'utf8'))
} catch {
  /* none yet */
}
function store(next: Provider[]) {
  fs.writeFileSync(FILE + '.tmp', JSON.stringify(next, null, 2), { mode: 0o600 })
  fs.renameSync(FILE + '.tmp', FILE)
  list = next
}

/** Everything about the services except their keys, which never leave the server. */
export const listProviders = () => ({
  list: list.map(({ key, ...p }) => ({ ...p, hasKey: !!key })),
  presets: PRESETS.map(({ name, url }) => ({ name, url })),
})
/** For taking them out of other texts. */
export const keysInUse = () => list.map(p => p.key).filter(Boolean)
const idOf = (p: Provider, m: Picked) => `cloud:${p.id}/${m.id}`
const shown = (p: Provider, m: Picked): CloudModel => ({ ...m, id: idOf(p, m), provider: p.name, where: p.where })
export const cloudModels = () => list.flatMap(p => p.models.map(m => shown(p, m)))
export const isCloud = (id: string) => id.startsWith('cloud:')
export const findCloud = (id: string) => cloudModels().find(m => m.id === id)

/** What a request needs to know about a service. */
export type Service = Pick<Provider, 'name' | 'url' | 'key' | 'where'>
/** Where a model is reached. `source` names the address and the model, so nothing made for one is ever sent to another. */
export function serviceOf(id: string): (Service & { model: string; title: string; source: string }) | undefined {
  for (const p of list)
    for (const m of p.models)
      if (idOf(p, m) === id) return { ...p, model: m.id, title: m.name, source: `${new URL(p.url).origin}/${m.id}` }
}

export const sourceOf = (id: string) => serviceOf(id)?.source ?? ''

/** The key to use: a new one, or the stored one, which never goes to another address than the one it was entered for. */
function keyFor(given: unknown, url: string, old?: Provider): string {
  const key = String(given ?? '').trim()
  if (/[^\x21-\x7e]/.test(key)) throw new Error('That key has a space or a sign that keys never have. Copy it again.')
  if (key || !old?.key) return key
  if (new URL(old.url).origin !== new URL(url).origin) throw new Error('The address changed, so enter the key again.')
  return old.key
}
const text = (v: unknown, max: number) =>
  String(v ?? '')
    .replace(/[\p{Cc}\s]+/gu, ' ')
    .trim()
    .slice(0, max)

export async function saveProvider(i: Record<string, unknown>) {
  const known = () => list.find(p => p.id === i.id)
  const { url, where } = await checkAddress(String(i.url ?? known()?.url ?? ''))
  const old = known()
  if (i.id && !old) throw new Error('That service was removed. Add it again.')
  const name = text(i.name ?? old?.name, 40)
  if (!name) throw new Error('Give the service a name.')
  const models = Array.isArray(i.models) ? i.models.slice(0, 300).map(pickedFrom) : (old?.models ?? [])
  if (!models.length) throw new Error('Pick at least one model.')
  const unique = [...new Map(models.map(m => [m.id, m])).values()]
  const p: Provider = { id: old?.id ?? randomUUID(), name, url, key: keyFor(i.key, url, old), where, models: unique }
  store(old ? list.map(x => (x.id === p.id ? p : x)) : [...list, p])
  return { id: p.id }
}
function pickedFrom(m: Record<string, unknown>): Picked {
  const id = text(m?.id, 200)
  if (!id) throw new Error('A model needs a name.')
  const context = Math.round(Number(m.context))
  return {
    id,
    name: text(m.name, 100) || id,
    vision: m.vision === true,
    context: context >= 2048 && context <= 20_000_000 ? context : CONTEXT,
  }
}
export const removeProvider = (id: string) => store(list.filter(p => p.id !== id))

// Addresses ----------------------------------------------------------------
const bare = (host: string) => host.replace(/^\[|\]$/g, '')
const own = (ip: string) =>
  /^127\.|^::1$/.test(ip) ||
  Object.values(os.networkInterfaces())
    .flat()
    .some(a => a?.address === ip)
async function whereIs(hostname: string): Promise<Where> {
  const host = bare(hostname),
    ip = net.isIP(host) > 0
  if (/(^|\.)localhost$/i.test(host) || (ip && own(host))) return 'here'
  const found = ip ? [host] : (await dns.lookup(host, { all: true }).catch(() => [])).map(a => a.address)
  return found.length && !found.some(isPublicAddress) ? 'home' : 'cloud'
}
async function checkAddress(raw: string): Promise<{ url: string; where: Where }> {
  const u = URL.parse(raw.trim())
  if (!u || !/^https?:$/.test(u.protocol))
    throw new Error('Enter the full address, such as https://api.example.com/v1.')
  if (u.username || u.password) throw new Error('Put the key in its own field, not in the address.')
  const where = await whereIs(u.hostname)
  if (u.protocol === 'http:' && where === 'cloud')
    throw new Error(
      'Use an address that starts with https. Plain http can be read along the way, so it only works for this computer and your home network.',
    )
  // People often copy the address of one function. The part before it is what is needed.
  return { url: u.origin + u.pathname.replace(/\/(chat\/completions|responses|models)?\/*$/, ''), where }
}

const REDIRECT = [301, 302, 303, 307, 308]
/** Sends one request to a service. The key and the chat only ever go to the address the user entered, also when it redirects. */
export async function reach(p: Service, to: string, signal: AbortSignal, body?: object): Promise<Response> {
  let url = new URL(p.url + to)
  if (url.protocol === 'http:' && (await whereIs(url.hostname)) === 'cloud')
    throw new Error(`${p.name} is not on your home network right now, so nothing was sent.`)
  const headers: Record<string, string> = {
    ...(p.key && { authorization: `Bearer ${p.key}` }),
    ...(body && { 'content-type': 'application/json' }),
    ...(url.host === 'api.anthropic.com' && { 'anthropic-version': '2026-10-21' }),
  }
  const init = { method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body), signal }
  for (let hop = 0; hop < 4; hop++) {
    let res: Response
    try {
      res = await fetch(url, { ...init, redirect: 'manual' })
    } catch (e) {
      throw noAnswer(p, e as Error, signal)
    }
    if (!REDIRECT.includes(res.status)) return res
    void res.body?.cancel().catch(() => {})
    const next = URL.parse(res.headers.get('location') ?? '', url)
    if (next?.origin !== url.origin)
      throw new Error(
        `${p.name} wanted to pass your request on to ${next?.host || 'another address'}, so it was stopped. Check the address on the Models page.`,
      )
    url = next
  }
  throw new Error(`${p.name} kept passing the request around. Check the address on the Models page.`)
}

/** Reads an answer up to a limit, so a broken service can't fill the memory. */
export async function textOf(res: Response, max = 200_000): Promise<string> {
  const dec = new TextDecoder()
  let out = ''
  for await (const c of (res.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
    out += dec.decode(c, { stream: true })
    if (out.length > max) break
  }
  return out
}

/** Asks a service which models it has. `models` is null when it has no list, so the user can type a name instead. */
export async function offeredModels(i: Record<string, unknown>): Promise<{ where: Where; models: Offered[] | null }> {
  const old = list.find(p => p.id === i.id)
  const { url, where } = await checkAddress(String(i.url ?? old?.url ?? '')),
    host = new URL(url).host
  const p: Service = { name: text(i.name, 40) || old?.name || host, url, key: keyFor(i.key, url, old), where }
  const signal = AbortSignal.timeout(20_000)
  // Anthropic gives 20 at a time unless asked for more.
  const res = await reach(p, host === 'api.anthropic.com' ? '/models?limit=1000' : '/models', signal)
  const said = await textOf(res, 30_000_000).catch(e => {
    throw noAnswer(p, e, signal)
  })
  if ([404, 405, 501].includes(res.status)) return { where, models: null }
  if (!res.ok) throw explain(p, res.status, said, res.headers)
  const sees = PRESETS.find(x => x.url === url)?.sees
  return { where, models: readModels(said, sees) }
}

type Raw = Record<string, unknown>
const obj = (v: unknown): Raw => (v && typeof v === 'object' ? (v as Raw) : {})
/** Every service describes its models in its own words. */
export function readModels(json: string, sees?: boolean): Offered[] | null {
  let j: unknown
  try {
    j = JSON.parse(json)
  } catch {
    return null
  }
  const rows = Array.isArray(j) ? j : (obj(j).data ?? obj(j).models)
  if (!Array.isArray(rows)) return null
  return rows
    .map(obj)
    .filter(m => typeof m.id === 'string' && m.id && talks(m))
    .map(m => {
      const context = [
        obj(m.top_provider).context_length,
        m.context_length,
        m.context_window,
        m.max_context_length,
        m.max_input_tokens,
        m.max_model_len,
        obj(m.meta).n_ctx,
        obj(m.meta).n_ctx_train,
      ].find(n => Number(n) > 0)
      const id = String(m.id)
      return {
        id,
        name: text(m.display_name ?? m.name, 100) || id.replace(/^models\//, ''),
        vision: seesPictures(m) ?? sees,
        context: context === undefined ? undefined : Number(context),
      }
    })
}
/** Leaves out models that make pictures, speech or numbers, where the service says so. */
function talks(m: Raw): boolean {
  const out = m.output_modalities ?? obj(m.architecture).output_modalities
  if (Array.isArray(out) && !out.includes('text')) return false
  if (obj(m.capabilities).completion_chat === false) return false
  return !/embed|image|audio|video|rerank|moderation|transcri|speech/i.test(String(m.type ?? ''))
}
function seesPictures(m: Raw): boolean | undefined {
  const takes = m.input_modalities ?? obj(m.architecture).input_modalities,
    can = m.capabilities
  if (Array.isArray(takes)) return takes.includes('image')
  if (Array.isArray(can)) return can.some(c => /vision|image|multimodal/i.test(String(c)))
  const said = obj(can).vision ?? obj(obj(can).image_input).supported
  if (typeof said === 'boolean') return said
  if (typeof m.prompt_image_token_price === 'number') return m.prompt_image_token_price > 0
}

// What went wrong ------------------------------------------------------------
function noAnswer(p: Service, e: Error, signal: AbortSignal): Error {
  if (signal.aborted && signal.reason?.name !== 'TimeoutError') return signal.reason
  const code = String(obj(e.cause).code ?? '')
  if (signal.aborted || /TIMEOUT/.test(code)) return new Error(`${p.name} took too long to answer. Try again later.`)
  if (/ENOTFOUND|EAI_AGAIN/.test(code))
    return new Error(`Could not find ${p.name}. Check your internet connection, and the address on the Models page.`)
  if (code === 'ECONNREFUSED')
    return new Error(
      p.where === 'cloud'
        ? `${p.name} did not accept the connection. Try again later.`
        : `${p.name} is not running at ${new URL(p.url).host}. Start it, then try again.`,
    )
  if (/CERT|SSL|TLS|SIGNATURE/.test(code))
    return new Error(`The secure connection to ${p.name} could not be trusted (${code}), so nothing was sent.`)
  return new Error(`The connection to ${p.name} failed. Check your internet connection, then try again.`)
}
/** Says why reading an answer failed: the connection, or an answer that makes no sense. */
export const brokenAnswer = (p: Service, e: unknown, signal: AbortSignal): Error =>
  e instanceof SyntaxError
    ? new Error(`${p.name} sent an answer this app can't read. Check the address on the Models page.`)
    : e instanceof TypeError || signal.aborted
      ? noAnswer(p, e as Error, signal)
      : (e as Error)

/** The words of an error, whatever shape the service wraps them in. */
function wordsOf(v: unknown): string {
  if (typeof v === 'string') return v
  if (!v || typeof v !== 'object') return ''
  if (Array.isArray(v)) return wordsOf(v[0])
  const o = obj(v),
    raw = obj(o.metadata).raw // OpenRouter passes on what the service behind it said
  for (const k of ['error', 'message', 'msg', 'detail', 'errors']) {
    const s = wordsOf(o[k])
    if (s) return typeof raw === 'string' ? `${s}: ${raw}` : s
  }
  return ''
}
const KEY =
  /(api|access|auth)[ _-]?(key|token)\b.{0,40}\b(invalid|not valid|incorrect|expired|missing|required)|(invalid|incorrect|expired|missing|no)\b.{0,20}(api|access|auth)[ _-]?(key|token)/i
const MONEY =
  /insufficient[ _](quota|balance|credit|funds)|credit balance|out of credits?|no credits?|billing|exceeded your current quota|payment required/i
const LENGTH = /context[ _]?(length|window|size)|too many tokens|prompt is too long|maximum context|input is too long/i
const UNKNOWN =
  /model\b[^.]{0,120}(not found|not exist|n't exist|no access)|(unknown|invalid|no such|not a valid) model/i

/** Turns a refusal into plain words. The key is taken out in case the service repeats it. */
export function explain(p: Service, status: number, body: string, headers?: Headers, model = ''): Error {
  let said = body
  try {
    said = wordsOf(JSON.parse(body))
  } catch {
    if (/^\s*</.test(body)) said = '' // a web page
  }
  if (p.key) said = said.replaceAll(p.key, '[key]')
  said = text(said, 300)
  const wait = Number(/"retryDelay":\s*"(\d+)/.exec(body)?.[1]) || retryAfter(headers?.get('retry-after'))
  const again = wait
    ? `Try again in ${wait === 1 ? 'a second' : wait < 100 ? `${wait} seconds` : `about ${Math.round(wait / 60)} minutes`}.`
    : 'Wait a moment, then try again.'
  const the = model ? `"${model}"` : 'this model'
  if (status === 401 || (status < 500 && KEY.test(said)))
    return new Error(
      p.key
        ? `${p.name} did not accept the key. ${model ? 'Check it on the Models page.' : 'Check that you copied all of it.'}`
        : `${p.name} needs a key. ${model ? 'Add one on the Models page.' : 'Paste yours in the Key field.'}`,
    )
  if (status === 402 || (status < 500 && MONEY.test(said)))
    return new Error(
      `Your account at ${p.name} has no credit or allowance left for this. ${wait ? again : 'Check it on their website, or pick another model.'}`,
    )
  if (status === 429) return new Error(`${p.name} got too many requests in a short time. ${again}`)
  if (status === 413 || (status < 500 && LENGTH.test(said)))
    return new Error(`This chat is too long for ${the}. Start a new chat, or pick a model that can read more.`)
  if ((status === 404 && /model/i.test(said)) || (status < 500 && UNKNOWN.test(said)))
    return new Error(`${p.name} does not have ${the}, or your account can't use it. Pick another one.`)
  if (status === 404)
    return new Error(
      `${p.name} has nothing at this address (404). Check it on the Models page.${said && ` It said: ${said}`}`,
    )
  if (status >= 500)
    return new Error(`${p.name} has a problem right now (${status}). ${again}${said && ` It said: ${said}`}`)
  return new Error(
    `${p.name} refused the request${status ? ` (${status})` : ''}. ${said ? `It said: ${said}` : 'It gave no reason.'}`,
  )
}
/** Seconds, from a number or a date. */
function retryAfter(v?: string | null): number {
  if (!v) return 0
  const n = Number(v)
  return Math.max(0, Math.ceil(Number.isNaN(n) ? (Date.parse(v) - Date.now()) / 1000 || 0 : n))
}
