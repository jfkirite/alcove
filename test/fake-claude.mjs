// A pretend `claude -p --output-format stream-json`.
import fs from 'node:fs'

const signedOut = fs.readFileSync(0, 'utf8').includes('LOGIN')
const lines = signedOut
  ? [{ type: 'result', is_error: true, result: 'Not logged in · Please run /login' }]
  : [
      { type: 'stream_event', event: { delta: { type: 'text_delta', text: 'Hi' } } },
      { type: 'result', is_error: false, total_cost_usd: 0.0123 },
    ]
for (const l of lines) console.log(JSON.stringify(l))
process.exitCode = signedOut ? 1 : 0
