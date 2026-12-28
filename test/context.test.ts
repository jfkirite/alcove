// Long chats still fit the model, and nothing important is dropped.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const data = (process.env.ALCOVE_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'alcove-ctx-')))
after(() => fs.rmSync(data, { recursive: true, force: true }))
const { fit, toMessages } = await import('../server/agent.ts')
type M = ReturnType<typeof fit>[number]
const size = (m: M[]) => JSON.stringify(m).length
const pairs = (m: M[]) => {
  const open = new Set<string>()
  for (const x of m) {
    for (const c of (x.tool_calls ?? []) as { id: string; function: { arguments: string } }[]) {
      open.add(c.id)
      JSON.parse(c.function.arguments)
    }
    if (x.role === 'tool') assert.ok(open.delete(x.tool_call_id!), 'a result without its call')
  }
  assert.equal(open.size, 0, 'a call without its result')
}
const tool = (i: number, name: string, args: object, result: string, media?: string[]) => ({
  type: 'tool' as const,
  id: `t${i}`,
  name,
  args: args as Record<string, unknown>,
  state: 'done' as const,
  result,
  media,
})
test('a long coding turn fits and keeps the request', () => {
  const parts = Array.from({ length: 20 }, (_, i) =>
    tool(i, 'write_file', { path: `f${i}`, content: 'x'.repeat(6000) }, 'Saved'),
  )
  for (const ctx of [16384, 32768]) {
    const m = fit(
      'sys',
      toMessages(
        [
          { role: 'user', parts: [{ type: 'text', text: 'BUILD THE THING' }] },
          ...parts.map(p => ({ role: 'assistant' as const, parts: [p] })),
        ],
        false,
      ),
      [],
      ctx,
    )
    assert.ok(size(m) < ctx * 3.2, String(size(m)))
    assert.match(String(m[1].content), /BUILD THE THING/)
    assert.equal(m[1].role, 'user')
    pairs(m)
  }
})
test('parallel large results and a huge message fit', () => {
  const m = fit(
    'sys',
    toMessages(
      [
        { role: 'user', parts: [{ type: 'text', text: 'GO' }] },
        {
          role: 'assistant',
          parts: Array.from({ length: 6 }, (_, i) => tool(i, 'web_fetch', { url: 'u' }, 'y'.repeat(9000))),
        },
      ],
      false,
    ),
    [],
    8192,
  )
  assert.ok(size(m) < 8192 * 3.2)
  assert.match(String(m[1].content), /^GO/)
  pairs(m)
  assert.ok(size(fit('sys', [{ role: 'user', content: 'z'.repeat(300_000) }], [], 8192)) < 8192 * 3.2)
})
test('pictures and nudges never count as the request', () => {
  const f = '00000000-0000-4000-8000-000000000000.jpg'
  fs.writeFileSync(path.join(process.env.ALCOVE_DATA!, 'media', f), 'x')
  const m = fit(
    'sys',
    toMessages(
      [
        { role: 'user', parts: [{ type: 'text', text: 'THE TASK' }] },
        ...Array.from({ length: 14 }, (_, i) => ({
          role: 'assistant' as const,
          parts: [tool(i, 'browser_look', {}, 'r'.repeat(3000), [f])],
        })),
        { role: 'user', synthetic: true, parts: [{ type: 'text', text: 'Please give your answer now.' }] },
      ],
      true,
    ),
    [],
    8192,
  )
  assert.match(String(m[1].content), /THE TASK/)
  pairs(m)
  assert.ok(!JSON.stringify(m).includes('synthetic'))
})
test('helper words are not replayed as the main agent', () => {
  const m = toMessages(
    [
      {
        role: 'assistant',
        parts: [
          { type: 'text', text: 'HELPER', depth: 1 },
          { type: 'text', text: 'main' },
        ],
      },
    ],
    false,
  )
  assert.equal(m[0].content, 'main')
})
