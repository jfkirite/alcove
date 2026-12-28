// What the app window and this interface tell each other about the Browser panel.

export type PageState = {
  chat: string
  url: string
  title: string
  loading: boolean
  back: boolean
  forward: boolean
  /** Why there is no page to see. */
  problem: string
  /** Something the page tried and was not allowed. */
  notice: string
  /** The app window can show it. */
  here: boolean
}
type News = { page?: PageState; address?: boolean }
type Shell = { tell: (what: object) => void; listen: (hear: (news: News) => void) => () => void }
/** The app window, which is not there when the interface is open in an ordinary browser. */
export const shell = (window as { alcoveBrowser?: Shell }).alcoveBrowser
