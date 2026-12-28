// Any service that describes its API with OpenAPI 3 or Swagger 2. Each operation of it becomes a tool.
import { Worker } from 'node:worker_threads'
import { essence, fileLink, filesInside, keep, linksIn, type Answer } from './attach.ts'
import { hide, isHere, readUpTo, secretHeaders, serviceAddress, unreachable } from './net.ts'

type Json = Record<string, unknown>
const NOTHING: Json = Object.freeze({}) // always the same one, so that looking up what is missing takes no memory
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : NOTHING)
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const str = (v: unknown) => (typeof v === 'string' ? v : '')
/** One line of plain text, cut to a length. Descriptions are often pages of Markdown. */
const brief = (v: unknown, most: number) => {
  const s = str(v)
    .slice(0, most * 5 + 200)
    .replace(/<[^>]*>/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
  if (!most) return ''
  return s.length > most ? `${s.slice(0, most).replace(/\s\S*$/, '')} ...` : s
}

// Reading a description -----------------------------------------------------
const LARGEST = 40_000_000
export type Source = { url?: string; text?: string }

/** YAML is read off the main thread, so a file that is slow to read, or built to be, can't freeze the app. */
function fromYaml(text: string): Promise<string> {
  return new Promise((ok, no) => {
    const w = new Worker(new URL('./yaml-worker.ts', import.meta.url), {
      workerData: text,
      resourceLimits: { maxOldGenerationSizeMb: 1500 },
    })
    const fail = () => {
      clearTimeout(t)
      void w.terminate()
      no(new Error('This is not an OpenAPI description: it can not be read as JSON or YAML.'))
    }
    const t = setTimeout(fail, 60_000)
    w.once('error', fail)
    w.once('message', s => {
      clearTimeout(t)
      ok(String(s))
    })
  })
}
async function download(address: string): Promise<{ text: string; from: string }> {
  let url = serviceAddress(address)
  const local = isHere(url)
  for (let hop = 0; hop < 5; hop++) {
    const signal = AbortSignal.timeout(60_000)
    const headers = { accept: 'application/json, application/yaml, text/yaml, */*;q=0.5' }
    const r = await fetch(url, { headers, redirect: 'manual', signal }).catch(e => {
      throw unreachable(e, url)
    })
    const next = r.status > 300 && r.status < 400 && URL.parse(r.headers.get('location') ?? '', url)
    if (next) {
      await r.body?.cancel()
      url = serviceAddress(next.href)
      if (isHere(url) && !local) throw new Error('That address leads back to this computer.')
      continue
    }
    if (!r.ok) throw new Error(`There is no description at this address: it answered ${r.status}.`)
    const text = (await readUpTo(r, LARGEST)).toString('utf8')
    if (/^\s*<(!doctype|html)/i.test(text))
      throw new Error(
        'This address is a web page. Look there for a link to the description, often openapi.json or .yaml.',
      )
    return { text, from: url.href }
  }
  throw new Error('That address redirects too many times.')
}
export type Description = { doc: Json; from: string }
export async function readDescription(s: Source): Promise<Description> {
  const { text, from } = s.text?.trim() ? { text: s.text, from: '' } : await download(s.url ?? '')
  let doc: Json
  try {
    doc = obj(JSON.parse(/^\s*\{/.test(text) ? text : await fromYaml(text)))
  } catch (e) {
    throw e instanceof SyntaxError ? new Error('The description is not complete, or has a mistake in its JSON.') : e
  }
  if (!/^3\./.test(String(doc.openapi)) && !/^2\./.test(String(doc.swagger)))
    throw new Error('This is not an OpenAPI 3 or Swagger 2 description.')
  return { doc, from }
}

/** The addresses the description names for requests. Without any, its own site is the API. */
function serversOf(doc: Json, from: string, named: unknown = doc.servers): string[] {
  const own = from ? new URL(from) : null
  let all = list(named).map(s => {
    const vars = obj(obj(s).variables)
    return str(obj(s).url).replace(/\{([^{}]+)\}/g, (_, k: string) => String(obj(vars[k]).default ?? ''))
  })
  if (doc.swagger) {
    const schemes = list(doc.schemes)
    const scheme = schemes.includes('https') || !schemes.length ? (own?.protocol ?? 'https:') : `${schemes[0]}:`
    const host = str(doc.host) || own?.host
    all = host ? [`${schemes.includes('https') ? 'https:' : scheme}//${host}${str(doc.basePath)}`] : []
  }
  return [
    ...new Set(
      (all.length ? all : ['/']).flatMap(raw => {
        const url = URL.parse(raw, from || undefined)
        if (!url || !/^https?:$/.test(url.protocol)) return []
        if (url.protocol === 'http:' && !isHere(url)) url.protocol = 'https:'
        return url.href.replace(/\/+$/, '')
      }),
    ),
  ]
}

/** Where a key goes: in a header, in the address, or as the usual kinds of Authorization. */
export type Place = 'header' | 'query' | 'bearer' | 'basic'
export const PLACES: Place[] = ['header', 'query', 'bearer', 'basic']
type Key = { place: Place; name: string; note: string }
const METHODS = ['get', 'post', 'put', 'patch', 'delete']
const everyOperation = (doc: Json) =>
  Object.entries(obj(doc.paths)).flatMap(([path, raw]) => {
    const item = follow(doc, raw)
    return METHODS.filter(m => item[m]).map(method => ({ path, method, item, op: obj(item[method]) }))
  })
const schemesOf = (doc: Json) => obj(obj(doc.components).securitySchemes ?? doc.securityDefinitions)
function keysOf(doc: Json): Key[] {
  const ops = [...new Set(everyOperation(doc).map(o => o.op))] // many paths can lead to the same one
  const wanted = [doc.security, ...ops.map(op => op.security)].flatMap(list).find(s => Object.keys(obj(s)).length)
  const named = Object.entries(schemesOf(doc)).filter(([n]) => !wanted || n in obj(wanted))
  const keys = (wanted ? named : named.slice(0, 1)).flatMap(([, raw]): Key[] => {
    const s = follow(doc, raw),
      note = brief(s.description, 200)
    if (s.type === 'apiKey' && (s.in === 'header' || s.in === 'query'))
      return [{ place: s.in, name: str(s.name), note }]
    if (s.type === 'basic' || (s.type === 'http' && str(s.scheme).toLowerCase() === 'basic'))
      return [{ place: 'basic', name: 'Authorization', note }]
    if (s.type === 'http' || s.type === 'oauth2' || s.type === 'openIdConnect')
      return [{ place: 'bearer', name: 'Authorization', note }]
    return []
  })
  if (keys.length || named.length) return keys
  // Some descriptions never declare the key, but name its header on nearly every operation.
  const seen = new Map<string, number>()
  for (const op of ops)
    for (const p of list(op.parameters).map(p => follow(doc, p)))
      if (p.in === 'header' && /key|token|authorization/i.test(str(p.name)))
        seen.set(str(p.name), (seen.get(str(p.name)) ?? 0) + 1)
  const [name, times] = [...seen].sort((a, b) => b[1] - a[1])[0] ?? ['', 0]
  return times > ops.length / 2 ? [{ place: 'header', name, note: '' }] : []
}
/** What the user should see before connecting. */
export function summary({ doc, from }: Description) {
  return {
    title: brief(obj(doc.info).title, 80),
    servers: serversOf(doc, from),
    operations: everyOperation(doc).length,
    keys: keysOf(doc),
  }
}

// Schemas -------------------------------------------------------------------
/** Follows $ref inside the description. Refs to other files, and refs that only lead to each other, count as empty. */
function follow(doc: Json, raw: unknown): Json {
  let o = obj(raw)
  for (let i = 0; typeof o.$ref === 'string'; i++) {
    if (i > 20 || !o.$ref.startsWith('#/')) return NOTHING
    let at: unknown = doc
    for (const part of o.$ref.slice(2).split('/')) {
      const key = unescapePart(part)
      at = at && typeof at === 'object' && Object.hasOwn(at, key) ? (at as Json)[key] : undefined
    }
    o = obj(at)
  }
  return o
}
const unescapePart = (s: string) => {
  try {
    s = decodeURIComponent(s)
  } catch {
    /* it only looks encoded */
  }
  return s.replaceAll('~1', '/').replaceAll('~0', '~')
}

/** Far more than the largest real descriptions need. One that is built to explode would fill the memory. */
const MOST = 3_000_000
const tooMuch = () => new Error('This description is too complicated to read.')
class Schemas {
  doc: Json
  private merged = new Map<Json, Json>()
  private copied = 0
  private end = Date.now() + 8000 // the app stands still meanwhile
  constructor(doc: Json) {
    this.doc = doc
  }
  /** Called before something is copied, with how many entries it has. */
  count(entries: number) {
    if ((this.copied += entries) > MOST) throw tooMuch()
  }
  /** A schema with its $ref followed, allOf joined into one, and "or nothing" left out. */
  whole(raw: unknown): Json {
    const o = follow(this.doc, raw)
    const known = this.merged.get(o)
    if (known) return known
    if (Date.now() > this.end) throw tooMuch()
    this.merged.set(o, o) // so that one that contains itself ends here
    let out = o
    if (Array.isArray(o.allOf)) {
      const properties: Json = {},
        required = new Set<unknown>()
      out = {}
      for (const a of [...o.allOf.map(p => this.whole(p)), o]) {
        this.count(Object.keys(a).length + Object.keys(obj(a.properties)).length + list(a.required).length)
        Object.assign(out, a)
        Object.assign(properties, obj(a.properties))
        for (const r of list(a.required)) required.add(r)
      }
      Object.assign(out, { allOf: undefined, properties, required: [...required] })
    }
    const some = this.kinds(out)
    if (some.length === 1) {
      const only = this.whole(some[0])
      this.count(Object.keys(only).length)
      out = { ...only, ...pick(out, ['description', 'default']) }
    }
    this.merged.set(o, out)
    return out
  }
  /** What a value can be, when there are several, without "or nothing". */
  kinds(o: Json): unknown[] {
    const all = [...list(o.anyOf), ...list(o.oneOf)]
    this.count(all.length)
    return all.filter(x => follow(this.doc, x).type !== 'null')
  }
  isFile(raw: unknown): boolean {
    const o = this.whole(raw)
    return (
      o.type === 'file' ||
      (o.type === 'string' && (o.format === 'binary' || !!o.contentMediaType) && !o.contentEncoding)
    )
  }
  /** A small copy that stands on its own: at most `depth` levels, with descriptions of at most `letters` letters. */
  small(raw: unknown, depth: number, letters: number, room: { nodes: number }, inside: Json[] = []): Json {
    if (--room.nodes < 0) return {}
    const o = this.whole(raw)
    const some = this.kinds(o)
    const type = this.typeOf(o, some)
    const note = brief(obj(raw).description || o.description, letters)
    if (this.isFile(o)) return { type: 'string', description: sentences(note, FILE_NOTE) }
    const out: Json = { ...(type ? { type } : {}), ...(note ? { description: note } : {}) }
    const choices =
      o.const === undefined
        ? list(o.enum)
            .slice(0, 40)
            .filter(e => e !== null)
        : [o.const]
    if (choices.length) out.enum = choices
    if (/string|number|boolean/.test(typeof o.default) && String(o.default).length < 60) out.default = o.default
    Object.assign(out, pick(o, ['minimum', 'maximum']))
    if (/^date/.test(str(o.format))) out.format = o.format
    if (depth <= 0 || inside.includes(o))
      return type === 'array' ? { ...out, items: pick(this.whole(o.items), ['type']) } : out
    const props = Object.entries(obj(o.properties)).filter(([, p]) => !this.whole(p).readOnly)
    const next = (v: unknown) => this.small(v, depth - 1, letters, room, [...inside, o])
    if (props.length) {
      out.properties = Object.fromEntries(props.map(([k, p]) => [k, next(p)]))
      const names = new Set<unknown>(props.map(([k]) => k))
      const must = [...new Set(list(o.required))].filter(k => names.has(k))
      if (must.length) out.required = must
    } else if (Object.keys(obj(o.additionalProperties)).length) out.additionalProperties = next(o.additionalProperties)
    if (type === 'array') out.items = next(o.items)
    if (some.length > 1 && !type) out.anyOf = some.slice(0, 4).map(next)
    return out
  }
  private typeOf(o: Json, some: unknown[]): unknown {
    const kinds = list(o.type).filter(t => t !== 'null')
    if (o.type) return str(o.type) || (kinds.length > 1 ? kinds : kinds[0])
    if (Object.keys(obj(o.properties)).length) return 'object'
    if (o.items) return 'array'
    // Several kinds of text are still text.
    const [first, ...others] = new Set(some.map(x => str(this.whole(x).type)))
    return first && !others.length && !/object|array/.test(first) ? first : undefined
  }
}
const pick = (o: Json, keys: string[]) => Object.fromEntries(keys.filter(k => o[k] !== undefined).map(k => [k, o[k]]))
const sentences = (a: string, b: string) => `${a}${a && b && !/[.!?]$/.test(a) ? '.' : ''} ${b}`.trim()
const FILE_NOTE = 'Name of a file from this chat, or its path in the workspace.'

// Operations as tools -------------------------------------------------------
type Field = {
  /** What the agent calls it, and what the service does. */
  arg: string
  name: string
  in: 'path' | 'query' | 'header' | 'body' | 'whole'
  /** Lists are sent as one value joined by this. Without it, the name repeats. */
  join?: string
  /** Nested values become name[inner]. */
  deep?: boolean
  json?: boolean
  file?: boolean
  required?: boolean
}
type Described = Field & { schema: unknown; note: string }
export type Operation = {
  name: string
  description: string
  inputSchema: { type: 'object'; properties: Json; required: string[] }
  method: string
  path: string
  /** Stands in for the path of the service's address, when an operation has its own. */
  root?: string
  fields: Field[]
  /** The kind of body it takes. */
  body?: string
}
/** Local models have little room, so a tool that takes more letters than this to describe is described more briefly. */
const ROOM = 2400
const DETAIL: [depth: number, letters: number][] = [
  [4, 160],
  [3, 90],
  [2, 60],
  [1, 60],
  [1, 30],
  [0, 30],
  [0, 0],
]
/** Headers that belong to the connection itself. A model never sets them. */
const RESERVED =
  /^(accept|authorization|connection|content-.*|cookie|expect|host|keep-alive|origin|proxy-.*|referer|sec-.*|te|trailer|transfer-encoding|upgrade|user-agent|x-forwarded-.*)$/i
/** No real operation takes this many inputs, and each of them costs time again in every operation that shares them. */
const INPUTS = 300
const FORM = 'application/x-www-form-urlencoded',
  MULTIPART = 'multipart/form-data'

const snake = (s: string) =>
  s
    .replace(/([a-z\d])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .replace(/[^a-z\d]+/g, '_')
    .replace(/^_+|_+$/g, '')

/** Turns every operation into a tool. `keys` are the names the user's own keys are sent under. */
export function operationsOf({ doc, from }: Description, keys: string[]): Operation[] {
  const schemas = new Schemas(doc)
  const main = serversOf(doc, from)[0]
  const own = [...keys, ...Object.values(schemesOf(doc)).map(s => str(obj(s).name))].map(k => k.toLowerCase())
  const names = new Set<string>()
  const soon = Date.now() + 3000 // a description that takes longer, or is built to, gets the shortest form from there on
  const all = everyOperation(doc).sort((a, b) => Number(!!a.op.deprecated) - Number(!!b.op.deprecated))
  return all.flatMap(({ path, method, item, op }): Operation[] => {
    // An operation can have an address of its own. At another site it is left out: the key only goes where the user saw.
    const other = op.servers ?? item.servers
    const address = other ? serversOf(doc, from, other)[0] : main
    if (address !== main && URL.parse(address)?.origin !== URL.parse(main)?.origin) return []
    if (Date.now() > soon + 5000) throw tooMuch() // the app stands still meanwhile

    const given = [...list(item.parameters), ...list(op.parameters)]
    schemas.count(given.length + 50) // a tool takes room too, also one without inputs
    const params = new Map<string, Json>()
    for (const p of given.map(p => follow(doc, p))) params.set(`${p.in} ${p.name}`, p)
    const fields: Described[] = []
    const add: Add = (name, place, schema, more = {}) => {
      if (fields.length >= INPUTS) return
      const base = name.replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '') || 'value'
      let arg = base
      for (let i = 1; fields.some(f => f.arg === arg); i++) arg = `${base}_${place}${i > 1 ? i : ''}`
      fields.push({ note: '', ...more, arg, name, in: place, schema })
    }
    addParameters(doc, [...params.values()], own, add)
    const body = method === 'get' ? undefined : addBody(schemas, op, [...params.values()], add)

    const tail = `_${snake(`${path}_${method}`)}` // some frameworks add this to every name
    const id = snake(str(op.operationId))
    const base = (id.endsWith(tail) ? id.slice(0, -tail.length) : id) || snake(`${method}_${path}`)
    let name = base
    for (let i = 2; names.has(name); i++) name = `${base}_${i}`
    names.add(name)

    const [short, long] = [brief(op.summary, 120), brief(op.description, 300)]
    const about = long.toLowerCase().startsWith(short.toLowerCase()) ? long : sentences(short, long)
    const { inputSchema, hidden } = describe(schemas, fields, Date.now() > soon ? 0 : DETAIL.length - 1)
    return [
      {
        name,
        description: sentences(
          about || `${method.toUpperCase()} ${path}`,
          hidden ? `${hidden} more optional inputs are not listed.` : '',
        ),
        inputSchema,
        method: method.toUpperCase(),
        path,
        root: address === main ? undefined : new URL(address).pathname,
        fields: fields.map(({ schema: _s, note: _n, ...f }) => f),
        body,
      },
    ]
  })
}
type Add = (name: string, place: Field['in'], schema: unknown, more?: Partial<Described>) => void
function addParameters(doc: Json, params: Json[], own: string[], add: Add) {
  for (const place of ['path', 'query', 'header'] as const)
    for (const p of params) {
      const name = str(p.name)
      if (p.in !== place || !name || (place !== 'path' && own.includes(name.toLowerCase()))) continue
      if ((place === 'header' && RESERVED.test(name)) || (p.deprecated && !p.required)) continue
      const inside = Object.values(obj(p.content))[0]
      const style = str(p.style ?? p.collectionFormat)
      const one = place !== 'query' || (doc.swagger ? style !== 'multi' : p.explode === false)
      const join = /^pipe/.test(style) ? '|' : /^(space|ssv)/.test(style) ? ' ' : one ? ',' : undefined
      add(name, place, p.schema ?? obj(inside).schema ?? p, {
        note: str(p.description),
        required: place === 'path' || p.required === true,
        join,
        deep: style === 'deepObject',
        json: !!inside,
      })
    }
}
/** Lists what goes into the body, and returns the kind of body. */
function addBody(schemas: Schemas, op: Json, params: Json[], add: Add): string | undefined {
  const { doc } = schemas
  const consumes = list(op.consumes ?? doc.consumes).map(String)
  const form = params.filter(p => p.in === 'formData') // Swagger 2
  for (const p of form)
    add(str(p.name), 'body', p, { note: str(p.description), required: p.required === true, file: p.type === 'file' })
  if (form.length) return consumes.includes(MULTIPART) || form.some(p => p.type === 'file') ? MULTIPART : FORM
  const single = params.find(p => p.in === 'body')
  const wanted = single
    ? { required: single.required, content: { [consumes[0] ?? 'application/json']: { schema: single.schema } } }
    : follow(doc, op.requestBody)

  const content = obj(wanted.content),
    types = Object.keys(content)
  const partsOf = (type: string) => {
    const o = schemas.whole(obj(content[type]).schema)
    const all = o.anyOf || o.oneOf ? [] : Object.entries(obj(o.properties))
    schemas.count(all.length)
    return all.filter(([, p]) => !schemas.whole(p).readOnly)
  }
  const isFile = (raw: unknown): boolean => {
    const o = schemas.whole(raw)
    return [raw, o.items, ...schemas.kinds(o).flatMap(x => [x, schemas.whole(x).items])].some(x => schemas.isFile(x))
  }
  // JSON when there is a choice, except that only a form can carry a file.
  const type =
    types.find(t => t.startsWith('multipart/') && partsOf(t).some(([, p]) => isFile(p))) ??
    [/[/+]json\b/, /^multipart\//, /urlencoded/].map(p => types.find(t => p.test(t))).find(Boolean) ??
    types[0]
  if (!type) return
  const { schema, encoding } = obj(content[type])
  const o = schemas.whole(schema),
    parts = /json|^multipart|urlencoded/.test(type) ? partsOf(type) : [],
    must = new Set(list(o.required))
  for (const [k, p] of parts)
    add(k, 'body', p, {
      required: must.has(k),
      file: type.startsWith('multipart/') && isFile(p), // other kinds of body carry only the name
      deep: obj(obj(encoding)[k]).style === 'deepObject',
    })
  if (parts.length) return type
  if (o.type === 'object' && o.additionalProperties === false) return // an empty form
  const file = !/json|xml|^text\/|urlencoded/.test(type)
  add('body', 'whole', file ? { type: 'file' } : schema, { required: wanted.required === true, file })
  return type
}
/** The input of a tool in as much detail as fits. */
function describe(schemas: Schemas, fields: Described[], tries: number) {
  let shown = fields
  const required = fields.filter(f => f.required).map(f => f.arg)
  for (let level = 0; ; level++) {
    const last = level >= tries
    const [depth, letters] = DETAIL[last ? DETAIL.length - 1 : level]
    const room = { nodes: last ? Infinity : 200 } // more than this never fits
    const properties = Object.fromEntries(
      shown.map(f => {
        const most = f.required ? Math.max(letters, 60) : letters
        const s = schemas.small(f.schema, depth, most, room)
        const note = brief(f.note, most)
        if (f.file)
          return [
            f.arg,
            { type: 'string', description: sentences(note || brief(obj(f.schema).description, most), FILE_NOTE) },
          ]
        return [f.arg, note ? { ...s, description: note } : s]
      }),
    )
    const inputSchema = { type: 'object' as const, properties, required }
    const size = room.nodes < 0 ? Infinity : JSON.stringify(inputSchema).length
    const optional = shown.filter(f => !f.required)
    if (size <= ROOM || (last && !optional.length)) return { inputSchema, hidden: fields.length - shown.length }
    if (!last) continue
    // Still too much, so only the first of the optional ones are listed.
    const stay = Math.floor(optional.length * Math.min(0.8, ROOM / size))
    shown = [...shown.filter(f => f.required), ...optional.slice(0, stay)]
  }
}

// Calling -------------------------------------------------------------------
export type Api = { server: string; secrets: Record<string, string>; places: Record<string, Place> }
/** Opens a file the agent named, from the chat or the workspace. */
export type OpenFile = (name: string) => Buffer

const plainText = (v: unknown) => (v !== null && typeof v === 'object' ? JSON.stringify(v) : String(v))
const missing = (v: unknown) => v === undefined || v === null || v === ''
function pairs(name: string, v: unknown, f: Field): [string, string][] {
  const inner = v !== null && typeof v === 'object' ? Object.entries(v) : null
  if (!inner) return [[name, plainText(v)]]
  if (f.json) return [[name, JSON.stringify(v)]]
  if (f.deep) return inner.flatMap(([k, x]) => pairs(`${name}[${k}]`, x, f))
  if (!Array.isArray(v)) return inner.map(([k, x]) => [k, plainText(x)])
  return f.join ? [[name, v.map(plainText).join(f.join)]] : v.map(x => [name, plainText(x)])
}
/** The address of a request without the user's key, which is also what the user is shown before it is sent. */
export function addressOf(api: Api, op: Operation, args: Json): URL {
  const base = serviceAddress(api.server)
  const root = (op.root ?? base.pathname).replace(/\/+$/, '')
  const path = op.path.replace(/\{([^{}]+)\}/g, (_, name: string) => {
    const f = op.fields.find(f => f.in === 'path' && f.name === name)
    const v = f && args[f.arg]
    if (missing(v)) throw new Error(`"${f?.arg ?? name}" is missing.`)
    return encodeURIComponent(Array.isArray(v) ? v.map(plainText).join(',') : plainText(v))
  })
  // "..", also when written as %2e, would lead to another operation than the one the user allows.
  if (path.split('/').some(s => /^(\.|%2e){1,2}$/i.test(s)))
    throw new Error('That value can not be used in an address.')
  const url = new URL(base.origin + root + path)
  if (url.origin !== base.origin) throw new Error('That is not an address of this service.')
  for (const [k, v] of base.searchParams) url.searchParams.append(k, v)
  for (const f of op.fields)
    if (f.in === 'query' && !missing(args[f.arg]))
      for (const [k, v] of pairs(f.name, args[f.arg], f)) url.searchParams.append(k, v)
  return url
}
function bodyOf(op: Operation, args: Json, open: OpenFile): { body?: BodyInit; type?: string } {
  const type = op.body
  if (!type) return {}
  const file = (v: unknown) => new Uint8Array(open(String(v)))
  const whole = op.fields.find(f => f.in === 'whole')
  const given = op.fields.filter(f => f.in === 'body' && args[f.arg] !== undefined)
  if (whole) {
    const v = args[whole.arg]
    if (v === undefined) return {}
    if (whole.file) return { body: file(v), type: type.includes('*') ? 'application/octet-stream' : type }
    // Small models often write the JSON of a body as text.
    return {
      body: typeof v === 'string' && (!type.includes('json') || /^\s*[[{"]/.test(v)) ? v : JSON.stringify(v),
      type,
    }
  }
  if (type.startsWith('multipart/')) {
    const form = new FormData()
    for (const f of given) {
      if (missing(args[f.arg])) continue
      for (const v of [args[f.arg]].flat())
        if (f.file) form.append(f.name, new Blob([file(v)]), String(v).split('/').pop())
        else if (v && typeof v === 'object')
          form.append(f.name, new Blob([JSON.stringify(v)], { type: 'application/json' }))
        else form.append(f.name, String(v))
    }
    return { body: form } // fetch adds the type with its boundary
  }
  if (type.includes('urlencoded'))
    return {
      type,
      body: new URLSearchParams(
        given
          .filter(f => !missing(args[f.arg]))
          .flatMap(f => pairs(f.name, args[f.arg], { ...f, deep: f.deep || !Array.isArray(args[f.arg]) })),
      ),
    }
  return { body: JSON.stringify(Object.fromEntries(given.map(f => [f.name, args[f.arg]]))), type }
}

/** The files whose contents a call will send, as the agent named them. */
export const filesOf = (op: Operation, args: Json): string[] =>
  op.fields.flatMap(f => (f.file ? [args[f.arg]].flat() : [])).flatMap(v => (missing(v) ? [] : [String(v)]))

export async function callApi(
  api: Api,
  op: Operation,
  args: Json,
  open: OpenFile,
  signal: AbortSignal,
): Promise<Answer> {
  const known = op.fields.map(f => f.arg)
  const strange = Object.keys(args).filter(a => !known.includes(a))
  if (strange.length)
    throw new Error(
      `There is no input called "${strange[0]}". ${known.length ? `The inputs are: ${known.join(', ')}.` : 'This tool takes no input.'}`,
    )
  for (const f of op.fields) if (f.required && args[f.arg] === undefined) throw new Error(`"${f.arg}" is missing.`)
  let url = addressOf(api, op, args)
  const home = url.origin
  const { body, type } = bodyOf(op, args, open)
  const headers = new Headers({ accept: 'application/json, */*;q=0.8' })
  if (type) headers.set('content-type', type)
  for (const f of op.fields)
    if (f.in === 'header' && !missing(args[f.arg])) headers.set(f.name, pairs(f.name, args[f.arg], f)[0][1])
  const secrets = secretHeaders(api.secrets, api.places)
  for (const [name, value] of Object.entries(api.secrets)) {
    const place = api.places[name] ?? 'header'
    const basic = Buffer.from(value).toString('base64')
    if (place === 'query') url.searchParams.set(name, value)
    else if (place === 'header') headers.set(name, value)
    else
      headers.set('authorization', place === 'basic' ? `Basic ${basic}` : `Bearer ${value.replace(/^bearer\s+/i, '')}`)
    if (place === 'basic') secrets.push(basic)
  }
  const clean = (s: string) => hide(s, [...secrets, ...secrets.map(encodeURIComponent)])

  let request: RequestInit = {
    method: op.method,
    headers,
    body,
    signal: AbortSignal.any([signal, AbortSignal.timeout(300_000)]),
  }
  for (let hop = 0; ; hop++) {
    const r = await fetch(url, { ...request, redirect: 'manual' }).catch(e => {
      signal.throwIfAborted()
      throw new Error(clean(unreachable(e, url).message))
    })
    const next = r.status > 300 && r.status < 400 && URL.parse(r.headers.get('location') ?? '', url)
    if (!next) return answer(r, clean)
    await r.body?.cancel()
    // Finished files are often kept elsewhere. The place is told, but nothing of the user's is sent there.
    if (next.origin !== home && request.method === 'GET')
      return { text: clean(`The answer is at ${next.href}`), media: [], links: fileLink(clean(next.href)) }
    if (next.origin !== home || hop > 4)
      throw new Error(
        clean(`The service sends requests on to ${next.origin}, where your key does not go, so it was not followed.`),
      )
    if (r.status === 303 || (r.status < 303 && request.method !== 'GET')) {
      headers.delete('content-type')
      request = { ...request, method: 'GET', body: undefined }
    }
    url = next
  }
}
async function answer(r: Response, clean: (s: string) => string): Promise<Answer> {
  const type = essence(r.headers.get('content-type') ?? '')
  const readable = !type || /^text\/|json|xml|javascript|urlencoded|yaml|csv/.test(type)
  const data = await readUpTo(r, readable ? 60_000_000 : 200_000_000)
  if (!r.ok)
    throw new Error(`The service answered ${r.status}: ${clean(data.toString('utf8')).slice(0, 1500) || r.statusText}`)
  const links: string[] = []
  if (!data.length) return { text: `Done. The service answered ${r.status} and nothing more.`, media: [], links }
  if (readable) {
    const { text, media } = filesInside(data.toString('utf8'))
    const shown = clean(text)
    return { text: shown, media, links: linksIn(shown) }
  }
  try {
    return { text: `The service sent a file (${type}).`, media: [keep(data, type)], links }
  } catch {
    return {
      text: `The service sent a file of ${data.length} bytes, but Alcove can't show the type ${type}.`,
      media: [],
      links,
    }
  }
}
