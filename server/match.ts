// Compares words the way people read them: capitals, accents, and letters that some keyboards don't have do not count.
// The search and the marks in the chat both use this, so they always agree.

const SAME: Record<string, string> = {
  ß: 'ss',
  æ: 'ae',
  œ: 'oe',
  ø: 'o',
  đ: 'd',
  ð: 'd',
  þ: 'th',
  ł: 'l',
  ı: 'i',
  ς: 'σ',
}
const ODD = new RegExp(`[${Object.keys(SAME).join('')}]`, 'g')
/** Accents, and the small signs for vowels that Hebrew and Arabic can leave out. */
const ACCENTS = /[\u0300-\u036f\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7\u064b-\u065f\u0670]/g
export const fold = (text: string) =>
  text
    .normalize('NFD')
    .replace(ACCENTS, '')
    .toLowerCase()
    .replace(ODD, c => SAME[c])
/** What a word is made of. The tokenizer in search.ts is told the same. */
const LETTER = '\\p{L}\\p{N}\\p{M}'
/** Languages written without spaces. Each sign counts as a word there. */
const ALONE = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}]/gu
export const spaced = (folded: string) => folded.replace(ALONE, ' $& ')
export const wordsOf = (text: string) => fold(text).match(new RegExp(`[${LETTER}]+`, 'gu')) ?? []

/** From this length on, a word is also found inside a longer one, such as "paper" in "newspaper". */
export const INSIDE = 5
/** Where the words are in a text, as pairs of from and to. */
export function marks(text: string, words: string[]): [from: number, to: number][] {
  if (!words.length) return []
  // Folding can change the length, so this keeps where each folded letter came from.
  const at: number[] = []
  let plain = '',
    from = 0
  for (const c of text) {
    const f = c < '\x80' ? c.toLowerCase() : fold(c)
    for (let i = 0; i < f.length; i++) at.push(from)
    plain += f
    from += c.length
  }
  at.push(from)
  const short = (w: string) => w.length < INSIDE && spaced(w) === w
  const all = [...words].sort((a, b) => b.length - a.length).map(w => (short(w) ? `(?<![${LETTER}])${w}` : w))
  return [...plain.matchAll(new RegExp(all.join('|'), 'gu'))].map(m => {
    let end = m.index + m[0].length
    while (at[end] === at[end - 1]) end++ // half of a letter that became two
    return [at[m.index], at[end]]
  })
}
/** The text in pieces, and whether each is one of the words. */
export function pieces(text: string, words: string[]): [text: string, found: boolean][] {
  const out: [string, boolean][] = []
  let done = 0
  for (const [from, to] of marks(text, words)) {
    if (from > done) out.push([text.slice(done, from), false])
    out.push([text.slice(from, to), true])
    done = to
  }
  if (done < text.length) out.push([text.slice(done), false])
  return out
}
