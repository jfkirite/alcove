// A pretend codex that notes how it was started and replays the lines of `codex exec --json`.
import fs from 'node:fs'

const input = fs.readFileSync(0, 'utf8')
const log = m => fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(m) + '\n')
log({ args: process.argv.slice(2), input, cwd: process.cwd() })
const text = input.split("The user's new message:\n").at(-1)
const line = m => process.stdout.write(JSON.stringify(m) + '\n')
const item = (type, item) => line({ type: `item.${type}`, item })

line({ type: 'thread.started', thread_id: '0199a213-81c0-7800-8aa1-bbab2a035a53' })
line({ type: 'turn.started' })
if (text.includes('WAIT')) {
  item('started', { id: 'item_0', type: 'command_execution', command: 'sleep 300', status: 'in_progress' })
  process.on('SIGINT', () => {
    log({ signal: 'SIGINT' })
    process.exit(130)
  })
  setInterval(() => {}, 1000)
} else if (text.includes('LOGIN')) {
  line({ type: 'error', message: 'Reconnecting... 1/5' })
  line({
    type: 'turn.failed',
    error: { message: 'unexpected status 401 Unauthorized: Missing bearer or basic authentication in header' },
  })
  process.exitCode = 1
} else if (text.includes('LIMIT')) {
  const message = JSON.stringify({ type: 'error', status: 400, error: { message: 'You have reached your limit.' } })
  line({ type: 'error', message })
  line({ type: 'turn.failed', error: { message } })
  process.exitCode = 1
} else if (text.includes('CRASH')) {
  console.error('thread main panicked')
  process.exitCode = 101
} else {
  process.stdout.write('not a json line\n')
  item('completed', { id: 'item_0', type: 'reasoning', text: '**Looking around**' })
  item('completed', { id: 'item_1', type: 'agent_message', text: 'I will look first.' })
  const todo = (type, a, b) =>
    item(type, {
      id: 'item_2',
      type: 'todo_list',
      items: [
        { text: 'Look', completed: a },
        { text: 'Change', completed: b },
      ],
    })
  todo('started', false, false)
  const ls = { id: 'item_3', type: 'command_execution', command: 'bash -lc ls' }
  item('started', { ...ls, aggregated_output: '', exit_code: null, status: 'in_progress' })
  item('completed', { ...ls, aggregated_output: 'a.txt\n', exit_code: 0, status: 'completed' })
  const bad = { id: 'item_4', type: 'command_execution', command: 'false' }
  item('completed', { ...bad, aggregated_output: 'no\n', exit_code: 1, status: 'failed' })
  todo('updated', true, false)
  const one = [{ path: `${process.cwd()}/src/new_file.ts`, kind: 'add' }]
  item('completed', { id: 'item_5', type: 'file_change', changes: one, status: 'completed' })
  const two = [
    { path: `${process.cwd()}/a.txt`, kind: 'update' },
    { path: `${process.cwd()}/b.txt`, kind: 'delete' },
  ]
  item('completed', { id: 'item_6', type: 'file_change', changes: two, status: 'failed' })
  const mcp = { id: 'item_7', type: 'mcp_tool_call', server: 'docs', tool: 'search', arguments: { q: 'x' } }
  item('started', { ...mcp, result: null, error: null, status: 'in_progress' })
  const result = { content: [{ type: 'text', text: 'found' }], structured_content: null }
  item('completed', { ...mcp, result, error: null, status: 'completed' })
  const search = { id: 'item_8', type: 'web_search', call_id: 'ws_1' }
  item('started', { ...search, query: '', action: { type: 'other' } })
  item('completed', { ...search, query: 'node sqlite', action: { type: 'search', query: 'node sqlite' } })
  item('completed', { id: 'item_9', type: 'error', message: 'A setting is old.', severity: 'warning' })
  item('completed', { id: 'item_10', type: 'tool_call', tool: 'view_image' })
  item('completed', { id: 'item_11', type: 'something_new', value: 1 })
  todo('completed', true, true)
  item('completed', { id: 'item_12', type: 'agent_message', text: 'Finished.' })
  const usage = { input_tokens: 24763, cached_input_tokens: 24448, output_tokens: 122, reasoning_output_tokens: 0 }
  line({ type: 'turn.completed', usage })
}
