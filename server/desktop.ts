// Starts the PC navigation helper (desktop.py) and passes requests to it.
import { spawn, type ChildProcess } from 'node:child_process'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { settings } from './config.ts'

type Answer = Record<string, unknown> & { id: number; error?: string }
let helper: ChildProcess | null = null
let active = false
let seq = 0
const pending = new Map<number, { ok: (a: Answer) => void; no: (e: Error) => void }>()
let owner = ''
let ended = (_run: string) => {}
/** Called when the user ends screen control from the system itself. */
export const onDesktopEnd = (f: (run: string) => void) => {
  ended = f
}
export const desktopActive = () => active
export const desktopOwner = () => owner
/** Only one reply may use the screen at a time. */
export function claimDesktop(run: string) {
  if (owner && owner !== run) throw new Error('Another chat is using the screen. Wait until it has finished.')
  owner = run
}
const drop = () => {
  for (const p of pending.values()) p.no(new Error('Screen control stopped.'))
  pending.clear()
}

function call(op: string, args: Record<string, unknown> = {}): Promise<Answer> {
  if (!helper) {
    const h = (helper = spawn('python3', [path.join(import.meta.dirname, 'desktop.py')], {
      stdio: ['pipe', 'pipe', 'ignore'],
    }))
    createInterface({ input: h.stdout! }).on('line', l => {
      const a = JSON.parse(l) as Answer
      const p = pending.get(a.id)
      pending.delete(a.id)
      if (a.error) p?.no(new Error(a.error))
      else p?.ok(a)
    })
    // An older helper that ends late must not disturb the one after it.
    const gone = () => {
      if (helper !== h) return
      const was = active ? owner : ''
      helper = null
      active = false
      owner = ''
      drop()
      if (was) ended(was)
    }
    h.on('error', gone)
    h.on('exit', gone)
    h.stdin!.on('error', () => {})
  }
  const id = ++seq
  return new Promise((ok, no) => {
    pending.set(id, { ok, no })
    helper!.stdin!.write(JSON.stringify({ ...args, op, id }) + '\n')
  })
}
export async function desktop(op: string, args: Record<string, unknown> = {}): Promise<Answer> {
  if (!settings().desktopControl) throw new Error('PC navigation is off. The user can turn it on in Settings.')
  if (!active) {
    if (!owner) throw new Error('Screen control stopped.') // stopped between two parts of one step
    await call('start')
    active = true
  }
  const r = await call(op, args)
  if (!['read', 'screenshot', 'peek', 'label'].includes(op)) await new Promise(ok => setTimeout(ok, 600))
  return r
}
/** Ends control at once. Closing the helper also closes KDE's remote-control session. */
export function stopDesktop(run?: string) {
  if (run && owner !== run) return
  active = false
  owner = ''
  const h = helper
  helper = null
  drop()
  h?.stdin?.end()
  if (h) setTimeout(() => h.kill('SIGKILL'), 1500).unref()
}
