// Reads what language models send back, and asks the ones at other addresses. Nearly every service speaks the chat
// format of OpenAI, each with its own differences, which are handled here.
import type { ChatMessage, Reply } from './engine.ts'
import { brokenAnswer, explain, reach, serviceOf, textOf } from './providers.ts'
import { hold, note, type Question, type Usage } from './spending.ts'

/** Who listens to the words can say `false` when it was enough. Then the answer ends there. */
type Heard = { onText: (t: string) => unknown; onThinking: (t: string) => void }
type Order = Heard & {
  model: string
  messages: ChatMessage[]
  tools?: unknown[]
  signal: AbortSignal
  say: (s: string) => void
  reply?: string
  overLimit?: (q: Question) => Promise<boolean>
}
type Fail = (error: unknown) => Error
type Tool = { function: { name: string; description?: string; parameters?: unknown } }
type Call = { id: string; type: string; function: { name: string; arguments: string }; extra_content?: Extra }
type Extra = { items?: unknown[] } & Record<string, unknown>

/** The data of a streamed answer, piece by piece. */
async function* pieces(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const dec = new TextDecoder()
  let buf = ''
  const data = (line: string) => (line.startsWith('data:') ? line.slice(5).trim() : '')
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    const lines = (buf + dec.decode(chunk, { stream: true })).split('\n')
    buf = lines.pop()!
    for (const l of lines) if (data(l)) yield data(l)
  }
  if (data(buf)) yield data(buf)
}

export const ENOUGH = 'enough'
/** Collects an answer while it arrives, and passes the words on at once. */
function collect(o: Heard) {
  const r: Reply = { text: '', thinking: '', calls: [], promptTokens: 0, tokens: 0, perSecond: 0, finish: '' }
  let first = 0,
    last = 0,
    count = 0
  const beat = () => {
    count++
    last = Date.now()
    first ||= last
  }
  return {
    r,
    beat,
    write(s: unknown) {
      if (!s || typeof s !== 'string') return
      r.text += s
      if (o.onText(s) === false) r.finish = ENOUGH
    },
    think(s: unknown) {
      if (!s || typeof s !== 'string') return
      r.thinking += s
      o.onThinking(s)
    },
    done() {
      r.tokens ||= count
      if (!r.perSecond && last > first) r.perSecond = r.tokens / ((last - first) / 1000)
      return r
    },
  }
}

type Delta = {
  content?: string | { type: string; text?: string; thinking?: { text?: string }[] }[]
  refusal?: string
  reasoning_content?: string
  reasoning?: string
  reasoning_details?: Detail[]
  tool_calls?: {
    index?: number
    id?: string
    function?: { name?: string; arguments?: string | object }
    extra_content?: Extra
  }[]
}
type Detail = { type?: string; index?: number; text?: string; summary?: string; signature?: string }
type Said = {
  prompt_tokens?: number
  completion_tokens?: number
  input_tokens?: number
  output_tokens?: number
  total_tokens?: number
  /** OpenRouter, in dollars. With a key of the user's own behind it, what that costs comes on top. */
  cost?: number | { total_cost?: number }
  is_byok?: boolean
  cost_details?: { upstream_inference_cost?: number }
  /** Grok. There are 10 billion in a dollar. */
  cost_in_usd_ticks?: number
}
/** What a service says about one answer. Some leave out the reasoning, which only the sum of both then holds. */
export function usageOf(u: Said): Usage {
  const n = (v: unknown) => (typeof v === 'number' && v > 0 && Number.isFinite(v) ? v : 0)
  const input = n(u.prompt_tokens ?? u.input_tokens)
  const output = Math.max(n(u.completion_tokens ?? u.output_tokens), n(u.total_tokens) - input)
  const said = typeof u.cost === 'object' ? u.cost?.total_cost : u.cost
  const cost =
    typeof said === 'number'
      ? n(said) + (u.is_byok ? n(u.cost_details?.upstream_inference_cost) : 0)
      : typeof u.cost_in_usd_ticks === 'number'
        ? n(u.cost_in_usd_ticks) / 1e10
        : undefined
  return { input, output, ...(cost !== undefined && { cost }) }
}
type Chunk = {
  error?: unknown
  usage?: Said | null
  x_groq?: { usage?: Said }
  timings?: { predicted_per_second?: number }
  choices?: { error?: unknown; finish_reason?: string; delta?: Delta; message?: Delta }[]
}
const engineFail: Fail = e =>
  new Error(`The model engine reported: ${(e as { message?: string }).message ?? JSON.stringify(e)}`)

