// The looks to choose from, and the one in use. Only the chosen look is loaded, the others once they are picked.
// To add one: give it a line in server/looks.ts and one below, and a folder with its Preview, its styles and its Look.
// All its styles stand inside @scope (:root[data-look='<name>']), and its keyframes carry its name, so looks never mix.
import { useSyncExternalStore, type ComponentType } from 'react'
import { flushSync } from 'react-dom'
import type { LookId } from '../../../server/looks.ts'
import { Preview as Lantern } from './lantern/Preview.tsx'
import { PLAIN, type Look } from './look.tsx'
import { Preview as Rooms } from './rooms/Preview.tsx'
import { Preview as Tide } from './tide/Preview.tsx'

type Choice = {
  name: string
  note: string
  /** The start page in small. It is here before the look is, so it brings its own colours. */
  Preview: ComponentType
  load: () => Promise<{ default: Partial<Look> }>
}
export const LOOKS: Record<LookId, Choice> = {
  tide: {
    name: 'Tide',
    note: 'A quiet bay. The water rises while the AI works.',
    Preview: Tide,
    load: () => import('./tide/index.ts'),
  },
  lantern: {
    name: 'Lantern',
    note: 'Frosted glass, and light that falls through blinds.',
    Preview: Lantern,
    load: () => import('./lantern/index.ts'),
  },
  rooms: {
    name: 'Rooms',
    note: 'A sunny house. Each kind of work has its own door.',
    Preview: Rooms,
    load: () => import('./rooms/index.ts'),
  },
}

let worn = PLAIN
let wanted: LookId | undefined
const watchers = new Set<() => void>()
const watch = (f: () => void) => {
  watchers.add(f)
  return () => void watchers.delete(f)
}
export const useLook = () => useSyncExternalStore(watch, () => worn)

/** Puts a look on once all of it is here, so nothing is ever shown half in one look and half in another. */
export async function wear(id: LookId) {
  if (id === wanted) return
  wanted = id
  let look: Look
  try {
    look = { ...PLAIN, ...(await LOOKS[id].load()).default }
  } catch {
    if (wanted === id) wanted = undefined // so it can be tried again
    throw new Error('This look could not be loaded. Is the app still running?')
  }
  await Promise.all(look.pictures.map(fetched))
  if (id !== wanted) return // another one was picked in the meantime
  const root = document.documentElement
  const change = () => {
    root.dataset.look = id
    worn = look
    for (const f of watchers) f()
  }
  const still = document.hidden || root.matches('[data-effects=off], [data-making]')
  if (still || !watchers.size || !document.startViewTransition) change()
  else document.startViewTransition(() => flushSync(change)).ready.catch(() => {}) // the new look fades in over the old one
}
const fetched = (src: string) => {
  const picture = new Image()
  picture.src = src
  return picture.decode().catch(() => {}) // a look without one of its pictures is still a look
}
