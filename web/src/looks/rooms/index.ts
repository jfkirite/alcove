// Rooms: a sunny house where each kind of work is a room behind its own door, and pictures are laid from tiles.
import type { Look } from '../look.tsx'
import { Ajar, Door, Frieze, Knock, Light, Riser, Sign, Turning, Walk } from './House.tsx'
import { Made, Making } from './Mosaic.tsx'
import agent from './tiles/agent.svg'
import chat from './tiles/chat.svg'
import code from './tiles/code.svg'
import image from './tiles/image.svg'
import video from './tiles/video.svg'
import './tokens.css'
import './rooms.css'
import './motion.css'

export default {
  pictures: [chat, code, image, video, agent],
  Scenery: Light,
  Work: Door,
  Edge: Riser,
  Trim: Frieze,
  Working: Turning,
  Sign,
  Asking: Knock,
  Making,
  Made,
  Enter: Walk,
  Taste: Ajar,
} satisfies Partial<Look>
