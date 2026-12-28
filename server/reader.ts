// Turns a web page into the lines a person would read on it. Pages can be hostile: the text is walked once from start to
// end, and what the page hides from people is left out, because hidden text is a way to trick a model.
// It runs in a thread of its own (html-worker.ts), which is stopped when a page takes too long.
import { blank, hides, looker, type Look } from './unseen.ts'

/** `full` is the same line with the address of every link in it, when `text` leaves some out. */
export type Line = { text: string; full?: string }
export type Reading = {
  title: string
  lines: Line[]
  /** The page has scripts, so what it shows without them may not be all. */
  scripts: boolean
}
export type El = {
  tag: string
  at: Record<string, string>
  kids: (El | string)[]
  /** Letters of text that a person sees, and how many of them are links. */
  size: number
  linked: number
  /** How many links there are, and how many of those lead to places on this page or to other languages. */
  links: number
  aside: number
  /** What it is in, as a sum of the numbers below. */
  within: number
}
const words = (s: string) => new Set(s.split(' '))

const VOID = words('area base br col embed hr img input link meta param source track wbr')
/** What is in them is not HTML. */
const RAW = words('script style title textarea noscript iframe noembed noframes xmp')
const BLOCK = words(
  'address article aside blockquote body caption center dd details dialog div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup html li main menu nav ol p pre section summary table tbody td tfoot th thead tr ul',
)
const TABLE = words('table html'),
  CELL = words('td th caption table html'),
  LIST = words('ul ol menu dl td th table html'),
  ROW = words('tr table html')
/** Tags that people leave open, what ends them, and how far that reaches. */
const ENDS = new Map<string, [ended: Set<string>, within: Set<string>]>([
  ['li', [words('li'), LIST]],
  ['dt', [words('dt dd'), LIST]],
  ['dd', [words('dt dd'), LIST]],
  ['tr', [words('tr caption'), TABLE]],
  ['td', [words('td th'), ROW]],
  ['th', [words('td th'), ROW]],
  ['thead', [words('tr caption'), TABLE]],
  ['tbody', [words('thead tbody tfoot caption'), TABLE]],
  ['tfoot', [words('thead tbody caption'), TABLE]],
  ['a', [words('a'), BLOCK]],
])
const PARAGRAPH = words('p'),
  HOLDS_PARAGRAPH = words('td th caption button table html')
/** Never shown, or nothing to read. */
const DROP = words(
  'script style title textarea noscript iframe noembed noframes xmp head template svg canvas audio video object select datalist input dialog map',
)
/** More of either would only slow things down. */
const DEEPEST = 300,
  MOST = 250_000

const ENTITIES = new Map<string, string>(
  Object.entries({
    ...{ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", ensp: ' ', emsp: ' ', thinsp: ' ', ndash: '–', mdash: '—' },
    ...{ hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', sbquo: '‚', bdquo: '„', bull: '•', euro: '€' },
    ...{ trade: '™', minus: '−', rarr: '→', larr: '←', le: '≤', ge: '≥', ne: '≠', asymp: '≈', infin: '∞', zwnj: '' },
    ...{ zwj: '', lrm: '', rlm: '', shy: '', oelig: 'œ', OElig: 'Œ', scaron: 'š', Scaron: 'Š', Yuml: 'Ÿ' },
  }),
)
// The rest of the western letters have names in the order of their numbers.
'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml'
  .split(' ')
  .forEach((name, i) => ENTITIES.has(name) || ENTITIES.set(name, String.fromCharCode(160 + i)))
export const decodeEntities = (s: string) =>
  s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|\w{2,8});/gi, (all, e: string) => {
    if (e[0] !== '#') return ENTITIES.get(e) ?? ENTITIES.get(e.toLowerCase()) ?? all
    const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ''
  })
/**
 * Without the characters that nobody sees, because whole sentences can be written with some of them, and without heaps of
 * accents on one letter, which no language has and which take minutes to put in order.
 */
export const seen = (s: string) =>
  s
    .replace(/[\u00ad\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff\u{e0000}-\u{e0fff}]/gu, '')
    .replace(/(\p{M}{8})\p{M}+/gu, '$1')

