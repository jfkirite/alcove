// Messages on the desktop. Approvals for screen control appear there too, so answering one doesn't change the active window.
import { spawn } from 'node:child_process'
import { settings } from './config.ts'
import type { Part } from './db.ts'
import { visible } from './visible.ts'

export function notifyApproval(
  part: Extract<Part, { type: 'tool' }>,
  answer: (d: 'yes' | 'no') => void,
): { close: () => void } {
  const esc = (s: string) => visible(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').slice(0, 300)
  const body = [
    ...(part.about ?? []).map(a => `${a.label}: ${a.value}`),
    ...Object.entries(part.args)
      .filter(([k]) => k !== 'reason')
      .map(([k, v]) => `${k}: ${String(v)}`),
  ]
    .map(esc)
    .join('\n')
  const p = spawn(
    'notify-send',
    [
      '-u',
      'critical',
      '-a',
      settings().appName,
      '-A',
      'yes=Allow',
      '-A',
      'no=Decline',
      '--',
      `Allow ${part.name.replace('desktop_', 'screen: ')}?`,
      body,
    ],
    { stdio: ['ignore', 'pipe', 'ignore'] },
  )
  p.on('error', () => {}) // no notification program: the question is still in the app
  p.stdout.on('data', b => {
    const a = String(b).trim()
    if (a === 'yes' || a === 'no') answer(a)
  })
  return {
    close: () => {
      p.kill()
    },
  }
}

/** Tells the user that something that took a while is finished, wherever they are now. */
export function notifyDone(title: string, body: string) {
  const args = ['-a', settings().appName, '-i', 'alcove', '--', title, body.replace(/[<>&]/g, ' ').slice(0, 160)]
  spawn('notify-send', args, { stdio: 'ignore' }).on('error', () => {}) // no notification program
}
