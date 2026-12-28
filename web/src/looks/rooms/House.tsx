// Where the rooms are: the light that moves through the house, its doors, and what is made of tiles.
import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react'
import type { Mode } from '../../api.ts'
import type { Effects, Scene } from '../look.tsx'
import { CORNERS } from './Mosaic.tsx'
import { Room } from './Room.tsx'

/** Moves the sunlight and every shadow with the time of day. At night the moon takes the same way. */
export function Light({ mode, place }: Scene) {
  useLayoutEffect(() => {
    const { style } = document.documentElement
    const move = () => {
      const now = new Date()
      const past6 = (now.getHours() + now.getMinutes() / 60 + 18) % 12
      style.setProperty('--sun', (1 - past6 / 6).toFixed(2))
    }
    move()
    const timer = setInterval(move, 5 * 60_000)
    return () => {
      clearInterval(timer)
      style.removeProperty('--sun')
    }
  }, [])
  // At the first start every step has a room of its own, and its door opens as you come to it.
  if (place !== 'setup') return null
  return (
    <div className="hall" aria-hidden="true">
      <Room key={mode} mode={mode} open />
    </div>
  )
}

let last: DOMRect | undefined
/** A kind of work is a room behind its door, and the door of the chosen one is open. */
export function Door({ mode, on }: { mode: Mode; on: boolean }) {
  const box = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const door = box.current
    // The place it had at the end, for whoever walks through it.
    return () => void (on && door && (last = door.getBoundingClientRect()))
  }, [on])
  return <Room ref={box} mode={mode} open={on} />
}
/** Through the door into the chat: the arch of the chosen room grows until it is wider than the window. */
export function Walk({ onDone }: { onDone: () => void }) {
  const arch = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const main = arch.current!.offsetParent?.getBoundingClientRect()
    if (!last?.width || !main) return onDone()
    Object.assign(arch.current!.style, {
      left: `${last.left - main.left}px`,
      top: `${last.top - main.top}px`,
      width: `${last.width}px`,
      height: `${last.height}px`,
    })
  }, [])
  return <i className="walk" ref={arch} onAnimationEnd={onDone} />
}

/** The front of the step below the prompt box. */
export const Riser = () => <i className="riser" />

const ROOMS: Mode[] = ['chat', 'image', 'code', 'video', 'agent']
/** The hall that all rooms share: a row with one tile of each, again and again. */
export const Frieze = () => (
  <div className="frieze" aria-hidden="true">
    {Array.from({ length: 30 }, (_, i) => (
      <i
        key={i}
        data-mode={ROOMS[i % 5]}
        style={{ backgroundPosition: CORNERS[(i * 3) % 4], '--wait': `${i * 14}ms` } as CSSProperties}
      />
    ))}
  </div>
)

/** Four tiles that keep turning into new patterns while the AI works. */
export const Turning = () => (
  <span className="turning">
    <i />
    <i />
    <i />
    <i />
  </span>
)

/** The small door of a step: shut while it waits or failed, ajar while it runs, open when it is done. */
export const Sign = () => <i className="door" />

/** Someone is at the door: what a step wants from the user, beside a door that stays shut until they say yes. */
export const Knock = ({ children }: { children: ReactNode }) => (
  <div className="tool-body asks">
    <Room mode="image" />
    <div>{children}</div>
  </div>
)

/** The door of each choice of effects: open, ajar or shut. */
export const Ajar = ({ effects }: { effects: Effects }) => (
  <span className="ajar" data-ajar={effects}>
    <Room mode="chat" open={effects === 'full'} />
  </span>
)