// Taking the page apart ----------------------------------------------------------
function parse(html: string) {
  const make = (tag: string, at: El['at'] = {}): El => ({
    tag,
    at,
    kids: [],
    size: 0,
    linked: 0,
    links: 0,
    aside: 0,
    within: 0,
  })
  const body = make('html'),
    open = [body],
    styles: string[] = []
  let title = '',
    home = '', // where the addresses of the page start, when it says so
    scripts = false,
    outside = false, // more styles come from other files
    lost = 0, // open tags that were too deep to keep
    count = 0
  const end = (ended: Set<string> | string, within: Set<string>) => {
    for (let i = open.length - 1; i > 0; i--) {
      if (typeof ended === 'string' ? ended === open[i].tag : ended.has(open[i].tag)) return void (open.length = i)
      if (within.has(open[i].tag)) return
    }
  }
  const text = (s: string) => {
    const { kids } = open.at(-1)!,
      last = kids.at(-1)
    if (typeof last === 'string') kids[kids.length - 1] = last + s
    else kids.push(s)
  }
  const SPACE = /[\s/]*/y,
    WORD = /[^\s/>=]+|=/y,
    IS = /\s*=\s*/y,
    BARE = /[^\s>]*/y,
    NAME = /[a-z][^\s/>]*/iy
  const take = (r: RegExp, from: number) => {
    r.lastIndex = from
    return r.exec(html)?.[0] ?? ''
  }
  let i = 0
  while (i < html.length && count < MOST) {
    const lt = html.indexOf('<', i)
    if (lt < 0) {
      text(html.slice(i))
      break
    }
    if (lt > i) text(html.slice(i, lt))
    if (html.startsWith('<!--', lt)) {
      const to = html.indexOf('-->', lt + 2)
      if (to < 0) break
      i = to + 3
      continue
    }
    const closing = html[lt + 1] === '/',
      name = take(NAME, lt + (closing ? 2 : 1))
    if (!name) {
      if (closing || html[lt + 1] === '!' || html[lt + 1] === '?') {
        i = html.indexOf('>', lt) + 1
        if (!i) break
      } else {
        text('<')
        i = lt + 1
      }
      continue
    }
    // The attributes. A quote that never ends swallows the rest of the page, as in a browser.
    const at: El['at'] = {}
    i = lt + (closing ? 2 : 1) + name.length
    for (;;) {
      i += take(SPACE, i).length
      if (i >= html.length || html[i] === '>') break
      const key = take(WORD, i)
      i += key.length
      const is = take(IS, i)
      if (!is) {
        at[key.toLowerCase()] ??= ''
        continue
      }
      i += is.length
      const quote = html[i] === '"' || html[i] === "'" ? html[i] : ''
      const to = quote ? html.indexOf(quote, i + 1) : i + take(BARE, i).length
      at[key.toLowerCase()] ??= html.slice(quote ? i + 1 : i, to < 0 ? i : to)
      i = to < 0 ? html.length : to + quote.length
    }
    if (i >= html.length) break
    const self = html[i - 1] === '/'
    i++
    const tag = name.toLowerCase()
    if (closing) {
      if (lost && !VOID.has(tag)) {
        lost--
        continue
      }
      // An end tag that nothing in reach was opened for does not count. Ending a bold word never ends the part it is in.
      if (tag === 'a') {
        const a = open.findLast(e => e.tag === 'a')
        if (a && open.slice(open.indexOf(a) + 1).some(e => BLOCK.has(e.tag))) a.tag = 'span'
      }
      end(tag, !BLOCK.has(tag) ? BLOCK : /^(t|caption)/.test(tag) ? TABLE : CELL)
      continue
    }
    if (BLOCK.has(tag)) end(PARAGRAPH, HOLDS_PARAGRAPH)
    const ends = ENDS.get(tag)
    if (ends) end(...ends)
    count++
    const el = make(tag, at)
    if (tag === 'script') scripts = true
    if (tag === 'base') home ||= at.href ?? ''
    if (tag === 'link' && /stylesheet/i.test(at.rel ?? '')) outside = true
    if (RAW.has(tag)) {
      const close = new RegExp(`</${tag}[\\s/>]`, 'gi')
      close.lastIndex = i
      const to = close.exec(html)?.index ?? html.length
      // What is in a template is not on the page.
      if (tag === 'style' && !open.some(e => e.tag === 'template'))
        styles.push(
          at.media
            ? `@-media ${decodeEntities(at.media.slice(0, 300)).replace(/[{};]/g, '')}{${html.slice(i, to)}}`
            : html.slice(i, to),
        )
      if (tag === 'title' && !title && !open.some(e => e.tag === 'svg')) title = html.slice(i, to)
      i = to
      continue
    }
    if (tag === 'html' || tag === 'body') {
      Object.assign(body.at, at)
      continue
    }
    if (VOID.has(tag) || (self && open.some(e => e.tag === 'svg' || e.tag === 'math'))) open.at(-1)!.kids.push(el)
    else if (open.length >= DEEPEST) lost++
    else {
      open.at(-1)!.kids.push(el)
      open.push(el)
    }
  }
  outside ||= styles.some(s => s.includes('@import'))
  return { body, title, home, styles, outside, scripts }
}

