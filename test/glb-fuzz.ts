// Spoils a good 3D model in thousands of ways, and loads and plays every one that the check lets through. It runs on its
// own, started by media.test.ts, because a model that makes the 3D library hang can only be stopped from outside.
import fs from 'node:fs'
import { PerspectiveCamera, Scene, WebGLRenderer } from 'three'
import { readGlb } from '../web/src/glb.ts'
import { build } from '../web/src/model-stage.ts'
import { everything, glb } from './samples.ts'

const [from, count] = [Number(process.argv[2] ?? 1), Number(process.argv[3] ?? 3000)]
const say = (text: string) => fs.writeSync(1, `${text}\n`)
console.warn = console.error = () => {}

/** Stands in for the graphics card, so that all the work before it is done as in the window. */
const answers: Record<string, unknown> = {
  getContextAttributes: {},
  getShaderPrecisionFormat: { precision: 23, rangeMin: 127, rangeMax: 127 },
  getSupportedExtensions: [],
  getExtension: null,
  getProgramInfoLog: '',
  getShaderInfoLog: '',
  getActiveUniform: { name: 'x', type: 5126, size: 1 },
  getActiveAttrib: { name: 'position', type: 35665, size: 1 },
  checkFramebufferStatus: 36053,
}
const programs: string[] = []
const card = new Proxy({} as Record<string, unknown>, {
  get(own, name: string) {
    if (name in own) return own[name]
    if (/^[A-Z][A-Z0-9_]*$/.test(name)) return name
    return (...args: unknown[]) => {
      if (name === 'shaderSource') programs.push(String(args[1]))
      if (name in answers) return answers[name]
      if (name === 'getParameter')
        return /VERSION/.test(String(args[0]))
          ? 'WebGL 2.0'
          : /BOX|VIEWPORT/.test(String(args[0]))
            ? [0, 0, 9, 9]
            : 4096
      if (name === 'getProgramParameter') return args[1] === 'LINK_STATUS' ? true : 1
      if (name === 'getError') return 0
      return /^create|Location$/.test(name) ? {} : undefined
    }
  },
})
const canvas = { width: 300, height: 200, style: {}, addEventListener() {}, removeEventListener() {} }
Object.assign(globalThis, {
  createImageBitmap: async () => ({ width: 16, height: 16, close() {} }),
  WebGL2RenderingContext: Object,
})

let seed = 0
const random = (n: number) => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff
  return (seed >> 8) % n
}
const pick = <T>(from: T[]) => from[random(from.length)]
type Part = Record<string, unknown>
const ODD = [0, 1, 2, 3, 4, 5, 7, 9, 16, 255, 256, 65535, 1e6, 2 ** 31, 1e12, 1e308, -1, 0.5]
const WRONG = [null, '', 'x\n#error', true, [], {}, [0], [[]], '__proto__', 'constructor']
const WORDS = [
  'SCALAR',
  'VEC2',
  'VEC3',
  'VEC4',
  'MAT4',
  'LINEAR',
  'STEP',
  'CUBICSPLINE',
  'weights',
  'rotation',
  'scale',
]
const KINDS = [5120, 5121, 5122, 5123, 5125, 5126]
/** Every part of the description with everything in it. */
const parts = (v: unknown, found: Part[] = []): Part[] => {
  if (v && typeof v === 'object') {
    found.push(v as Part)
    for (const x of Object.values(v)) parts(x, found)
  }
  return found
}
function spoil(json: Part) {
  const all = parts(json)
  const part = pick(all)
  const key = pick(Object.keys(part))
  if (key === undefined) return
  const now = part[key]
  const same = all.filter(p => Object.hasOwn(p, key)).map(p => p[key])
  const way = random(10)
  if (way < 2 && typeof now === 'number') part[key] = now + pick([1, -1, 2, 4])
  else if (way < 4) part[key] = structuredClone(pick(same))
  else if (way < 6) part[key] = typeof now === 'string' ? pick(WORDS) : pick(ODD)
  else if (way === 6) part[key] = key === 'componentType' ? pick(KINDS) : pick(WRONG)
  else if (way === 7) delete part[key]
  else if (Array.isArray(part)) part.splice(random(part.length + 1), way === 8 ? 1 : 0, structuredClone(now))
  else part[key] = structuredClone(pick(Object.values(pick(all))))
}

const good = everything()
const text = good.readUInt32LE(12)
const seen = { refused: 0, stopped: 0, played: 0 }
for (let i = from; i < from + count; i++) {
  seed = i * 7919
  say(`${i}`)
  const json = JSON.parse(good.toString('utf8', 20, 20 + text))
  const body = Buffer.from(good.subarray(28 + text))
  // The first one is good as it is.
  if (i !== 1) for (let n = 1 + random(3); n > 0; n--) spoil(json)
  if (random(4) === 0 && i !== 1)
    body.writeFloatLE(pick([NaN, Infinity, -1, 1e38, 0, 3e9]), 4 * random(Math.floor(body.length / 4)))
  const file = glb(json, body)
  const t0 = performance.now()
  let passed = false
  let model
  try {
    const checked = readGlb(file.buffer.slice(file.byteOffset, file.byteOffset + file.length) as ArrayBuffer)
    passed = true
    model = await build(checked, [])
  } catch (e) {
    if (i === 1) throw e
    seen[passed ? 'stopped' : 'refused']++
    continue
  }
  // From here on nobody would catch an error any more.
  const renderer = new WebGLRenderer({ canvas, context: card } as never)
  const scene = new Scene().add(model.model)
  for (const time of [0, 0.016, 0.3, 0.1, 0.7]) {
    model.mixer.update(time)
    renderer.render(scene, new PerspectiveCamera())
  }
  renderer.dispose()
  if (performance.now() - t0 > 3000) throw new Error('This one takes too long.')
  if (programs.splice(0).some(p => p.includes('#error'))) throw new Error('Words of the file are in a program.')
  seen.played++
}
say(JSON.stringify(seen))
