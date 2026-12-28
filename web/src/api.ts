// How the interface talks to the local server.
import type { Chat, Flow, How, Message, Mode, Part, Project } from '../../server/db.ts'
import type { Settings } from '../../server/config.ts'
import type { Auto, LocalModel as Model } from '../../server/engine.ts'
import type { harnesses } from '../../server/harness.ts'
import type { Download, HubFile } from '../../server/hub.ts'
import type { listConnections } from '../../server/mcp.ts'
import type { CloudModel, listProviders, Offered } from '../../server/providers.ts'
import type { Found } from '../../server/search.ts'
import type { listStored } from '../../server/stored.ts'
export type { Project, Chat, Flow, How, Message, Mode, Part, Settings, Download, HubFile, Model, CloudModel, Offered }
export type { Found }
export type Stored = Awaited<ReturnType<typeof listStored>>[number]
export type ToolPart = Extract<Part, { type: 'tool' }>
export type Harness = ReturnType<typeof harnesses>[number]
export type Connection = ReturnType<typeof listConnections>[number]
export type Services = ReturnType<typeof listProviders>
export type State = {
  settings: Settings
  chats: Chat[]
  models: Model[]
  auto: Auto
  /** Models of other services that the user added. */
  cloud: CloudModel[]
  harnesses: Harness[]
  flows: Flow[]
  projects: Project[]
  workspace: string
  previewKey: string
  /** Whether the app window has the Browser panel. */
  browser: boolean
  workflows: { image: string[]; video: string[] }
}
export type Status = {
  gpu: { name: string; usedMb: number; totalMb: number; temp: number } | null
  engine: { loaded: string; activity: string; log: string[] }
  downloads: Download[]
  desktop: boolean
  /** Whether Alcove can change the system here, and whether the next change goes ahead without the password. */
  system: { can: boolean; open: boolean }
  running: { chatId: string; waiting: boolean }[]
}
export async function api<T = unknown>(path: string, body?: object, method = body ? 'POST' : 'GET'): Promise<T> {
  let r: Response
  try {
    r = await fetch(`/api/${path}`, {
      method,
      headers: { 'x-alcove': '1', 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
    })
  } catch {
    throw new Error('The app is not running. Start it again, then reload this window.')
  }
  const j = await r.json()
  if (!r.ok) throw new Error(j.error ?? 'Something went wrong.')
  return j as T
}
type Ev =
  | { t: 'all'; parts: Part[] }
  | { t: 'part'; i: number; part: Part }
  | { t: 'delta'; i: number; text: string }
  | { t: 'patch'; i: number; patch: object }
  | { t: 'end' }
export function follow(runId: string, on: (parts: Part[]) => void, end: () => void): () => void {
  let parts: Part[] = [],
    frame = 0
  const es = new EventSource(`/api/runs/${runId}/events`)
  const paint = () => {
    frame ||= requestAnimationFrame(() => {
      frame = 0
      on([...parts])
    })
  }
  es.onmessage = m => {
    const e = JSON.parse(m.data) as Ev
    if (e.t === 'all') parts = e.parts
    else if (e.t === 'part') parts[e.i] = e.part
    else if (e.t === 'delta') {
      const p = parts[e.i]
      if (p && 'text' in p) parts[e.i] = { ...p, text: p.text + e.text }
    } else if (e.t === 'patch') {
      const p = { ...parts[e.i], ...e.patch } as Record<string, unknown>
      for (const k in p) if (p[k] === null) delete p[k]
      parts[e.i] = p as Part
    } else {
      es.close()
      cancelAnimationFrame(frame)
      on([...parts])
      end()
      return
    }
    paint()
  }
  es.onerror = () => {
    if (es.readyState === EventSource.CLOSED) end()
  }
  return () => {
    es.close()
    cancelAnimationFrame(frame)
  }
}
export const gb = (n: number) =>
  n >= 1e9
    ? `${(n / 1e9).toFixed(1)} GB`
    : n >= 1e6
      ? `${Math.round(n / 1e6)} MB`
      : n >= 1000
        ? `${Math.round(n / 1000)} KB`
        : `${n} bytes`
/** A length of time in the words people use: "About 9 minutes". */
export const about = (seconds: number) =>
  seconds < 50 ? 'Less than a minute' : seconds < 90 ? 'About a minute' : `About ${Math.round(seconds / 60)} minutes`
/** "Swift-Qwen4-35B-A3B-Uncensored-Heretic-GSQ-RCO-IQ3_XXS" reads as "Swift Qwen4 35B" in tight places. */
export const shortName = (n: string) =>
  n
    .replace(/-(A\d+(\.\d+)?B|Uncensored|Abliterated|Instruct|GSQ|RCO|UD|AD|IQ\d|Q\d|BF16|F16|GGUF).*$/i, '')
    .replace(/[-_]+/g, ' ') || n
export const MODES: { id: Mode; name: string; hint: string; tries: string[] }[] = [
  {
    id: 'chat',
    name: 'Chat',
    hint: 'Ask anything, or attach a picture',
    tries: ['Explain tides to a ten year old', 'Turn my rough notes into a clear email', 'What is in this picture?'],
  },
  {
    id: 'code',
    name: 'Code',
    hint: 'Describe what to build or fix',
    tries: [
      'Build a one-page budget tracker I can open in the browser',
      'Write a Python script that renames photos by date',
      'Look through the workspace and explain what each file does',
    ],
  },
  {
    id: 'image',
    name: 'Image',
    hint: 'Describe the picture you want',
    tries: [
      'A lighthouse on black rocks at dusk, long exposure, soft rain',
      'Isometric cutaway of a tiny ramen shop, warm lamps',
      'Botanical ink drawing of a fern on aged paper',
    ],
  },
  {
    id: 'video',
    name: 'Video',
    hint: 'Describe a short scene, or attach a picture to animate',
    tries: [
      'Slow push-in on a steaming cup of tea by a rainy window',
      'Paper boats drifting down a street gutter after a storm',
    ],
  },
  {
    id: 'agent',
    name: 'Agent',
    hint: 'Give a goal with several steps',
    tries: [
      'Compare three open-source note apps and save a summary file',
      'Research beginner bouldering tips and write a two-week plan',
      'Find the latest llama.cpp release and list what changed',
    ],
  },
]