/** Reads an answer in the chat format, streamed or in one piece. */
export async function readChat(res: Response, o: Heard, fail: Fail = engineFail): Promise<Reply> {
  const { r, beat, write, think, done } = collect(o)
  const numbered = new Map<number, Reply['calls'][number]>()
  const details: Detail[] = []
  let began = false,
    ended = false
  const take = (j: Chunk) => {
    const c = j.choices?.[0],
      wrong = j.error ?? c?.error
    if (wrong) throw fail(wrong)
    const usage = j.usage ?? j.x_groq?.usage
    if (usage) {
      r.promptTokens = usage.prompt_tokens ?? 0
      r.tokens = usage.completion_tokens ?? 0
      r.usage = usageOf(usage)
    }
    if (j.timings?.predicted_per_second) r.perSecond = j.timings.predicted_per_second
    if (!c) return
    began = true
    if (c.finish_reason) r.finish = c.finish_reason
    const d = c.delta ?? c.message ?? {}
    if (d.content || d.reasoning_content || d.reasoning || d.tool_calls) beat()
    think(d.reasoning_content ?? d.reasoning)
    if (d.reasoning_content) r.reasoned = true
    for (const p of d.reasoning_details ?? []) addDetail(details, p)
    if (Array.isArray(d.content))
      for (const p of d.content) {
        think(p.thinking?.map(t => t.text ?? '').join(''))
        write(p.text)
      }
    else write(d.content || d.refusal)
    for (const t of d.tool_calls ?? []) {
      const name = t.function?.name,
        args = t.function?.arguments
      // Some services leave the number of a call out, or give every call the same one. A name with a new id starts a new call.
      let call = t.index === undefined ? r.calls.at(-1) : numbered.get(t.index)
      if (!call || (name && call.name && (t.id ? t.id !== call.id : t.index === undefined)))
        r.calls.push((call = { id: '', name: '', args: '' }))
      if (t.index !== undefined) numbered.set(t.index, call)
      call.id ||= t.id ?? ''
      if (name && name !== call.name) call.name += name
      if (args) call.args += typeof args === 'string' ? args : JSON.stringify(args)
      if (t.extra_content) call.extra = { ...(call.extra as object), ...t.extra_content }
    }
  }
  // A service that does not stream answers in one piece.
  if (/application\/json/.test(res.headers.get('content-type') ?? '')) {
    take(JSON.parse(await textOf(res, 30_000_000)))
    ended = began
  } else
    for await (const data of pieces(res.body!)) {
      if (data === '[DONE]') ended = true
      else take(JSON.parse(data))
      if (r.finish === ENOUGH) break
    }
  // Half an answer would pass for a whole one, and a web page for an empty one.
  if (fail !== engineFail && !ended && !r.finish)
    throw began ? new TypeError('ended early') : new SyntaxError('no answer')
  if (details.length) r.echo = { reasoning_details: details }
  return done()
}
/** Pieces of the same thought become one again. Anything encrypted stays as it came. */
function addDetail(all: Detail[], p: Detail) {
  const last = all.at(-1)
  if (!last || last.type !== p.type || last.index !== p.index || !/text|summary/.test(p.type ?? '')) {
    all.push({ ...p })
    return
  }
  if (p.text) last.text = (last.text ?? '') + p.text
  if (p.summary) last.summary = (last.summary ?? '') + p.summary
  if (p.signature) last.signature = p.signature
}

