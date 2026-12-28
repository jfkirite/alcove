// Light through blinds: behind the glass, while the AI works, and over a picture that is being made.
import { useEffect, useId, useState, type CSSProperties, type ReactNode } from 'react'
import type { Mode } from '../../api.ts'
import type { Effects, Scene, Size } from '../look.tsx'

const vars = (v: Record<`--${string}`, number>) => v as CSSProperties
const REST_AFTER = 20_000

/** The lantern: light that falls through the blinds of an arched window onto the wall. All panes lie in front of it. */
export function Lantern({ mode, place, phase }: Scene) {
  const [lights, setLights] = useState<Mode[]>([mode])
  // The last light goes out while the new one comes on.
  if (lights.at(-1) !== mode) setLights([lights.at(-1)!, mode])
  return (
    <div
      className={`lantern ${phase === 'working' ? 'busy' : ''} ${useRest() ? 'rest' : ''}`}
      data-at={place}
      aria-hidden="true"
    >
      <div className="lantern-sway">
        {lights.map(m => (
          <div key={m} className={`light ${m === mode ? '' : 'out'}`} data-mode={m} />
        ))}
      </div>
    </div>
  )
}
/** When nothing was touched for a while, the light stands still. */
function useRest() {
  const [resting, setResting] = useState(false)
  useEffect(() => {
    let timer = 0
    const wake = () => {
      clearTimeout(timer)
      timer = window.setTimeout(() => setResting(true), REST_AFTER)
      setResting(false)
    }
    const touches = ['pointermove', 'pointerdown', 'keydown', 'wheel'] as const
    for (const t of touches) addEventListener(t, wake, { passive: true })
    wake()
    return () => {
      clearTimeout(timer)
      for (const t of touches) removeEventListener(t, wake)
    }
  }, [])
  return resting
}

/** A tiny window whose blinds open and close: the AI is at work. */
export const Lamp = () => (
  <i className="lamp" aria-hidden="true">
    <b />
    <b />
    <b />
    <b />
  </i>
)

const Slats = ({ onDone }: { onDone?: () => void }) => (
  <div className="slats" onAnimationEnd={e => e.target === e.currentTarget && onDone?.()}>
    {Array.from({ length: 14 }, (_, i) => (
      <i key={i} style={vars({ '--i': i })} />
    ))}
  </div>
)
/** A picture that is being made: behind the blinds, light rises in the arch as far as the work has come. */
export const Making = ({ size, share = 0 }: { size: Size; share?: number }) => (
  <div className="making" style={vars({ '--share': share, '--ratio': size.width / size.height })} aria-hidden="true">
    <div className="making-arch">
      <i />
    </div>
    <Slats />
  </div>
)

export const Made = ({ fresh, children }: { fresh: boolean; children: ReactNode }) =>
  fresh ? <Unveil>{children}</Unveil> : children

/** Opens the blinds in front of a picture that was just finished. */
function Unveil({ children }: { children: ReactNode }) {
  const [state, setState] = useState<'shut' | 'open' | 'gone'>('shut')
  const open = () => setState(s => (s === 'shut' ? 'open' : s))
  // A file that says nothing about its loading is shown all the same.
  useEffect(() => {
    const t = setTimeout(open, 3000)
    return () => clearTimeout(t)
  }, [])
  return (
    <div
      className={`unveil ${state}`}
      onLoadCapture={open}
      onLoadedDataCapture={open}
      onErrorCapture={() => setState('gone')}
    >
      {children}
      {state !== 'gone' && <Slats onDone={() => setState('gone')} />}
    </div>
  )
}

/** The lit window of each choice of effects: bright, dimmed or dark. */
export const Lit = ({ effects }: { effects: Effects }) => {
  const id = useId()
  return (
    <svg className="lit" data-lit={effects} viewBox="0 0 60 78">
      <clipPath id={id}>
        <path d="M9 78V31a21 21 0 0 1 42 0v47z" />
      </clipPath>
      <path clipPath={`url(#${id})`} d={Array.from({ length: 10 }, (_, i) => `M0 ${13 + i * 7}h60v3.8H0z`).join('')} />
    </svg>
  )
}