// What a person does not see ------------------------------------------------------
const OFFSCREEN =
  /(^|\s)(([\w-]*[_-])?(sr-only|sr-text|visually-?hidden|screen-?reader(-text|-only)?|offscreen|assistive-text)|hidden|d-none|is-hidden)(\s|$)/i
/** Classes that show such a part again on a large screen. */
const LARGER = /(^|\s)((sm|md|lg|xl|2xl):(block|flex|grid|inline|table|contents)|d-(sm|md|lg|xl)-(?!none))/
const gone = ({ at: { hidden, class: cls = '' } }: El) =>
  (hidden !== undefined && hidden !== 'until-found') || (OFFSCREEN.test(cls) && !LARGER.test(cls))
const CONTENT = 1,
  HEADING = 2,
  QUOTE = 4,
  FORM = 8
const holds = (e: El) =>
  (/^(article|main|section|blockquote)$/.test(e.tag) || e.at.role === 'main' ? CONTENT : 0) |
  (/^(h[1-6]|summary|dt)$/.test(e.tag) ? HEADING : 0) |
  (e.tag === 'blockquote' ? QUOTE : 0) |
  (e.tag === 'form' ? FORM : 0)
/** Leaves out what is not shown, and measures the rest. `above`: what the part is in. */
function weigh(e: El, see: ReturnType<typeof looker>, look: Look, above: El[] = [], layered = false) {
  const kids: El['kids'] = [],
    within = e.within | holds(e),
    dark = blank(look)
  above.push(e)
  const styles = e.kids.map(k => (typeof k === 'string' ? undefined : see.styleOf(k, above)))
  layered ||= e.kids.some((k, i) => typeof k !== 'string' && see.layer(k, styles[i]!))
  for (const [i, k] of e.kids.entries()) {
    if (typeof k === 'string') {
      if (dark && k.trim()) continue
      kids.push(k)
      e.size += k.trim().length
      continue
    }
    if (DROP.has(k.tag) || gone(k) || hides(styles[i]!)) continue
    k.within = within
    weigh(k, see, see.lookOf(k, styles[i]!, look, layered), above, layered)
    // The number of a footnote, and the sign that links to a heading.
    if (k.links && k.aside === k.links && k.size < (k.tag === 'sup' ? 12 : k.tag === 'a' ? 2 : 0)) continue
    kids.push(k)
    e.size += k.size
    e.linked += k.linked
    e.links += k.links
    e.aside += k.aside
  }
  above.pop()
  e.kids = kids
  // A telephone number is something to read, also when it can be pressed.
  if (e.tag !== 'a' || !e.at.href || /^(tel|mailto):/i.test(e.at.href)) return
  e.linked = e.size
  e.links = 1
  e.aside = Number(e.at.href[0] === '#' || !!e.at.hreflang)
}

// What belongs to the site and not to the page --------------------------------------
const ROLES = /^(navigation|banner|search|complementary|dialog|alertdialog|menu|menubar|toolbar|tooltip)$/
/** Parts of the names that sites give to such things. */
const SITE =
  /(^|[\s_-])(cookies?|consent|gdpr|onetrust\w*|cookiebot\w*|newsletter|subscribe|signup|breadcrumbs?|share|sharing|social|related|recommend(ed|ations)|promo|adverts?|advertisement|ads?|sponsor(ed)?|popup|modal|pagination|noprint|no-print|navbox|editsection|references|reflist|catlinks|printfooter|ambox|sistersitebox|hatnote|toc|skip\w*|jump-link)($|[\s_-])/i
