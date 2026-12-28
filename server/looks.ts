// The looks to choose from, each with the colour of its empty window by day and by night (--bg in its styles).
// Both the server and the interface read this, so nothing here may need either of them.
export const LOOKS = {
  tide: ['#eef3f3', '#12232c'],
  lantern: ['#e0e6ea', '#171a1c'],
  rooms: ['#f5e2d5', '#2b1d23'],
} satisfies Record<string, [day: string, night: string]>
export type LookId = keyof typeof LOOKS
/** For everyone who never chose, also after an update. */
export const DEFAULT_LOOK: LookId = 'tide'
export const isLook = (id: unknown): id is LookId => Object.hasOwn(LOOKS, id as string)
