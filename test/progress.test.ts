// How far a picture or video is, and how long it still takes, with a pretend clock.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const data = (process.env.ALCOVE_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'alcove-prg-')))
after(() => fs.rmSync(data, { recursive: true, force: true }))
const { estimate, Meter } = await import('../server/progress.ts')
type Stage = Parameters<typeof estimate>[0][number]

const graph = {
  a: { class_type: 'UNETLoader', inputs: {} },
  b: { class_type: 'KSampler', inputs: { steps: 10, cfg: 5 } },
  c: { class_type: 'VAEDecodeTiled', inputs: {} },
}
const clip = (file: string): Stage => ({ file, kind: 'video', graph, pixels: 1280 * 704, frames: 73 })
/** Plays a job on a computer where the steps take these times, and returns what the user would see. */
function play(stages: Stage[], seconds: Record<string, number>) {
  let now = 0
  const seen: { share?: number; left?: number; at: number }[] = []
  const meter = new Meter(
    (_t, share, left) => seen.push({ share, left, at: now }),
    () => now,
  )
  meter.plan(stages)
  for (const s of stages) {
    meter.begin(s.file)
    for (const [id, n] of Object.entries(s.graph)) {
      meter.enter(id)
      const steps = Number(n.inputs.steps) || 1
      for (let i = 1; i <= steps; i++) {
        now += seconds[id] / steps
        if (steps > 1) meter.count(i, steps)
        meter.say('x')
      }
    }
    meter.end()
  }
  meter.stop()
  return { seen, total: now }
}
const speed = { a: 4, b: 900, c: 200 }
const job = [clip('video-one.json'), clip('video-two.json')]

test('nothing is promised before this computer has made something', () => {
  assert.equal(estimate(job), null)
  assert.equal(estimate([]), null)
})
test('the first job already shows the time, once its first steps are done', () => {
  const { seen, total } = play(job, speed)
  assert.equal(seen[0].left, undefined, 'loading says nothing about the speed')
  const early = seen[2]
  assert.ok(early.left! > (total - early.at) * 0.5 && early.left! < (total - early.at) * 2, JSON.stringify(early))
  for (let i = 1; i < seen.length; i++) assert.ok(seen[i].share! >= seen[i - 1].share!, 'the bar never goes back')
  assert.ok(seen.at(-1)!.share! <= 0.99 && seen.at(-1)!.share! > 0.9)
})
test('the next job is judged well from the start, and before it starts', () => {
  const known = estimate(job)!
  assert.equal(known.rough, false)
  assert.equal(estimate([...job, clip('video-other.json')])!.rough, true, 'something new is a guess again')
  const before = known.seconds
  assert.ok(Math.abs(before - 2208) < 2208 * 0.05, String(before))
  const { seen, total } = play(job, speed)
  for (const s of seen.slice(1, -1))
    assert.ok(Math.abs(s.left! - (total - s.at)) < total * 0.06, JSON.stringify({ ...s, really: total - s.at }))
  const half = seen.find(s => s.at >= total / 2)!
  assert.ok(Math.abs(half.share! - 0.5) < 0.12, String(half.share))
})
test('steps that are skipped or never planned do no harm', () => {
  const seen: number[] = []
  const meter = new Meter((_t, share) => seen.push(share ?? -1))
  meter.plan(job)
  meter.begin('video-two.json') // the first one was not needed
  meter.cached(['a', 'b'])
  meter.enter('c')
  meter.say('x')
  meter.end()
  meter.begin('something-else.json')
  meter.enter('zzz')
  meter.say('y')
  meter.stop()
  assert.ok(seen[0] > 0.5, String(seen[0]))
  assert.equal(seen[1], -1)
})
