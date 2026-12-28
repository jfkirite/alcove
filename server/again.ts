// Answers a message once more, or a changed message in its place. What was there before is kept as another version.
import { BUSY, runFlow, runFor, send, type Instead, type Run } from './agent.ts'
import { getMessages, howOf, listFlows, showVersion, type Chat, type How, type Message, type Part } from './db.ts'
import { listModels } from './engine.ts'
import { isCloud } from './providers.ts'
import type { Switches } from './tools.ts'

/** How an answer was asked for. In chats from before version 0.5.0 that has to be read from the answer itself. */
function before(chat: Chat, answer?: Message): Partial<How> {
  const known = answer && howOf(chat.id)[answer.id]
  if (known) return known
  const first = answer?.parts[0]
  if (first?.type === 'step' && /^Step 1 of \d+: /.test(first.title))
    throw new Error('This answer came from a flow. Open Flows and run it again there.')
  if (first?.type === 'tool' && /^generate_(image|video)$/.test(first.name)) {
    const { prompt: _p, image: _i, ...size } = first.args
    return { mode: first.name === 'generate_image' ? 'image' : 'video', size }
  }
  const pictures = chat.mode === 'image' || chat.mode === 'video'
  return { mode: answer && pictures ? 'chat' : chat.mode }
}

type Wanted = {
  message: string
  /** The changed message. Without it, the message stays and only the answer is new. */
  parts?: Part[]
  /** A model picked for this answer. */
  picked: string
  /** What the prompt box is set to now, for what is not known about the earlier answer. */
  now: { model: string; harness: string; size?: object }
  switches: Switches
}
export async function again(
  chat: Chat,
  w: Wanted,
  choose: (model: string, mode: string, pictures: boolean) => Promise<string>,
): Promise<Run> {
  if (runFor(chat.id)) throw new Error(BUSY)
  const list = getMessages(chat.id),
    at = list.findIndex(m => m.id === w.message && m.role === 'user')
  if (at < 0) throw new Error('That message is not in this chat any more. Open the chat again.')
  const old = list[at].parts,
    parts = w.parts ?? old,
    how = before(chat, list[at + 1]),
    mode = how.mode!
  // Sending a message without a change asks for another answer, not for a second copy of the message.
  const same = JSON.stringify(parts) === JSON.stringify(old)
  const instead: Instead = { follows: same ? w.message : (list[at - 1]?.id ?? ''), same }
  const pictures = (list: Part[]) => list.some(p => p.type === 'image')
  // A model that can't see was fine until the message got a picture.
  const blind = pictures(parts) && !pictures(old) && listModels().some(m => m.id === how.model && !m.vision)
  const model = await choose(w.picked || (blind ? '' : how.model) || w.now.model, mode, pictures(parts))
  if (how.flow) {
    const flow = listFlows().find(f => f.id === how.flow)
    if (!flow) throw new Error('The flow that wrote this answer was deleted, so it can not run again.')
    if (pictures(parts)) throw new Error('A flow can only take text. Remove the picture.')
    const text = parts.map(p => (p.type === 'text' ? p.text : '')).join('')
    return runFlow(chat, flow, text, model, w.switches, instead)
  }
  const works = mode === 'code' || mode === 'agent'
  let harness = works ? (how.harness ?? w.now.harness) : 'alcove'
  // Other agents bring their own model, so a picked one is for the built-in agent. Only Hermes works with those here.
  if (w.picked && (harness !== 'hermes' || isCloud(model))) harness = 'alcove'
  return send(chat, parts, { mode, model, harness, switches: w.switches, size: how.size ?? w.now.size }, instead)
}

/** Shows the version of a chat that a message is in. */
export function show(chat: Chat, message: string) {
  if (getMessages(chat.id).some(m => m.id === message)) return
  if (runFor(chat.id)) throw new Error(BUSY)
  showVersion(chat.id, message)
}
