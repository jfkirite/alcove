// Lantern: panes of frosted glass, and behind them light that falls through the blinds of an arched window.
import type { Look } from '../look.tsx'
import blinds from './blinds.svg'
import grain from './grain.png'
import { Lamp, Lantern, Lit, Made, Making } from './Light.tsx'
import './tokens.css'
import './lantern.css'
import './motion.css'

export default {
  reach: 'window',
  pictures: [blinds, grain],
  Scenery: Lantern,
  Working: Lamp,
  Making,
  Made,
  Taste: Lit,
} satisfies Partial<Look>