type Item = { type: string; call_id: string; name: string; arguments: string; encrypted_content?: string }
type Late = {
  type?: string
  delta?: string
  item?: Item
  error?: unknown
  response?: {
    error?: unknown
    incomplete_details?: { reason?: string }
    usage?: Said
  }
}
/** Reads an answer in the newer format of OpenAI, which its recent models need for tools. */
async function readResponses(res: Response, o: Heard, fail: Fail): Promise<Reply> {
  const { r, beat, write, think, done } = collect(o)
  let thoughts: unknown[] = [] // encrypted, and wanted back right before what followed them
  for await (const data of pieces(res.body!)) {
    if (r.finish === ENOUGH) break
    if (data === '[DONE]') continue
    const e = JSON.parse(data) as Late
    if (e.delta) beat()
    if (e.type === 'response.output_text.delta' || e.type === 'response.refusal.delta') write(e.delta)
    else if (/^response\.reasoning(_summary)?_text\.delta$/.test(e.type ?? '')) think(e.delta)
    else if (e.type === 'response.output_item.done' && e.item) {
      const i = e.item
      if (i.type === 'reasoning' && i.encrypted_content) thoughts.push(i)
      else if (i.type === 'function_call') {
        r.calls.push({
          id: i.call_id,
          name: i.name,
          args: i.arguments,
          ...(thoughts.length && { extra: { items: thoughts } }),
        })
        thoughts = []
      } else if (i.type === 'message' && thoughts.length) {
        r.echo = { items: [...((r.echo?.items as unknown[]) ?? []), ...thoughts] }
        thoughts = []
      }
    } else if (e.type === 'error' || e.type === 'response.failed') throw fail(e.error ?? e.response?.error ?? e)
    else if (e.type === 'response.completed' || e.type === 'response.incomplete') {
      r.promptTokens = e.response?.usage?.input_tokens ?? 0
      r.tokens = e.response?.usage?.output_tokens ?? 0
      if (e.response?.usage) r.usage = usageOf(e.response.usage)
      const why = e.response?.incomplete_details?.reason
      r.finish = !why ? 'stop' : why === 'max_output_tokens' ? 'length' : why
    }
  }
  if (!r.finish) throw new TypeError('ended early')
  return done()
}

/**
 * What some services refuse, told by their own words, and the way around it. Each is found out once per model and
 * remembered until the app closes, so every service gets only what all of them accept until it asks for more.
 */