const MENU =
  /(^|[\s_-])(menus?|nav|navbar|navigation|navigator|dropdown|side-?bar|toolbar|portlet|footer|header|lang(uages?)?)($|[\s_-])/i
const FACTS = /infobox|fact-?box|facts|key-?data/i
/** The class says that something is there or not, and is not its name. */
const named = (e: El) =>
  `${e.at.class ?? ''} ${e.at.id ?? ''}`
    .replace(/(^|\s)(has|with|no(?!-?print)|is|js|without)-\S*/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1-$2')

/** Small shops write their opening hours and their address in the footer. What is mostly links or law is left out. */
const tells = (e: El) => e.size - e.linked > 20 && e.size - e.linked < 600 && !/(^|\s)mw-footer/.test(e.at.class ?? '')

const isFooter = (e: El) => e.tag === 'footer' || e.at.role === 'contentinfo'

type Way = { root: El; /** Nothing says where the main part is, so lists of links can be menus. */ loose: boolean }
function extra(e: El, way: Way): boolean {
  // Below an article or a comment it says who wrote it, and when.
  if (isFooter(e)) return !(e.within & QUOTE) && !(e.within & CONTENT && tells(e) && e.linked < e.size / 2)
  if (e.tag === 'nav' || ROLES.test(e.at.role ?? '')) return true
  if (e.tag === 'label') return !!(e.within & FORM)
  if (e.tag === 'button') return !(e.within & HEADING)
  if (e.tag === 'header' && !(e.within & CONTENT) && way.loose) return true
  // A list of places on this page, or of the same page in other languages.
  if (e.links > 2 && e.aside > e.links * 0.6 && e.linked > e.size * 0.7 && !CELL.has(e.tag)) return true
  if (e.size > way.root.size / 2) return false
  const name = named(e)
  if (e.tag === 'aside' && !FACTS.test(name)) return true
  if (SITE.test(name)) return true
  if (e.tag === 'form' && e.size - e.linked < 400) return true
  const share = e.linked / Math.max(1, e.size)
  if (share > 0.5 && MENU.test(name)) return true
  return (
    way.loose && e.links > 3 && share > 0.75 && e.linked / e.links < 25 && /^(ul|ol|div|p|table|section)$/.test(e.tag)
  )
}

// Writing it down -------------------------------------------------------------------
type Link = { to: string; file: boolean }
/** `gap`: two parts stand side by side here, without a space in the page itself. */
type Bit = { t: string; link?: Link; gap?: boolean }
const FILE = /\.(zip|gz|xz|bz2|zst|7z|deb|rpm|appimage|flatpakref|exe|msi|dmg|iso|pdf|docx?|xlsx?|odt|epub|csv|apk)$/i
/** Part of a word can be in one of these. */
const STYLED = words('b i u s em strong small mark sup sub font wbr br code')
const TRACKING = /^(utm_\w+|fbclid|gclid|mc_[ce]id|igshid|ref_?src|at_medium|at_campaign)$/
const tidy = (s: string) => s.replace(/\s+/g, ' ').trim()

/**
 * How much a page can say, in bytes. No page that is fetched has more, but the cells of a table that reach over many rows
 * are written again in each, and the app itself goes over all of it later.
 */
const ROOM = 4_000_000

function write(way: Way, base: string, from = way.root, room = ROOM): Line[] {
  let lines: Line[] = [],
    bits: Bit[] = [],
    lead = '', // the sign of a list, before the next line
    term = '', // a word that the next line explains
    pre = false,
    cell = 0, // in the cell of a table, where addresses would cost too much, unless the row is little else
    free = false,
    depth = 0,
    link: Link | undefined,
    over: Link | undefined // a link without words of its own, laid over the headline that follows
  const given = new Set<string>()

  const follow = (href = ''): Link | undefined => {
    if (!href || href[0] === '#') return
    const u = URL.parse(decodeEntities(href), base)
    if (!u || !/^https?:$/.test(u.protocol) || u.username || u.password) return
    for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k)
    if (u.href.length > 400 || u.href.split('#')[0] === base.split('#')[0]) return
    return { to: u.href, file: FILE.test(u.pathname) }
  }
  const put = (text: string, full = text) => {
    if (!cell) room -= Buffer.byteLength(text) + 4 + (full === text ? 0 : full.length / 2)
    if (room > 0) lines.push(full === text ? { text } : { text, full })
  }
  /** Ends the line. The address of a link is written when the line is little else, or when it leads to a file. */
  const flush = () => {
    const parts: Bit[] = []
    let gap = false,
      before = ''
    for (const b of bits) {
      gap ||= !!b.gap
      if (!b.t) continue
      const last = parts.at(-1),
        apart = gap && !pre && /[\p{L}\p{N}!?)%:]/u.test(before) && /[\p{L}\p{N}\p{Sc}(]/u.test(b.t[0])
      if (last && apart) last.t += ' '
      if (last && last.link === b.link) last.t += b.t
      else parts.push({ ...b })
      gap = false
      before = b.t.slice(-1)
    }
    bits = []
    const all = parts.reduce((n, p) => n + p.t.trim().length, 0),
      linked = parts.reduce((n, p) => n + (p.link ? p.t.trim().length : 0), 0)
    if (!all) return
    over = undefined
    if (pre) {
      const code = parts.map(p => p.t).join('')
      for (const l of code.replace(/^\n/, '').trimEnd().split('\n')) put(l)
      return
    }
    const most = linked > all * 0.6 && (!cell || free)
    /** Whether the address is worth its room: the link is what the line is about. */
    const told = (l: Link, label: string) =>
      l.file || (most && !given.has(l.to) && (label.length >= 20 || label.length > all * 0.4))
    const shown = (every: boolean) =>
      tidy(
        parts
          .map(({ t, link: l }) => {
            const label = tidy(t.replace(/[[\]]/g, ' '))
            if (!l || !label || !(every || told(l, label))) return t
            return `${/\s/.test(t[0]) ? ' ' : ''}[${label}](${l.to})${/\s/.test(t.slice(-1)) ? ' ' : ''}`
          })
          .join(''),
      )
    const text = shown(false),
      full = shown(true)
    // Signs between links, and "Read more" below a headline that was a link to the same place.
    const again = parts.every(p => !p.t.trim() || (p.link && given.has(p.link.to))) && all < 25
    if (!cell && (!/[\p{L}\p{N}]/u.test(text) || again)) return
    if (most) for (const p of parts) if (p.link) given.add(p.link.to)
    const start = '  '.repeat(Math.min(6, Math.max(0, depth - 1))) + lead + term
    if (lead) lead = '  '
    term = ''
    if (lines.at(-1)?.text !== start + text) put(start + text, start + full)
  }
  const walk = (e: El) => {
    let beside = false
    for (const k of e.kids) {
      if (typeof k === 'string') bits.push({ t: decodeEntities(k), link })
      else if (!extra(k, way)) {
        if (beside && !STYLED.has(k.tag)) bits.push({ t: '', gap: true })
        element(k)
      }
      beside = typeof k !== 'string'
    }
  }
  const noTerm = () => {
    if (term) put(term.trim())
    term = ''
  }
  /** What is in an element as one line. */
  const inOne = (e: El): Line => {
    const before = { lines, bits, lead, term, depth }
    ;[lines, bits, lead, term, depth] = [[], [], '', '', 0]
    cell++
    walk(e)
    flush()
    cell--
    const own = lines.filter(l => l.text.trim())
    ;({ lines, bits, lead, term, depth } = before)
    const text = own.map(l => l.text.trim()).join(', '),
      full = own.map(l => (l.full ?? l.text).trim()).join(', ')
    return full === text ? { text } : { text, full }
  }
  const table = (t: El) => {
    const rows: El[] = []
    const find = (e: El) => {
      for (const k of e.kids)
        if (typeof k !== 'string') {
          if (k.tag === 'tr') rows.push(k)
          else if (/^t(head|body|foot)$/.test(k.tag)) find(k)
          else if (k.tag === 'caption' && k.size) {
            flush()
            put('')
            walk(k)
            flush()
          }
        }
    }
    find(t)
    if (!rows.length) return walk(t)
    const cells = (r: El) => r.kids.filter((k): k is El => typeof k !== 'string' && (k.tag === 'td' || k.tag === 'th'))
    const wide = rows.some(r => cells(r).length > 1)
    // Old pages use tables to put things in their places.
    const built = (e: El): boolean =>
      e.kids.some(k => typeof k !== 'string' && (/^(table|h[1-6]|pre|article|section)$/.test(k.tag) || built(k)))
    const facts = FACTS.test(named(t))
    if (
      !facts &&
      (!wide ||
        /presentation|none/.test(t.at.role ?? '') ||
        rows.some(r => cells(r).some(c => c.size > 700 || built(c))))
    ) {
      for (const r of rows) {
        for (const c of cells(r)) {
          // What stands beside each other in a row is short when it belongs together.
          if (r.size > 300) flush()
          walk(c)
          bits.push({ t: ' ' })
        }
        flush()
      }
      return
    }
    const below = new Map<number, { left: number; line: Line }>(),
      all: { row: Line[]; fact: boolean }[] = []
    for (const r of rows) {
      const own = cells(r).filter(c => !extra(c, way)),
        row: Line[] = []
      const carry = () => {
        for (let b = below.get(row.length); b && b.left > 0; b = below.get(row.length)) {
          b.left--
          row.push(b.line)
        }
      }
      free = !facts && r.linked > r.size * 0.6 && own.every(c => c.tag === 'td')
      for (const c of own) {
        carry()
        const line = inOne(c),
          left = Math.min(200, Number(c.at.rowspan) || 1) - 1
        let spans = 0
        for (let n = Math.min(12, Number(c.at.colspan) || 1); n > 0 && row.length < 60; n--) {
          if (left > 0) below.set(row.length, { left, line })
          else below.delete(row.length)
          // A heading over several columns belongs to each of them.
          row.push(!spans || (c.tag === 'th' && own.length > 1) ? line : { text: '' })
          spans++
        }
      }
      carry()
      free = false
      if (row.some(c => c.text)) all.push({ row, fact: own.length === 2 && own[0].tag === 'th' && own[1].tag === 'td' })
    }
    const used = all.reduce<boolean[]>((u, { row }) => (row.forEach((c, i) => (u[i] ||= !!c.text)), u), [])
    for (const { row, fact } of all) {
      if (room <= 0) break
      const join = (key: 'text' | 'full') => {
        const said = row.flatMap((c, i) => (used[i] ? [c[key] ?? c.text] : []))
        return fact
          ? `${said[0].replace(/:$/, '')}: ${said.slice(1).join(' ').trim()}`
          : said.join(' | ').replace(/( \| )+$/, '')
      }
      put(join('text'), join('full'))
    }
  }
  const element = (e: El) => {
    const { tag } = e
    if (tag === 'br') return pre ? void bits.push({ t: '\n', link }) : flush()
    // Formulas are pictures, with the same in words.
    if (tag === 'img')
      return void (
        /math|latex|tex\b/i.test(e.at.class ?? '') &&
        bits.push({ t: ` ${decodeEntities(e.at.alt ?? '').slice(0, 200)} ` })
      )
    if (VOID.has(tag)) return
    if (tag === 'math')
      return e.at.alttext ? void bits.push({ t: decodeEntities(e.at.alttext).slice(0, 200) }) : walk(e)
    if (tag === 'a') {
      const outer = link
      link = follow(e.at.href) ?? outer
      if (!e.size) over = link
      walk(e)
      link = outer
      return
    }
    if (tag === 'sup' || tag === 'sub') {
      const t = inOne(e).text
      const { t: before = '' } = bits.at(-1) ?? {}
      // A power, such as 10^6.
      return void bits.push({
        t: tag === 'sup' && /[\p{L}\p{N})]$/u.test(before) && /^[-−+\d]+$/.test(t) ? `^${t}` : t,
        link,
      })
    }
    if (tag === 'code' && !pre && e.size && e.size < 200) {
      bits.push({ t: '`', link })
      walk(e)
      return void bits.push({ t: '`', link })
    }
    if (!BLOCK.has(tag)) return walk(e)
    if (pre) {
      // Some pages put each line of code in a part of its own.
      walk(e)
      if (!bits.at(-1)?.t.endsWith('\n')) bits.push({ t: '\n' })
      return
    }
    flush()
    if (tag === 'pre') {
      if (!e.size) return
      noTerm()
      put('```')
      pre = true
      walk(e)
      flush()
      pre = false
      put('```')
    } else if (tag === 'table') {
      noTerm()
      table(e)
    } else if (/^h[1-6]$/.test(tag)) {
      const above = over,
        { text } = inOne(e),
        own = find(e, k => k.tag === 'a' && k.size > e.size * 0.6)[0]
      if (!text) return
      noTerm()
      const before = [lead, depth] as const
      if (!cell) {
        put('')
        ;[lead, depth] = ['#'.repeat(Number(tag[1])) + ' ', 0]
      }
      bits.push({ t: text, link: (own && follow(own.at.href)) ?? link ?? above })
      flush()
      ;[lead, depth] = before
    } else if (tag === 'ul' || tag === 'ol' || tag === 'menu') {
      noTerm()
      let n = Number(e.at.start) || 1
      const outer = lead
      depth++
      for (const k of e.kids) {
        if (typeof k === 'string' || extra(k, way)) continue
        lead = tag === 'ol' && !cell ? `${n++}. ` : cell ? '' : '- '
        if (k.tag === 'li') walk(k)
        else element(k)
        flush()
        lead = ''
      }
      depth--
      lead = outer
    } else if (tag === 'dt') {
      const { text } = inOne(e)
      noTerm()
      term = text && `${text.replace(/:$/, '')}: `
    } else if (tag === 'dl') {
      walk(e)
      flush()
      noTerm()
    } else {
      walk(e)
      flush()
    }
  }
  walk(from)
  flush()
  return lines.filter((l, i) => l.text || (i && lines[i - 1].text && i < lines.length - 1))
}

