// Which model, size and length are picked for the next message.
import type { Mode, Model, State } from './api.ts'

/** What the user has set in the prompt box. Chat remembers its own model, apart from the one for code and agents. */
export type Choice = {
  mode: Mode
  picks: { chat?: string; work?: string }
  harness: string
  web: boolean
  desktop: boolean
  shape: Shape
  seconds: number
  /** Describes the picture to the model as a photo, unless the words ask for another style. */
  photo: boolean
  /** Slow videos in the best quality, at most 5 seconds long. */
  best: boolean
}
export type Shape = 'square' | 'wide' | 'tall' | 'full'
const START: Choice = {
  mode: 'chat',
  picks: {},
  harness: 'alcove',
  web: true,
  desktop: false,
  shape: 'square',
  seconds: 3,
  photo: true,
  best: false,
}

const SIZES: Record<Shape, { image: [number, number]; video: [number, number] }> = {
  square: { image: [1024, 1024], video: [640, 640] },
  wide: { image: [1216, 832], video: [832, 480] },
  tall: { image: [832, 1216], video: [480, 832] },
  full: { image: [1920, 1080], video: [832, 480] },
}
const BEST: Record<Shape, [number, number]> = {
  square: [1440, 1440],
  wide: [1920, 1080],
  tall: [1080, 1920],
  full: [1920, 1080],
}
export const LONGEST_BEST = 5
export function sizeOf(c: Choice) {
  if (c.mode === 'video' && c.best) {
    const [width, height] = BEST[c.shape]
    return { width, height, photo: c.photo, best: true, seconds: Math.min(LONGEST_BEST, c.seconds) }
  }
  const [width, height] = SIZES[c.shape][c.mode === 'video' ? 'video' : 'image']
  return { width, height, photo: c.photo, ...(c.mode === 'video' && { seconds: c.seconds }) }
}

type Pick = { mode: Mode; picks: Choice['picks'] }
export const slot = (mode: Mode) => (mode === 'chat' ? 'chat' : 'work')
export const pickedModel = (s: State, c: Pick): Model | undefined => s.models.find(m => m.id === c.picks[slot(c.mode)])

/** The model that will really be used: the user's pick, then the default from Settings, then the automatic one. */
export function modelInUse(s: State, c: Pick, pictures = false): Model | undefined {
  const find = (id: string) => s.models.find(m => m.id === id)
  if (slot(c.mode) === 'chat') {
    return pickedModel(s, c) ?? find(s.settings.chatModel) ?? find(pictures ? s.auto.see : s.auto.chat)
  }
  return pickedModel(s, c) ?? find(s.settings.codeModel) ?? find(s.auto.work)
}

/** What a model's size means for this graphics card. Says nothing when there is none. */
export function fitNote(bytes: number, totalMb: number): string {
  if (!totalMb) return ''
  return bytes < totalMb * 1.048576e6 * 0.7 ? 'fits on the graphics card' : 'shared between graphics card and memory'
}

const KEY = 'choice'
export function loadChoice(): Choice {
  try {
    const c = { ...START, ...JSON.parse(localStorage.getItem(KEY) ?? '{}'), desktop: false }
    return { ...c, picks: c.picks ?? {}, shape: c.shape in SIZES ? c.shape : 'square' }
  } catch {
    return START
  }
}
/** Screen control is never remembered, so it is always turned on on purpose. */
export const saveChoice = ({ desktop: _, ...c }: Choice) => localStorage.setItem(KEY, JSON.stringify(c))