const FIXES = {
  /** OpenAI's recent models use tools only at another address. */
  responses: /v1\/responses|not a chat model/i,
  /** Older servers can't count while they stream. */
  usage: /stream_options|include_usage/i,
  /** DeepSeek wants the reasoning of every earlier answer, also of those another model wrote. */
  reasons: /reasoning_content.*(must|missing|required)|(must|missing|required).*reasoning_content/is,
  /** Extras are not welcome, not even the service's own. */
  plain: /reasoning_content|reasoning_details|extra_content/i,
  /** Some Mistral models want an answer between the result of a tool and the next message. */
  order: /after role|roles? must alternate/i,
  /** Not every model can use tools. */
  tools:
    /(not|n't) support \W?(tools?\b|function.?call)|\b(tools|(tool|function).?(use|call\w*))\W{0,2} (is|are) (not supported|unsupported)|no endpoints found that support tool|tool choice requires/i,
}
type Fix = keyof typeof FIXES
const learned = new Map<string, Set<Fix>>()

/** Tool names from other programs can have signs that some services refuse, and steps of other agents can be long. */
const safe = (name: string) => name.replace(/[^\w-]/g, '_').slice(0, 64) || 'step'
/** Some services refuse every message when one tool leaves out what the standard lets it leave out. */
function inputs(given: unknown) {
  const p = JSON.parse(JSON.stringify(given ?? {}), (_, v) =>
    [v?.type].flat().includes('array') && v.items === undefined ? { ...v, items: {} } : v,
  )
  return { ...p, type: 'object', properties: p.properties ?? {} }
}

export async function askCloud(o: Order): Promise<Reply> {
  const s = serviceOf(o.model)
  if (!s) throw new Error('That cloud model is no longer set up. Pick another one in the prompt box.')
  const fixes = learned.get(s.source) ?? new Set<Fix>()
  learned.set(s.source, fixes)
  const all = (o.tools ?? []) as Tool[]
  const names = new Map(all.map(t => [safe(t.function.name), t.function.name]))
  await hold(s, o.reply ?? '', lettersIn([o.messages, all]), o.overLimit)
  for (;;) {
    const late = fixes.has('responses'),
      tools = fixes.has('tools')
        ? []
        : all.map(({ function: f, ...t }) => ({
            ...t,
            function: { ...f, name: safe(f.name), parameters: inputs(f.parameters) },
          }))
    const body = late ? responsesBody(s.model, o.messages, tools) : chatBody(s.model, o.messages, tools, fixes)
    const res = await reach(s, late ? '/responses' : '/chat/completions', o.signal, body)
    if (res.ok && res.body) {
      if (all.length && !tools.length) o.say(`${s.title} can't use tools, so it answers without them`)
      const fail: Fail = e =>
        explain(s, Number((e as { code?: unknown }).code) || 0, JSON.stringify(e), undefined, s.title)
      try {
        const r = await (late ? readResponses : readChat)(res, o, fail)
        note(s, o.reply ?? '', { usage: r.usage, cut: r.finish === ENOUGH })
        for (const c of r.calls) c.name = names.get(c.name) ?? c.name
        return { ...r, from: s.source }
      } catch (e) {
        note(s, o.reply ?? '', { cut: true })
        throw brokenAnswer(s, e, o.signal)
      }
    }
    const said = await textOf(res).catch(() => '')
    const next = [401, 402, 403, 429].includes(res.status)
      ? undefined
      : (Object.keys(FIXES) as Fix[]).find(
          f => !fixes.has(f) && FIXES[f].test(said) && (f !== 'tools' || tools.length > 0),
        )
    if (!next) throw explain(s, res.status, said, res.headers, s.title)
    fixes.add(next)
  }
}

/** About how much is sent. A picture is long as text, but counts like about a page. */
const lettersIn = (all: unknown) =>
  JSON.stringify(all, (_, v) => (typeof v === 'string' && v.startsWith('data:') ? ' '.repeat(4000) : v)).length

const callsOf = (m: ChatMessage) => (m.tool_calls ?? []) as Call[]
/** The usual chat format, with only the fields every service knows, and what this one asked to get back. */
function chatBody(model: string, from: ChatMessage[], tools: Tool[], fixes: Set<Fix>) {
  const messages: object[] = []
  let before = ''
  for (const { synthetic: _s, echo, ...m } of from) {
    if (fixes.has('order') && m.role === 'user' && /user|tool/.test(before))
      messages.push({ role: 'assistant', content: 'OK' })
    before = m.role
    // Thoughts in OpenAI's newer format mean nothing in this one.
    const { items: _i, ...back } = (!fixes.has('plain') && echo) || {}
    const calls = callsOf(m).map(({ extra_content: extra, ...c }) => ({
      ...c,
      function: { ...c.function, name: safe(c.function.name) },
      ...(extra && !extra.items && !fixes.has('plain') && { extra_content: extra }),
    }))
    messages.push({
      ...m,
      ...(calls.length > 0 && { content: m.content || null, tool_calls: calls }),
      ...(fixes.has('reasons') && m.role === 'assistant' && { reasoning_content: '' }),
      ...back,
    })
  }
  return {
    model,
    messages,
    stream: true,
    ...(!fixes.has('usage') && { stream_options: { include_usage: true } }),
    ...(tools.length > 0 && { tools }),
  }
}
/** The newer format of OpenAI. `store: false` keeps the chat out of the history it would otherwise save. */
function responsesBody(model: string, from: ChatMessage[], tools: Tool[]) {
  const input: unknown[] = []
  for (const m of from) {
    if (m.role === 'tool') input.push({ type: 'function_call_output', call_id: m.tool_call_id, output: m.content })
    else if (m.role === 'user') input.push({ role: 'user', content: inputOf(m.content) })
    else if (m.role === 'assistant') {
      input.push(...((m.echo?.items as unknown[]) ?? []))
      if (m.content) input.push({ role: 'assistant', content: m.content })
      for (const c of callsOf(m))
        input.push(...(c.extra_content?.items ?? []), {
          type: 'function_call',
          call_id: c.id,
          name: safe(c.function.name),
          arguments: c.function.arguments,
        })
    }
  }
  return {
    model,
    instructions:
      from
        .filter(m => m.role === 'system')
        .map(m => m.content)
        .join('\n\n') || undefined,
    input,
    stream: true,
    store: false,
    ...(tools.length > 0 && { tools: tools.map(t => ({ type: 'function', ...t.function, strict: false })) }),
  }
}
const inputOf = (content: unknown) =>
  Array.isArray(content)
    ? (content as { type: string; text?: string; image_url?: { url: string } }[]).map(p =>
        p.type === 'image_url'
          ? { type: 'input_image', image_url: p.image_url?.url }
          : { type: 'input_text', text: p.text },
      )
    : content