function find(e: El, is: (e: El) => boolean, out: El[] = []): El[] {
  for (const k of e.kids)
    if (typeof k !== 'string') {
      if (is(k)) out.push(k)
      else find(k, is, out)
    }
  return out
}
const lettersOf = (lines: Line[]) => lines.reduce((n, l) => n + l.text.length, 0)

export function readPage(html: string, address: string): Reading {
  const { body, title, home, styles, outside, scripts } = parse(html),
    base = URL.parse(decodeEntities(home), address)?.href ?? address
  const see = looker(styles, outside)
  weigh(body, see, see.start(body))
  const largest = (is: (e: El) => boolean) => find(body, is).sort((a, b) => b.size - a.size)[0]
  const main = largest(e => e.tag === 'main' || e.at.role === 'main'),
    article = largest(e => e.tag === 'article' || e.at.role === 'article')
  const root = main?.size > 200 ? main : article?.size > body.size * 0.4 ? article : body
  let lines = write({ root, loose: root === body }, base)
  // Leaving out lists of links must not leave out the page. When little is left, the page is one, or was built oddly.
  if (root === body && lettersOf(lines) < (body.size - body.linked) * 0.5 + body.linked * 0.2)
    lines = write({ root, loose: false }, base)
  if (lettersOf(lines) < 200 && body.size > 400) {
    const all = write({ root: body, loose: false }, base)
    if (lettersOf(all) > lettersOf(lines) * 2) lines = all
  }
  // All of them together get little room, and more would not be a footer.
  let room = 20_000
  for (const foot of find(body, isFooter)) {
    if (room <= 0) break
    const said = (
      tells(foot) && extra(foot, { root, loose: true }) ? write({ root: body, loose: true }, base, foot, room) : []
    ).filter(l => !/^[-#\s]*\[.*\]\(\S*\)$/.test(l.text))
    // Hours, telephone numbers and addresses have numbers in them, besides the year.
    if (said.some(l => /\d|@/.test(l.text.replace(/\b(19|20)\d\d\b/g, '')))) {
      lines.push({ text: '' }, ...said)
      room -= lettersOf(said)
    }
  }
  return {
    title: tidy(seen(decodeEntities(title))).slice(0, 200),
    lines: lines.map(l => ({ text: seen(l.text), ...(l.full && { full: seen(l.full) }) })),
    scripts,
  }
}
