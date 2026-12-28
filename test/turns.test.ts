// What is said before a message is sent again: it goes to what wrote the answer, whatever the prompt box is set to now.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { How, Message, Mode, Part, State } from '../web/src/api.ts'
import type { Choice } from '../web/src/choice.ts'
import { turnsOf } from '../web/src/turns.ts'

const text = (t: string): Part[] => [{ type: 'text', text: t }]
const picture: Part = { type: 'image', file: 'a.png' }
const cloud = (id: string, where: string) => ({ id, name: id, provider: 'Acme', where, vision: true })
const state = {
  settings: { chatModel: '', codeModel: '', fullAccess: false },
  models: [
    { id: 'blind', name: 'blind', vision: false },
    { id: 'sees', name: 'sees', vision: true },
  ],
  auto: { chat: 'blind', work: 'blind', see: 'sees' },
  cloud: [cloud('far', 'cloud'), cloud('home', 'home'), cloud('near', 'here')],
  harnesses: [
    { id: 'alcove', ready: true },
    { id: 'hermes', ready: true },
    { id: 'claude-code', ready: true, cloud: true, warning: 'It goes to Anthropic.' },
  ],
}
type Case = { how?: Partial<How>; answer?: Part[] | null; mode?: Mode; now?: Partial<Choice>; full?: boolean }
/** What the form says for one message and its answer. The prompt box is set to the model on this computer. */
function notice(o: Case, asked = text('Hi'), pictures = asked.some(p => p.type === 'image')) {
  const { how, answer = text('Hello'), mode = how?.mode ?? 'chat', now, full = false } = o
  const messages = [{ id: 'q', parts: asked }, ...(answer ? [{ id: 'a', parts: answer }] : [])] as Message[]
  const nothing = () => {}
  return turnsOf({
    state: {
      ...state,
      settings: { ...state.settings, fullAccess: full },
      chats: [{ id: 'c', mode }],
    } as unknown as State,
    choice: { mode, picks: {}, harness: 'alcove', ...now } as Choice,
    chat: { chatId: 'c', messages, how: how ? { a: { mode: 'chat', harness: 'alcove', ...how } } : {} } as never,
    ...{ stay: nothing, onStart: nothing, onDone: nothing, onError: nothing },
  }).notice(messages[0], pictures)
}
const FAR = 'This chat, and the files and tool results it uses, are sent to Acme.'

test('the service that wrote the answer is named, although the prompt box is set to this computer', () => {
  assert.equal(notice({ how: { model: 'far' } }), FAR)
  assert.match(notice({ how: { model: 'home' } }), /sent to Acme on your home network\.$/)
  for (const model of ['blind', 'near', 'deleted', 'cloud:deleted']) assert.equal(notice({ how: { model } }), '', model)
  const picks = { chat: 'far', work: 'far' }
  assert.equal(notice({ how: { model: 'blind' }, now: { picks } }), '', 'the prompt box does not count')
  assert.equal(notice({ how: { model: 'far', mode: 'agent', flow: 'f' } }), FAR)
})
test('with Full access it says that any file can go there', () => {
  assert.match(notice({ how: { model: 'far', mode: 'code' }, full: true }), /Acme\. With Full access, .* any file/)
  assert.equal(notice({ how: { model: 'far' }, full: true }), FAR)
  assert.equal(notice({ how: { model: 'blind', mode: 'code' }, full: true }), '')
})
test('another agent says its own warning, and one that works here says nothing', () => {
  const how = { mode: 'code', model: 'blind' } as const
  assert.equal(notice({ how: { ...how, harness: 'claude-code' } }), 'It goes to Anthropic.')
  assert.equal(notice({ how: { ...how, harness: 'hermes', model: 'far' } }), '')
  assert.equal(notice({ how: { ...how, harness: 'gone' } }), '')
})
test('pictures and videos are always made here', () => {
  const made: Part = { type: 'tool', id: 't', name: 'generate_image', args: {}, state: 'done' }
  for (const mode of ['image', 'video'] as const)
    assert.equal(notice({ how: { mode, model: 'far' }, answer: [made] }), '')
  assert.equal(notice({ answer: [made], mode: 'image', now: { picks: { work: 'far' } } }), '')
})
test('a picture that is added goes to a model that can see, which can be a service', () => {
  const now = { picks: { chat: 'far' } }
  assert.equal(notice({ how: { model: 'blind' }, now }, text('Hi'), true), FAR)
  assert.equal(notice({ how: { model: 'sees' }, now }, text('Hi'), true), '')
  assert.equal(notice({ how: { model: 'blind' }, now }, [picture], true), '', 'it had one before')
})
test('for answers from before version 0.5.0 the prompt box counts', () => {
  assert.equal(notice({ now: { picks: { chat: 'far' } } }), FAR)
  assert.equal(notice({}), '')
  assert.equal(notice({ mode: 'code', now: { harness: 'claude-code' } }), 'It goes to Anthropic.')
  // The kind of work is that of the chat, also when the prompt box shows another one.
  assert.equal(notice({ mode: 'chat', now: { mode: 'code', harness: 'claude-code' } }), '')
  assert.equal(notice({ mode: 'chat', now: { mode: 'image', picks: { work: 'far' } } }), FAR)
  assert.equal(notice({ mode: 'image', now: { picks: { work: 'far' } } }), FAR, 'words after a picture')
  assert.equal(notice({ answer: null, mode: 'image', now: { picks: { work: 'far' } } }), '')
})
