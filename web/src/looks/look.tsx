// What a look can change besides its styles. The rest of the app only knows these places, and no look by its name.
import type { ComponentType, ReactNode } from 'react'
import type { Mode, ToolPart } from '../api.ts'

/** How much moves on screen. */
export type Effects = 'full' | 'calm' | 'off'
export type Size = { width: number; height: number }

/** What is going on, for the scenery behind everything. */
export type Scene = {
  mode: Mode
  /** home: the start page. chat: a conversation. page: any other page. setup: the steps of the first start. */
  place: 'home' | 'chat' | 'page' | 'setup'
  phase: 'rest' | 'working' | 'waiting'
  /** A picture or a video is being made, so the graphics card has no time to spare. */
  making: boolean
  /** How much of a picture, a video or the setup is done, from 0 to 1. */
  share?: number
  effects: Effects
}

type Around = ComponentType<{ children: ReactNode }>
export type Look = {
  /** How far the scenery and the colour of the work reach: over the whole window, or only over the chat beside the sidebar. */
  reach: 'window' | 'chat'
  /** Pictures its styles need, fetched before the look is put on. */
  pictures: string[]
  /** Behind everything. */
  Scenery: ComponentType<Scene>
  /** A kind of work: on the start page above its name, and beside the choice of what to install. */
  Work: ComponentType<{ mode: Mode; on: boolean }>
  /** The lower edge of the prompt box, and of the bar with the buttons at the first start. */
  Edge: ComponentType
  /** Below the title of a page. */
  Trim: ComponentType
  /** Beside the word "Working". */
  Working: ComponentType
  /** In front of the name of a step. */
  Sign: ComponentType<{ state: ToolPart['state'] }>
  /** Around a step that waits for the user's yes. */
  Asking: Around
  /** A picture or video being made. Without a share nobody knows yet how far it is. */
  Making: ComponentType<{ size: Size; share?: number }>
  /** Around a picture or video. A fresh one was finished just now, so this is the moment to reveal it. */
  Made: ComponentType<{ size?: Size; fresh: boolean; children: ReactNode }>
  /** Laid over a chat when its first message opens it, until it calls onDone. */
  Enter?: ComponentType<{ onDone: () => void }>
  /** A small picture of how much moves, for the choice in Settings. */
  Taste: ComponentType<{ effects: Effects }>
}

const Nothing = () => null
/** What a look has where it brings nothing of its own. */
export const PLAIN: Look = {
  reach: 'chat',
  pictures: [],
  Scenery: Nothing,
  Work: Nothing,
  Edge: Nothing,
  Trim: Nothing,
  Working: () => <i className="dot live" />,
  Sign: ({ state }) => <i className={`dot ${state === 'running' ? 'live' : ''}`} />,
  Asking: ({ children }) => <div className="tool-body">{children}</div>,
  Making: Nothing,
  Made: ({ children }) => children,
  Taste: Nothing,
}
