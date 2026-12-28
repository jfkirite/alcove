// The bay behind the prompt box. It rises while the AI works, stands still while it waits for you, and ebbs when it is done.
import { useEffect, useLayoutEffect, useRef } from 'react'
import type { Scene } from '../look.tsx'
import { createSea, LINE } from './sea.ts'

const LOW = 30

/** Home: a wide, quiet bay. Chat: low water below the prompt box. Setup: the tide comes in. On other pages it is out. */
export function Water({ mode, place, phase, making, share, effects }: Scene) {
  const main = useRef<HTMLDivElement>(null)
  const water = useRef<HTMLDivElement>(null)
  const sea = useRef<ReturnType<typeof createSea>>(null)
  const was = useRef(phase)

  useLayoutEffect(() => {
    const s = createSea(water.current!)
    sea.current = s
    return () => s.stop()
  }, [])

  const color = phase === 'waiting' ? 'image' : mode
  const slow = making || effects === 'calm' || place === 'setup'
  const motion = phase === 'working' ? (slow ? 'slow' : 'moving') : 'still'
  useLayoutEffect(() => {
    const box = main.current!
    const page = box.parentElement!
    const top = (selector: string) => page.querySelector(selector)?.getBoundingClientRect()
    /** Measured from what is on screen, so that the water never reaches the words. */
    const level = () => {
      if (place === 'page') return -LINE - 12
      if (place === 'home') {
        const words = top('.ideas')?.bottom ?? 0
        return Math.round(Math.max(10, Math.min(innerHeight * 0.16, innerHeight - words - 40)))
      }
      if (place === 'setup') {
        // The tide comes in with every step. The bar with the buttons floats in it, and at the end only the bay is left.
        const bar = top('footer')?.top
        const words = top('.wizard-page > :last-child')?.bottom ?? 0
        const high = bar ? innerHeight - bar - 16 : Math.min(innerHeight * 0.2, innerHeight - words - 40)
        return Math.round(LOW + Math.max(0, high - LOW) * (share ?? 0))
      }
      const prompt = top('.dock .prompt')
      // The prompt box always stands in the water, also when there are notes below it.
      const low = prompt ? Math.max(LOW, innerHeight - prompt.bottom + 10) : LOW
      if (phase === 'rest' || !prompt) return low
      const high = innerHeight - prompt.top - 26
      if (phase === 'waiting') return Math.round((low + high) / 2)
      return Math.round(making ? low + (high - low) * (0.3 + 0.7 * (share ?? 0)) : high)
    }
    const middle = (selector: string) => {
      const r = top(selector)
      return r ? r.left + r.width / 2 - box.getBoundingClientRect().left : box.clientWidth / 2
    }
    const show = () => {
      const l = level()
      box.style.setProperty('--level', `${l}px`)
      if (place === 'home' || place === 'setup') box.style.setProperty('--shore', `${l}px`)
      const waves = motion === 'moving' ? 7 : place === 'chat' ? 3.5 : 5
      sea.current?.show(
        { level: l, mode: color, waves, motion, effects },
        middle('.modes [aria-checked=true], footer .solid'),
      )
    }
    show()
    // A message goes into the water where the button is.
    if (was.current !== phase) sea.current?.drop(middle('.send'), phase === 'working' ? 15 : 5)
    was.current = phase
    const watch = new ResizeObserver(show)
    for (const s of ['.composer', '.home-inner', '.wizard-page']) {
      const e = page.querySelector(s)
      if (e) watch.observe(e)
    }
    watch.observe(box)
    return () => watch.disconnect()
  }, [color, place, phase, making, share, motion, effects])

  // The surface answers when the pointer goes through it.
  useEffect(() => {
    if (effects !== 'full' || making || place === 'page') return
    let last = 0
    const move = (e: PointerEvent) => {
      const line = innerHeight - parseFloat(main.current!.style.getPropertyValue('--level'))
      if (last && last < line !== e.clientY < line) {
        const x = e.clientX - main.current!.getBoundingClientRect().left
        if (x > 0) sea.current?.drop(x, Math.min(6, 2 + Math.abs(e.movementY) / 4))
      }
      last = e.clientY
    }
    addEventListener('pointermove', move, { passive: true })
    return () => removeEventListener('pointermove', move)
  }, [effects, making, place])

  return (
    <div className="bay" ref={main} data-place={place} aria-hidden="true">
      <div className="bay-sky" />
      <Gate />
      <div className="water" ref={water}>
        <div className="water-body" />
        <div className="water-dye" />
        <div className="water-deep" />
        <canvas />
        <Mirror />
      </div>
    </div>
  )
}

/** In the element itself, because rules inside @scope don't reach the copies that <use> makes. */
const fill = (name: string) => ({ fill: `var(--${name})` })
/** The alcove itself, standing in the bay down to its floor, with the light that moves the tide behind it. */
function Gate() {
  return (
    <svg className="gate" viewBox="0 0 200 290">
      <defs>
        <clipPath id="gate-way">
          <path d="M42 620V100a58 58 0 0 1 116 0v520z" />
        </clipPath>
        <g id="gate">
          <path style={fill('stone')} d="M10 620V100a90 90 0 0 1 180 0v520z" />
          <path style={fill('stone-side')} d="M190 620V100a90 90 0 0 0-90-90 82 90 0 0 1 74 90v520z" />
          <path style={fill('stone-lit')} d="M42 620V100a58 58 0 0 1 116 0v520z" />
          <g clipPath="url(#gate-way)">
            <path style={fill('gate-sky')} d="M56 620V106a58 58 0 0 1 116 0v514z" />
          </g>
          {/* As high as the water comes when it works */}
          <path style={fill('stone-wet')} d="M10 222q8-5 17-2t15-2v402H10zM158 218q8 4 16 1t16 3v398h-32z" />
        </g>
      </defs>
      <use href="#gate" />
      <circle className="disc" cx="116" cy="142" r="21" />
    </svg>
  )
}

/** The path of light on the water: short strokes, longer and further apart the nearer they are. */
export const LightPath = () => (
  <path
    className="light-path"
    d={Array.from({ length: 9 }, (_, i) => {
      const w = 13 + ((i * 7) % 12) + i * 2.4
      const x = 116 + ((i * 5) % 9) - 4
      const y = 9 + i * 10 + i * i * 0.75
      return `M${x - w} ${y}q${w} ${-3 - i * 0.25} ${w * 2} 0q${-w} ${3 + i * 0.25} ${-w * 2} 0z`
    }).join('')}
  />
)
/** Strips of it in the water, wider apart and further to the side the nearer they are. */
const STRIPS = Array.from({ length: 9 }, (_, i) => {
  const y = 2 + i * 10 + i * i * 0.55
  const h = 8.5 - i * 0.45
  return `M0 ${y}q50 ${-3} 100 0t100 0v${h}q-50 3-100 0t-100 0z`
})
function Mirror() {
  return (
    <svg className="mirror" viewBox="0 0 200 130">
      {[0, 1].map(k => (
        <g key={k} className="sway">
          <clipPath id={`strips-${k}`}>
            <path d={STRIPS.filter((_, i) => i % 2 === k).join('')} />
          </clipPath>
          <g clipPath={`url(#strips-${k})`}>
            <use href="#gate" transform="matrix(1 0 0 -0.62 0 156)" />
          </g>
        </g>
      ))}
      <LightPath />
    </svg>
  )
}
