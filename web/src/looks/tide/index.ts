// Tide: a bay behind the prompt box. The water rises while the AI works, and drains from a finished picture.
import type { Look } from '../look.tsx'
import { Basin, Made } from './Basin.tsx'
import { Sea } from './Sea.tsx'
import './tokens.css'
import './tide.css'
import { Water } from './Water.tsx'

export default { Scenery: Water, Making: Basin, Made, Taste: Sea } satisfies Partial<Look>
