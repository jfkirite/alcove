// Asking again: another answer to a message, a changed message, and going between the versions of a place in the chat.
import { api, type How, type Message, type Part, type State } from './api.ts'
import { agentInUse, callIt, isCloud, modelInUse, noticeOf, sentTo, sizeOf, type Choice } from './choice.ts'
import type { useChat } from './hooks.ts'

type Change = { text: string; images: string[] }
type Other = { value: string; label: string; note: string; tag?: string }
export type Turns = {
  /** A reply is being written, so nothing can take the place of anything now. */
  busy: boolean
  /** The first message of every version in the place of this one, oldest first. Empty when there is only one. */
  versions: (id: string) => string[]
  show: (message: string) => void
  /** False when it did not work. */
  again: (message: string, more?: { change?: Change; picked?: string }) => Promise<boolean>
  /** What has to be known before this message is sent again: where it goes. Empty when it stays on this computer. */
  notice: (asked: Message, pictures: boolean) => string
  /** A flow answered it, and a flow can't take pictures. */
  onlyText: (asked: Message) => boolean
  /** The name of what wrote an answer, if that is known. */
  writer: (answer: string) => string
  /** The other models that can answer a message. */
  others: (asked: Message, answer: Message) => Other[]
}

/** Pictures and videos that the user asked for directly. No language model wrote these. */
const made = (parts: Part[]) =>
  parts[0]?.type === 'tool' && parts[0].name.startsWith('generate_') && !parts.some(p => p.type === 'stats')

const hasPicture = (m: Message) => m.parts.some(p => p.type === 'image')

type Props = {
  state: State
  choice: Choice
  chat: ReturnType<typeof useChat>
  /** Keeps the place in the chat. */
  stay: () => void
  onStart: () => void
  onDone: () => void
  onError: (e: unknown) => void
}
export function turnsOf({ state, choice, chat, stay, onStart, onDone, onError }: Props): Turns {
  const models = [...state.models, ...state.cloud]
  const answerTo = (asked: Message) => chat.messages[chat.messages.findIndex(m => m.id === asked.id) + 1]
  const agentOf = (how?: How) => state.harnesses.find(h => h.id === how?.harness)
  /** Does something with this chat and shows the outcome, unless the user went to another one meanwhile. */
  const change = async (path: string, body: object) => {
    const mine = chat.visit.current
    const here = () => mine === chat.visit.current
    try {
      await api(`chats/${chat.chatId}/${path}`, body)
      if (here()) await chat.load(chat.chatId)
      return true
    } catch (e) {
      if (here()) onError(e)
      return false
    } finally {
      onDone()
    }
  }
  return {
    busy: chat.busy,
    versions: id => chat.versions[id] ?? [],
    show(message) {
      stay()
      void change('show', { message })
    },
    async again(message, { change: changed, picked } = {}) {
      // A second press, before the first one has reached the server.
      const mine = chat.visit.current
      if (chat.asking.current === mine) return false
      chat.asking.current = mine
      onStart()
      const done = await change('again', {
        ...{ message, picked, ...changed },
        // For what is not known about the earlier answer. What it may reach is always as the prompt box says now.
        model: modelInUse(state, choice, !!changed?.images.length)?.id,
        harness: agentInUse(state, choice).id,
        size: sizeOf(choice),
        web: choice.web,
        desktop: choice.mode === 'agent' && choice.desktop,
      })
      if (chat.asking.current === mine) chat.asking.current = -1
      return done
    },
    notice(asked, pictures) {
      // again.ts sends it to what wrote the answer, and the prompt box can be set to something else by now. Only what is
      // not known about that answer is as the prompt box says.
      const answer = answerTo(asked)
      const how = answer && chat.how[answer.id]
      const now = () => modelInUse(state, choice, pictures)
      if (!how) {
        const mode = state.chats.find(c => c.id === chat.chatId)?.mode ?? choice.mode
        if (answer ? made(answer.parts) : mode === 'image' || mode === 'video') return ''
        const works = mode === 'code' || mode === 'agent'
        return noticeOf(state, works ? mode : 'chat', works ? agentInUse(state, choice) : state.harnesses[0], now())
      }
      const model = models.find(m => m.id === how.model)
      const blind = pictures && !hasPicture(asked) && model && !isCloud(model) && !model.vision
      return noticeOf(state, how.mode, agentOf(how), blind || !how.model ? now() : model)
    },
    onlyText(asked) {
      const answer = answerTo(asked)
      const first = answer?.parts[0]
      // In chats from before version 0.5.0 only the answer itself says it.
      return !!chat.how[answer?.id]?.flow || (first?.type === 'step' && first.title.startsWith('Step 1 of '))
    },
    writer(answer) {
      const how = chat.how[answer]
      const agent = agentOf(how)
      if (agent?.cloud) return agent.name
      const model = how && models.find(m => m.id === how.model)
      return model && how.mode !== 'image' && how.mode !== 'video' ? callIt(model) : ''
    },
    others(asked, answer) {
      if (made(answer.parts)) return []
      const how = chat.how[answer.id]
      const pictures = hasPicture(asked)
      const sight = (sees: boolean) => (pictures && !sees ? "can't see the picture" : sees ? 'sees pictures' : '')
      const sentence = (words: string) => words && `${words[0].toUpperCase()}${words.slice(1)}.`
      const used = agentOf(how)?.cloud ? '' : how?.model
      return models
        .filter(m => m.id !== used)
        .map(m =>
          isCloud(m)
            ? {
                ...{ value: m.id, label: m.name, tag: m.where === 'cloud' ? 'cloud' : undefined },
                note: [sentTo(m) || `${m.provider}, on this computer.`, sentence(sight(m.vision))]
                  .filter(Boolean)
                  .join(' '),
              }
            : {
                ...{ value: m.id, label: m.name },
                note: [`${m.sizeGb.toFixed(1)} GB`, sight(m.vision)].filter(Boolean).join(', '),
              },
        )
    },
  }
}
