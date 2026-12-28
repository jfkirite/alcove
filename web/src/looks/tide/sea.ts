// The water along the bottom of the window: a row of points joined by springs, drawn on a narrow strip of canvas.
// Everything below the strip is a plain box that only moves. When the water has come to rest, nothing runs.
import type { Effects } from '../look.tsx'

/** Between two points of the surface, the height of the strip, and where in it the still surface lies. All in px. */
const GAP = 8
const STRIP = 68
export const LINE = 34
const BOX = 420
/** How fast a ripple runs, and how soon it is spent. */
const SPEED = 230
const DRAG = 1.5
/** Steps between the dark and the lit side of a wave. */
const SHADES = 9

export type Swell = {
  /** How far the surface is above the bottom of the window, in px. */
  level: number
  mode: string
  /** The height of the waves, in px. */
  waves: number
  /** still: comes to rest. slow: a long, quiet swell. moving: alive, with a drop now and then. */
  motion: 'still' | 'slow' | 'moving'
  effects: Effects
}
type Rgb = [number, number, number]
type Tones = { layers: Rgb[]; glint: Rgb }

// Without canvas the water is only a plain box, and everything else works.
const probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
/** Any CSS colour as red, green and blue. */
function rgb(color: string): Rgb {
  if (!probe) return [0, 0, 0]
  probe.fillStyle = color
  probe.fillRect(0, 0, 1, 1)
  const [r, g, b] = probe.getImageData(0, 0, 1, 1).data
  return [r, g, b]
}
const css = ([r, g, b]: Rgb, a = 1) => `rgb(${r} ${g} ${b} / ${a})`
const tonesOf = (e: Element): Tones => {
  const s = getComputedStyle(e)
  const read = (name: string) => rgb(s.getPropertyValue(name))
  return { layers: ['--water-far', '--water-mid', '--water'].map(read), glint: read('--glint') }
}

