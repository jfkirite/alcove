// How far a picture or video is, and how long it still takes. Every run teaches it the real speed of this computer.
import fs from 'node:fs'
import path from 'node:path'
import { DATA } from './config.ts'

type Node = { class_type: string; inputs: Record<string, unknown> }
/** One workflow of a job, such as the first picture or the second clip. */
export type Stage = {
  file: string
  kind: 'image' | 'video'
  graph: Record<string, Node>
  pixels: number
  frames: number
}
/** Text for the user, the share that is done from 0 to 1, the seconds that are left, and whether those are a rough guess. */
export type Tell = (text: string, share?: number, left?: number, rough?: boolean) => void

/** Seconds a step takes on a small graphics card. Until this computer's own speed is known, only the proportions count. */
function usual(n: Node, s: Stage): number {
  const million = (s.pixels * s.frames) / 1e6
  const picture = s.kind === 'image'
  if (/KSampler/.test(n.class_type)) {
    const steps = Number(n.inputs.steps) || 8
    const twice = Number(n.inputs.cfg) > 1 ? 2 : 1
    return steps * twice * (picture ? 2.3 : 0.107) * million ** 1.25
  }
  if (/^VAE(En|De)code/.test(n.class_type)) return (picture ? 4.3 : 2.1) * million
  if (n.class_type === 'Describe') return 8
  return /CLIPTextEncode/.test(n.class_type) ? 3 : /Loader/.test(n.class_type) ? 0.5 : 0.2
}

const FILE = path.join(DATA, 'timings.json')
/** How this computer compares with the usual time: 2 means twice as long. */
let learned: Record<string, number> = {}
try {
  learned = JSON.parse(fs.readFileSync(FILE, 'utf8'))
} catch {
  /* nothing made yet */
}
const key = (s: Stage, id: string) => `${s.file}/${id}`
const WORTH = 5 // shorter steps, such as loading a file, say nothing about the speed of the card
const mean = (l: number[]) => (l.length ? Math.exp(l.reduce((n, x) => n + Math.log(x), 0) / l.length) : undefined)
/** The speed of steps that have not run here yet, judged by those that have. */
const pace = (kind: Stage['kind']) =>
  mean(Object.entries(learned).flatMap(([k, v]) => (k.startsWith(kind + '-') ? [v] : [])))
const expected = (s: Stage, id: string, now?: number) =>
  usual(s.graph[id], s) * (learned[key(s, id)] ?? now ?? pace(s.kind) ?? 1)

/** Whether some of the work was never timed on this computer. */
const untried = (stages: Stage[]) =>
  stages.some(s => Object.keys(s.graph).some(id => usual(s.graph[id], s) >= WORTH && !learned[key(s, id)]))
/** The time for a whole job, or null while this computer's speed is unknown. */
export function estimate(stages: Stage[]): { seconds: number; rough: boolean } | null {
  if (!stages.length || stages.some(s => pace(s.kind) === undefined)) return null
  const seconds = stages.reduce((n, s) => n + Object.keys(s.graph).reduce((m, id) => m + expected(s, id), 0), 0)
  return { seconds, rough: untried(stages) }
}

export class Meter {
  private stages: Stage[] = []
  private at = -1
  private done = new Set<string>()
  private node = ''
  private since = 0
  private step = 0
  private steps = 0
  private ratios: number[] = []
  private shown = 0
  private rough = false
  private text = ''
  private timer: NodeJS.Timeout | undefined
  private tell: Tell
  private clock: () => number
  constructor(tell: Tell, clock: () => number = () => Date.now() / 1000) {
    this.tell = tell
    this.clock = clock
  }
  plan(stages: Stage[]) {
    this.stages = stages
    this.rough = untried(stages)
    this.timer = setInterval(() => this.show(), 1000)
    this.timer.unref()
  }
  stop() {
    clearInterval(this.timer)
  }
  say(text: string) {
    this.text = text
    this.show()
  }
  /** Moves on to the stage for this workflow. Stages that turned out not to be needed are passed over. */
  begin(file: string) {
    this.leave()
    const next = this.stages.findIndex((s, i) => i > this.at && s.file === file)
    this.at = next < 0 ? this.stages.length : next
    this.done.clear()
  }
  cached(ids: string[]) {
    for (const id of ids) this.done.add(id)
  }
  enter(id: string) {
    this.leave()
    this.node = id
    this.since = this.clock()
    this.step = this.steps = 0
  }
  count(step: number, steps: number) {
    ;[this.step, this.steps] = [step, steps]
  }
  /** The stage is over: what its steps took is remembered for the next time. */
  end() {
    this.leave()
    const s = this.stages[this.at]
    if (s) for (const id of Object.keys(s.graph)) this.done.add(id)
    try {
      fs.writeFileSync(FILE, JSON.stringify(learned))
    } catch {
      /* only an estimate is lost */
    }
  }
  private leave() {
    const s = this.stages[this.at]
    const { node } = this
    this.node = ''
    if (!s?.graph[node]) return
    this.done.add(node)
    if (usual(s.graph[node], s) < WORTH) return
    const ratio = Math.max(0.01, (this.clock() - this.since) / usual(s.graph[node], s))
    this.ratios.push(ratio)
    const before = learned[key(s, node)]
    learned[key(s, node)] = before ? Math.sqrt(before * ratio) : ratio
  }
  /** Seconds for the step going on now: what it takes in all, and what is left of it. */
  private current(s: Stage): { all: number; left: number } {
    const passed = this.clock() - this.since
    const all = expected(s, this.node, mean(this.ratios))
    if (this.step > 0 && this.steps > 1) {
      // The first steps also load the model, so what is known from before keeps some weight.
      const measured = (passed / this.step) * this.steps
      const trust = this.step / (this.step + (learned[key(s, this.node)] ? 2 : 0.5))
      const whole = measured * trust + Math.max(all, passed) * (1 - trust)
      return { all: Math.max(whole, passed), left: Math.max(0, (whole * (this.steps - this.step)) / this.steps) }
    }
    return { all: Math.max(all, passed), left: Math.max(all * 0.04, all - passed) }
  }
  private show() {
    if (!this.text) return
    const s = this.stages[this.at]
    if (!s) return this.tell(this.text)
    const now = this.node && s.graph[this.node] ? this.current(s) : undefined
    const running =
      now && this.step > 0 && usual(s.graph[this.node], s) >= WORTH ? now.all / usual(s.graph[this.node], s) : undefined
    const guess = mean(running ? [...this.ratios, running] : this.ratios)
    const sum = (st: Stage, ids: string[]) => ids.reduce((n, id) => n + expected(st, id, guess), 0)
    const ids = Object.keys(s.graph)
    const before = this.stages.slice(0, this.at).reduce((n, st) => n + sum(st, Object.keys(st.graph)), 0)
    const after = this.stages.slice(this.at + 1).reduce((n, st) => n + sum(st, Object.keys(st.graph)), 0)
    const finished = sum(
      s,
      ids.filter(id => this.done.has(id)),
    )
    const waiting = sum(
      s,
      ids.filter(id => !this.done.has(id) && id !== this.node),
    )
    const left = (now?.left ?? 0) + waiting + after
    const past = before + finished + (now ? now.all - now.left : 0)
    this.shown = Math.max(this.shown, Math.min(0.99, past / (past + left)))
    const known = guess !== undefined || this.stages.slice(this.at).every(st => pace(st.kind) !== undefined)
    this.tell(this.text, this.shown, known ? left : undefined, this.rough || undefined)
  }
}
