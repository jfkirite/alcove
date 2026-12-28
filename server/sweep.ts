// Ends what commands with Full access left running. As a program of its own it waits until Alcove is gone, however that
// came about, and then does the same.
import fs from 'node:fs'

const end = (pid: number) => {
  try {
    process.kill(pid, 'SIGKILL')
  } catch {
    /* already gone */
  }
}
/** Ends every program with this mark, also what left its group. The mark is in one of its variables, or names its scope. */
export function sweep(mark: string) {
  const seen = new Set([String(process.pid)])
  const marked = (p: string) =>
    ['cgroup', 'environ'].some(f => {
      try {
        return fs.readFileSync(`/proc/${p}/${f}`, 'latin1').includes(mark)
      } catch {
        return false // it has ended, or is not the user's
      }
    })
  for (;;) {
    const left = fs.readdirSync('/proc').filter(p => /^\d+$/.test(p) && !seen.has(p) && marked(p))
    if (!left.length || seen.size > 10_000) return
    for (const p of left) {
      seen.add(p)
      end(Number(p))
    }
  }
}
// The other end of its stdin is held by Alcove and by nothing else.
if (process.argv[1] === import.meta.filename) process.stdin.resume().on('close', () => sweep(process.argv[2]))
