// Finds what someone meant when a word is misspelled.

/** How many letters have to be changed, added, left out or swapped with their neighbour to get from one word to another. */
export function distance(a: string, b: string): number {
  let [older, old] = [[] as number[], Array.from({ length: b.length + 1 }, (_, i) => i)]
  for (let i = 1; i <= a.length; i++) {
    const now = [i]
    for (let k = 1; k <= b.length; k++) {
      const same = a[i - 1] === b[k - 1] ? 0 : 1
      now[k] = Math.min(old[k] + 1, now[k - 1] + 1, old[k - 1] + same)
      if (i > 1 && k > 1 && a[i - 1] === b[k - 2] && a[i - 2] === b[k - 1]) now[k] = Math.min(now[k], older[k - 2] + 1)
    }
    ;[older, old] = [old, now]
  }
  return old[b.length]
}
/** Short words allow no mistake, or everything would look like everything. */
const allowed = (length: number) => (length < 4 ? 0 : length < 6 ? 1 : length < 10 ? 2 : 3)

/** The entries that come closest to what was written, all equally close, or none. `names` gives the spellings of one. */
export function closest<T>(written: string, entries: T[], names: (e: T) => string[]): T[] {
  const word = written.slice(0, 80)
  let best = allowed(word.length) + 1,
    found: T[] = []
  for (const e of entries) {
    const far = Math.min(
      best + 1,
      ...names(e)
        .filter(n => Math.abs(n.length - word.length) <= best)
        .map(n => distance(word, n)),
    )
    if (far > best || far > allowed(word.length)) continue
    if (far < best) found = []
    best = far
    found.push(e)
  }
  return found
}