export function createSea(box: HTMLElement) {
  const canvas = box.querySelector('canvas')!
  const dye = box.querySelector<HTMLElement>('.water-dye')!
  const ctx = canvas.getContext('2d')
  let height = new Float32Array(2)
  let speed = new Float32Array(2)
  let wide = 0
  let scene: Swell | null = null
  let tones = tonesOf(box)
  /** New colour spreading from where it was chosen. */
  let spread: { tones: Tones; mode: string; at: number; age: number; reach: number } | null = null
  let swell = 4
  let pace = 0
  let clock = 31 // any moment of the swell that looks good when it stands still
  let last = 0
  let timer = 0
  let frame = 0
  let nextDrop = 0

  /** Long and short waves that come in groups, as they do on open water. Far away they are small and close together. */
  const swellAt = (x: number, far: number) => {
    const near = 1 - far * 0.38
    const at = x / near + far * 700
    const group = 0.62 + 0.38 * Math.sin(at / 290 - clock * 0.18)
    return (
      swell *
      near *
      group *
      (0.62 * Math.sin(at / 88 + clock * 0.75) +
        0.34 * Math.sin(at / 41 - clock * 1.05) +
        0.3 * Math.sin(at / 230 + clock * 0.4))
    )
  }

  function draw() {
    if (!ctx) return
    const dpr = Math.min(2, devicePixelRatio)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, wide, STRIP)
    const n = height.length
    // From the far shore to the near one. The nearer the water, the more it feels a ripple.
    for (let k = 0; k < 3; k++) {
      const y = (i: number) => LINE - [17, 9.5, 0][k] + swellAt(i * GAP, 2 - k) + height[i] * (0.25 + k * 0.375)
      const line = new Path2D()
      line.moveTo(-GAP, y(0))
      for (let i = 0; i < n - 1; i++) line.quadraticCurveTo(i * GAP, y(i), (i + 0.5) * GAP, (y(i) + y(i + 1)) / 2)
      line.lineTo(n * GAP, y(n - 1))
      const body = new Path2D(line)
      body.lineTo(n * GAP, STRIP)
      body.lineTo(-GAP, STRIP)
      ctx.fillStyle = css(tones.layers[k])
      ctx.fill(body)
      if (spread) {
        const { at, reach } = spread
        const c = spread.tones.layers[k]
        const g = ctx.createLinearGradient(at - reach, 0, at + reach, 0)
        g.addColorStop(0, css(c, 0))
        g.addColorStop(0.2, css(c))
        g.addColorStop(0.8, css(c))
        g.addColorStop(1, css(c, 0))
        ctx.fillStyle = g
        ctx.fill(body)
      }
      // Light catches the side of a wave that faces it, and leaves the other side dark.
      const lit = Array.from({ length: SHADES }, () => new Path2D())
      for (let i = 0; i < n - 1; i++) {
        const slope = Math.max(0, Math.min(1, 0.45 + (y(i + 1) - y(i)) * 0.9))
        const p = lit[Math.round(slope * (SHADES - 1))]
        p.moveTo(i * GAP, y(i))
        p.lineTo((i + 1) * GAP, y(i + 1))
      }
      ctx.lineWidth = [1, 1.3, 1.9][k]
      lit.forEach((p, i) => {
        ctx.strokeStyle = css(tones.glint, (0.08 + (0.9 * i) / (SHADES - 1)) * [0.6, 0.75, 1][k])
        ctx.stroke(p)
      })
    }
  }

  /** One step of the wave equation. */
  function step(dt: number) {
    const n = height.length
    const pull = (SPEED / GAP) ** 2
    for (let i = 0; i < n; i++) {
      const l = height[Math.max(0, i - 1)]
      const r = height[Math.min(n - 1, i + 1)]
      // Ripples run out at both ends instead of coming back.
      const shore = i < 6 || i > n - 7 ? 7 : 0
      speed[i] += (pull * (l + r - 2 * height[i]) - 3 * height[i] - (DRAG + shore) * speed[i]) * dt
    }
    for (let i = 0; i < n; i++) height[i] += speed[i] * dt
  }

  function advance(dt: number) {
    const moving = scene!.motion === 'moving'
    pace += ((scene!.motion === 'still' ? 0 : moving ? 1 : 0.55) - pace) * Math.min(1, dt * 0.9)
    swell += (scene!.waves - swell) * Math.min(1, dt * 0.9)
    clock += dt * pace
    for (let left = dt; left > 0; left -= 1 / 60) step(Math.min(left, 1 / 60))
    if (moving && scene!.effects === 'full' && clock > nextDrop) {
      if (nextDrop) drop(Math.random() * wide, 3)
      nextDrop = clock + 1.8 + Math.random() * 2.4
    }
    if (spread) {
      spread.age += dt
      const far = (Math.max(spread.at, wide - spread.at) + 40) / 0.6
      const p = Math.min(1, spread.age / 1.5)
      spread.reach = far * (1 - (1 - p) ** 2.4)
      dye.style.transform = `translateX(${spread.at - 100}px) scaleX(${spread.reach / 100})`
      if (p === 1) settle()
    }
  }
  /** The new colour has reached both sides, so it becomes the colour of the water. */
  function settle() {
    if (!spread) return
    tones = spread.tones
    box.dataset.mode = spread.mode
    dye.style.opacity = '0'
    spread = null
  }
  const awake = () =>
    spread ||
    scene!.motion !== 'still' ||
    pace > 0.02 ||
    height.some(h => Math.abs(h) > 0.3) ||
    Math.abs(swell - scene!.waves) > 0.4

  function tick(now: number) {
    frame = 0
    if (document.hidden || !scene) return
    advance(Math.min(0.1, (now - last) / 1000))
    last = now
    draw()
    if (awake()) plan()
  }
  /** The slow swell moves less than a pixel in a tenth of a second, so it needs few frames. */
  function plan() {
    if (timer || frame || !scene || scene.effects === 'off' || document.hidden) return
    const ms = scene.motion === 'slow' && !spread ? 90 : 24
    timer = window.setTimeout(() => {
      timer = 0
      frame = requestAnimationFrame(tick)
    }, ms)
  }
  function wake() {
    if (!timer && !frame) last = performance.now()
    plan()
  }

  /** Something falls into the water, or comes out of it. */
  function drop(x: number, size: number) {
    if (!scene || scene.effects !== 'full') return
    for (let i = 0; i < height.length; i++) {
      const d = ((i * GAP - x) / 24) ** 2
      height[i] += size * (1 - d) * Math.exp(-d / 2)
    }
    wake()
  }

  function fit() {
    const dpr = Math.min(2, devicePixelRatio)
    if (box.clientWidth === wide && canvas.width === Math.round(wide * dpr)) return
    wide = box.clientWidth
    canvas.width = Math.round(wide * dpr)
    canvas.height = STRIP * dpr
    const n = Math.ceil(wide / GAP) + 2
    height = new Float32Array(n)
    speed = new Float32Array(n)
    draw()
  }
  /** The theme changed. */
  const repaint = () => {
    tones = tonesOf(box)
    if (spread) spread.tones = tonesOf(dye)
    draw()
  }

  function show(next: Swell, at: number) {
    const before = scene
    scene = next
    fit()
    box.style.transform = `translateY(${BOX - LINE - next.level}px)`
    // Going down takes longer than coming up, as it does on a shore.
    box.dataset.way = before && next.level < before.level ? 'down' : 'up'
    const mode = spread?.mode ?? box.dataset.mode
    if (mode !== next.mode) {
      settle()
      if (before && next.effects === 'full' && before.level > -LINE) {
        dye.dataset.mode = next.mode
        spread = { tones: tonesOf(dye), mode: next.mode, at, age: 0, reach: 0 }
        dye.style.transform = `translateX(${at - 100}px) scaleX(0)`
        dye.style.opacity = '1'
        drop(at, 7)
      } else {
        box.dataset.mode = next.mode
        repaint()
      }
    }
    if (next.effects === 'off') {
      settle()
      height.fill(0)
      speed.fill(0)
      swell = next.waves
      pace = 0
      draw()
    } else wake()
  }

  const back = () => !document.hidden && wake()
  const dark = matchMedia('(prefers-color-scheme: dark)')
  const themes = new MutationObserver(repaint)
  const sizes = new ResizeObserver(fit)
  document.addEventListener('visibilitychange', back)
  dark.addEventListener('change', repaint)
  themes.observe(document.documentElement, { attributeFilter: ['data-theme'] })
  sizes.observe(box)
  return {
    show,
    drop,
    stop() {
      clearTimeout(timer)
      cancelAnimationFrame(frame)
      document.removeEventListener('visibilitychange', back)
      dark.removeEventListener('change', repaint)
      themes.disconnect()
      sizes.disconnect()
    },
  }
}
