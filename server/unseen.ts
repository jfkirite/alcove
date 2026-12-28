// What a person would not see on a web page: parts that are not shown, and text that is as good as invisible. Hidden
// text is a way to trick a model. Only what the page itself says about its looks counts, because files with more styles
// are not loaded, so this finds most of it and not all.
import { decodeEntities, type El } from './reader.ts'

/** One step of a selector, such as `p.note[data-x]`. */
type Step = { tag: string; names: string[]; at: [name: string, value?: string][] }
type Says = [name: string, value: string, strong: boolean]
type Rule = { steps: Step[]; /** Not for these. */ but?: Step[]; says: Says[]; weight: number; nth: number }
export type Style = Map<string, string>
type Color = [red: number, green: number, blue: number, solid: number]
/** What text takes over from the part it is in. Without a colour it is not known. */
export type Look = { ink?: Color; ground?: Color; size: number }

const TELLS =
  /^(display|visibility|content-visibility|opacity|color|-webkit-text-fill-color|(-webkit-)?background-clip|background(-color|-image)?|font(-size)?|clip|clip-path|text-indent|left|right|top|bottom|margin(-left|-right|-top|-bottom)?|transform|transition.*|animation.*|(max-)?(height|width)|flex(-grow)?|overflow(-[xy])?|position|text-shadow|-webkit-text-stroke.*)$/
const SHOWS = /^(none|contents|(-\w+-)?(inline|block|flex|grid|table|list|flow|box|ruby|initial|inherit|unset|revert))/
const PICTURE = /^(img|picture|video|canvas|svg|iframe|object)$/
/** The window of a computer. Styles for smaller screens or for paper do not count. */
const WINDOW = { width: 1280, height: 800 }
/** What else a page can ask, and what is so on a computer. */
const COMPUTER =
  /^\((orientation:landscape|(any-)?hover(:hover)?|(any-)?pointer(:fine)?|color|prefers-[\w-]+:(light|no-preference))\)$/
const PHONE = /^\((orientation:portrait|(any-)?hover:none|(any-)?pointer:(none|coarse)|prefers-[\w-]+:[\w-]+)\)$/
/** Selectors that fit some of the parts beside each other. */
const SOME = /:(first|last|only|nth|not)[\w-]*(\([^()]*\))?/g

/** A length in pixels, when it is a plain number. `own` is the size of the letters around it. */
function pixels(v = '', own = 16): number | undefined {
  const [, n, unit = ''] = /^([-+]?(?:\d+\.?\d*|\.\d+))(px|pt|r?em|%)?$/.exec(v) ?? []
  return n === undefined ? undefined : Number(n) * ({ pt: 4 / 3, em: own, rem: 16, '%': own / 100 }[unit] ?? 1)
}
/** The first colour in a value, as far as it is written in a common way. */
function colorIn(v: string): Color | undefined {
  const [said = ''] = /#[\da-f]{3,8}\b|\b(rgb|hsl)a?\([^)]*\)|\b(white|black|transparent)\b/.exec(v) ?? [],
    hex = { white: 'fff', black: '000', transparent: '0000' }[said] ?? (said[0] === '#' ? said.slice(1) : '')
  if (hex) {
    const [r = 0, g = 0, b = 0, solid = 255] = (hex.length < 6 ? [...hex].map(c => c + c) : hex.match(/../g)!).map(c =>
      parseInt(c, 16),
    )
    return [r, g, b, solid / 255]
  }
  const n = said.match(/[\d.]+%?/g)?.map(x => (x.endsWith('%') ? parseFloat(x) / 100 : Number(x)))
  if (!n || n.length < 3) return
  const solid = n[3] ?? 1
  // Of the colours written by their tint only white and black are worked out.
  if (said[0] === 'h')
    return n[2] > 0.99 || n[2] < 0.01 || solid < 0.1 ? [n[2] * 255, n[2] * 255, n[2] * 255, solid] : undefined
  const [r, g, b] = said.includes('%') && n[0] <= 1 && n[1] <= 1 && n[2] <= 1 ? n.map(x => x * 255) : n
  return [r, g, b, solid]
}
const same = (a?: Color, b?: Color) => !!a && !!b && [0, 1, 2].every(i => Math.abs(a[i] - b[i]) < 12)
/** Text in this look can't be read by a person. */
export const blank = ({ ink, ground, size }: Look) => size < 4 || (!!ink && ink[3] < 0.1) || same(ink, ground)

const sayings = (style: string): Says[] =>
  style.split(';').flatMap((d): Says[] => {
    const i = d.indexOf(':'),
      name = d.slice(0, i).trim().toLowerCase()
    if (i < 1 || !TELLS.test(name)) return []
    const value = d
      .slice(i + 1, i + 300)
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' ')
    return name === 'display' && !SHOWS.test(value)
      ? []
      : [[name, value.replace(/ ?! ?important$/, ''), value.endsWith('important')]]
  })
function withoutNotes(css: string): string {
  let out = ''
  for (let i = 0; i < css.length;) {
    const from = css.indexOf('/*', i),
      to = from < 0 ? -1 : css.indexOf('*/', from + 2)
    out += css.slice(i, from < 0 ? css.length : from)
    i = from < 0 || to < 0 ? css.length : to + 2
  }
  return out
}
/** The selectors of a rule. A comma in brackets does not part them. */
function selectorsOf(heads: string): string[] {
  const out = ['']
  let depth = 0
  for (const s of heads.split(/([(),])/)) {
    depth += Number(s === '(') - Number(s === ')')
    if (s === ',' && !depth) out.push('')
    else out[out.length - 1] += s
  }
  return out
}
/** Selectors that depend on more than the tags, names and marks of what something is in are left alone. */
function stepsOf(selector: string): Step[] | undefined {
  const steps: Step[] = []
  if (selector.length > 300) return
  for (const s of selector
    .trim()
    .replace(/\s*>\s*/g, ' ')
    .split(/\s+/)) {
    const m =
      /^([a-z][\w-]*|\*|:root)?((?:[.#](?:[^\s.#:[\]()>+~*\\]|\\.)+|\[[\w-]+(?:=["']?[^"'\]=]*["']?)?\])*)$/i.exec(s)
    if (!m || !s) return
    const more = m[2].match(/\[[^\]]*\]|[.#](?:[^.#[\\]|\\.)+/g) ?? [],
      tag = (m[1] ?? '').toLowerCase().replace('*', '')
    steps.push({
      tag: /^(body|:root)$/.test(tag) ? 'html' : tag,
      names: more.filter(x => x[0] !== '[').map(x => x.replace(/\\(.)/g, '$1')),
      at: more
        .filter(x => x[0] === '[')
        .map(x => {
          const [name, value] = x.slice(1, -1).split('=')
          return [name.toLowerCase(), value?.replace(/["']/g, '')]
        }),
    })
  }
  return steps
}
function forWindow(head: string): boolean {
  const [, kind, what] = /^\s*@([\w-]+)([^]*)/.exec(head) ?? []
  // What stands beside a whole sheet counts also when it is not understood.
  const whole = kind === '-media'
  if (kind !== 'media' && !whole) return kind === 'layer' || kind === 'supports'
  return what
    .replace(/\bnot (print|speech)\b/gi, 'all')
    .split(',')
    .some(
      m =>
        !/\b(print|speech|not)\b/i.test(m) &&
        (m.match(/\([^()]*\)/g) ?? []).every(c => {
          const said = c.replace(/\s/g, '').toLowerCase()
          if (COMPUTER.test(said) || PHONE.test(said)) return COMPUTER.test(said)
          // "(min-width: 768px)", "(width >= 768px)" or "(768px <= width)"
          const [, first, side, n, unit] =
            /^\((?:([\d.]+)(?:px|r?em)<=?)?(min-width:|max-width:|min-height:|max-height:|(?:width|height)(?:[<>]=?)?)(?:([\d.]+)(px|r?em))?\)$/.exec(
              said,
            ) ?? []
          if (!side || (!first && !n)) return whole
          const is = side.includes('width') ? WINDOW.width : WINDOW.height,
            size = (v: string) => Number(v) * (unit === 'em' || unit === 'rem' || /[\d.]r?em</.test(said) ? 16 : 1)
          return (!first || size(first) <= is) && (!n || (/min|>/.test(side) ? size(n) <= is : size(n) >= is))
        }),
    )
}
/** The rules in the styles of the page, by what they are about in the end: a name, a mark or a tag. */
function rulesIn(sheets: string[]): Map<string, Rule[]> {
  const out = new Map<string, Rule[]>()
  let nth = 0
  for (const sheet of sheets) {
    const counts = [true]
    for (const part of withoutNotes(sheet).split('}')) {
      const rules = part.split('{'),
        does = rules.length > 1 ? rules.pop()! : undefined
      if (does === undefined) {
        if (counts.length > 1) counts.pop()
        continue
      }
      for (const r of rules.slice(0, -1)) counts.push(counts.at(-1)! && forWindow(r.slice(r.lastIndexOf(';') + 1)))
      const all = counts.at(-1) ? sayings(does) : []
      if (!all.length) continue
      const heads = rules.at(-1)!
      // Where a rule for the first row, or for a layer in front of a part, fits is not worked out. So what it shows is
      // shown, and a background it gives is one that is not known.
      const ground: Says[] = all.some(([n, v]) => /^background/.test(n) && !/^(none|transparent|in|un)/.test(v))
          ? [['layer', all.findLast(([n]) => /^background/.test(n))![1], false]]
          : [],
        shown = all.filter(([n, v]) => (n === 'display' && v !== 'none') || (n === 'visibility' && v === 'visible'))
      for (const s of selectorsOf(heads.slice(heads.lastIndexOf(';') + 1))) {
        let steps = stepsOf(s),
          says = all,
          more = 0
        if (!steps && s.length < 300) {
          const layer = /::?(before|after)\s*$/.exec(s)?.[0]
          says = layer ? ground : [...shown, ...ground]
          more = 100
          steps = says.length ? stepsOf(layer ? s.slice(0, -layer.length) : s.replace(SOME, '')) : undefined
        }
        // ":not(.old)" on the part itself is easy to tell.
        const but = more
          ? (/:not\(([^()]*)\)[^\s>+~]*$/.exec(s)?.[1].split(',') ?? []).flatMap(n => {
              const one = stepsOf(n)
              return one?.length === 1 ? one : []
            })
          : undefined
        const last = steps?.at(-1)
        if (!steps || !last) continue
        const weight = steps.reduce(
          (n, x) =>
            n + x.names.reduce((k, m) => k + (m[0] === '#' ? 10_000 : 100), x.at.length * 100 + (x.tag ? 1 : 0)),
          more,
        )
        const key = last.names[0] ?? (last.at[0] ? `[${last.at[0][0]}` : last.tag)
        const rule = { steps, but, says, weight, nth: nth++ }
        if (out.has(key)) out.get(key)!.push(rule)
        else out.set(key, [rule])
      }
    }
  }
  return out
}

/** Styles that hide a part with all that is in it. Fading in is not hiding: many pages start that way. */
export function hides(s: Style): boolean {
  const is = (name: string, r: RegExp) => r.test(s.get(name) ?? ''),
    moves = [...s.keys()].some(k => /^(transition|animation)/.test(k)),
    // The first length, and of all four sides the left one.
    off = (name: string, most: number) =>
      (s.get(name) ?? '').split(' ').some((v, i) => i % 3 === 0 && (pixels(v) ?? 0) <= -most),
    clear = s.get('opacity') ?? ''
  return (
    s.get('display') === 'none' ||
    is('visibility', /^(hidden|collapse)/) ||
    is('content-visibility', /^hidden/) ||
    (clear !== '' && parseFloat(clear) / (clear.endsWith('%') ? 100 : 1) < 0.1 && !moves && !s.has('transform')) ||
    is('clip', /^rect\(([01](px)?[ ,)]+)+$/) ||
    is('clip-path', /^(inset\((50|100)%|(circle|ellipse)\(0(?![.\d]))/) ||
    off('text-indent', 100) ||
    // Not the margin below, which columns of the same height are made with.
    ['left', 'right', 'top', 'bottom', 'margin', 'margin-left', 'margin-right', 'margin-top'].some(n => off(n, 1000)) ||
    (is('transform', /scale(3d|x|y)?\(0(\.0\d*)?[ ,)]/) && !moves) ||
    is('transform', /translate[^)]*[(, ]-?\d{4}/) ||
    (['height', 'width', 'max-height', 'max-width'].some(
      n => is(n, /^[01](px)?$/) && !(n === 'width' && (is('flex', /^[1-9]/) || is('flex-grow', /^[1-9]/))),
    ) &&
      ['overflow', 'overflow-x', 'overflow-y'].some(n => is(n, /hidden|clip/)))
  )
}
const NOTHING: Style = new Map()

/** Looks at the parts of a page one after the other. `outside`: more styles come from other files. */
export function looker(sheets: string[], outside: boolean) {
  const rules = rulesIn(sheets),
    names = new Map<El, Set<string>>()
  const namesOf = (e: El) => {
    let all = names.get(e)
    if (!all) {
      all = new Set((e.at.class ?? '').split(/\s+/).map(c => '.' + c))
      if (e.at.id) all.add('#' + e.at.id)
      names.set(e, all)
    }
    return all
  }
  const fits = ({ tag, names, at }: Step, e: El) =>
    (!tag || tag === e.tag) &&
    names.every(n => namesOf(e).has(n)) &&
    at.every(([n, v]) => e.at[n] !== undefined && (v === undefined || v === e.at[n]))
  const applies = ({ steps, but }: Rule, e: El, above: El[]) => {
    let i = steps.length - 1
    if (!fits(steps[i], e) || but?.some(s => fits(s, e))) return false
    for (let k = above.length - 1; i > 0 && k >= 0; k--) if (fits(steps[i - 1], above[k])) i--
    return !i
  }
  const styleOf = (e: El, above: El[]): Style => {
    const own = e.at.style ? sayings(withoutNotes(decodeEntities(e.at.style))) : [],
      said = rules.size
        ? [...namesOf(e), ...Object.keys(e.at).map(k => '[' + k), e.tag, '']
            .flatMap(k => rules.get(k) ?? [])
            .filter(r => applies(r, e, above))
            .sort((a, b) => a.weight - b.weight || a.nth - b.nth)
            .flatMap(r => r.says)
        : []
    const old: Says[] = []
    if (e.at.bgcolor) old.push(['background', e.at.bgcolor.toLowerCase(), false])
    if (e.at.background) old.push(['background-image', 'url()', false])
    if (e.tag === 'font' && e.at.color) old.push(['color', e.at.color.toLowerCase(), false])
    const all = [...old, ...said, ...own]
    if (!all.length) return NOTHING
    const style: Style = new Map()
    for (const strong of [false, true])
      for (const [name, value, s] of all) {
        if (s !== strong) continue
        // The short forms set the same as the long ones.
        if (name === 'font')
          style.set('font-size', /(?:^| )([\d.]+(?:px|pt|r?em|%)?)(?:\/| \/|$| (?![\d.]))/.exec(value)?.[1] ?? value)
        else style.set(name === 'background-color' ? 'background' : name, value)
        if (name === 'background') style.delete('background-image')
      }
    return style
  }
  /** `layered`: pictures or coloured layers are beside it, so a part with a place of its own can lie on them. */
  const lookOf = (e: El, s: Style, up: Look, layered: boolean): Look => {
    const size = s.get('font-size'),
      ink = s.get('-webkit-text-fill-color') ?? s.get('color'),
      back = s.get('background') ?? '',
      behind = colorIn(back),
      image = s.get('background-image') ?? ''
    const painted = /url\(|gradient|image/.test(back) || !/^(none|initial|)$/.test(image),
      cut = `${s.get('background-clip')} ${s.get('-webkit-background-clip')}`.includes('text')
    /** The colour of a shadow or a line around the letters, when they have one. */
    const edge = (name: string) => {
      const said = [...s].flatMap(([k, v]) => (k.startsWith(name) ? [v] : [])).join(' ')
      return /[1-9]/.test(said.replace(/#\w+|\w+\([^)]*\)/g, '')) ? (colorIn(said) ?? 'some') : undefined
    }
    const groundOf = () => {
      if (cut) return up.ground
      if (painted) return
      if (behind && behind[3] >= 0.1) return behind[3] > 0.9 ? behind : undefined
      if (!behind && !/^(none|inherit|initial|unset|)$/.test(back)) return
      if (outside && (e.at.class !== undefined || e.at.id !== undefined)) return
      return layered && /absolute|fixed|relative|sticky/.test(s.get('position') ?? '') ? undefined : up.ground
    }
    /** Something else can be seen behind the letters, unless it has the same colour. */
    const other = (c: Color | 'some' | undefined, than?: Color) =>
      c === 'some' || (!!c && c[3] >= 0.1 && !same(c, than))
    const inkOf = () => {
      if (cut && (painted || outside)) return // the letters show what is behind them
      if (cut && behind) return behind
      if (ink !== undefined && !/^(inherit|currentcolor|unset)/.test(ink)) return colorIn(ink)
      return e.tag === 'a' && e.at.href && !ink ? undefined : up.ink // links have a colour of their own
    }
    let ground = groundOf()
    const fill = inkOf(),
      layer = s.get('layer')
    if ((layer !== undefined && other(colorIn(layer) ?? 'some', ground)) || other(edge('text-shadow'), ground))
      ground = undefined
    const lined = blank({ ink: fill, ground, size: 16 }) && other(edge('-webkit-text-stroke'), ground)
    const kept = size !== undefined && /^(inherit|smaller|larger|unset)/.test(size)
    return {
      size: size === undefined || kept ? up.size : (pixels(size, up.size) ?? 16),
      ink: lined ? undefined : fill,
      ground,
    }
  }
  return {
    styleOf,
    lookOf,
    /** The page itself is white, unless its text is: then something dark lies behind it that is not known. */
    start(root: El): Look {
      const s = styleOf(root, []),
        look = lookOf(root, s, { size: 16, ground: outside ? undefined : [255, 255, 255, 1] }, false)
      return blank(look) && !s.has('background') ? { size: 16 } : look
    },
    /** Whether something can lie behind the text beside it. */
    layer: (e: El, s: Style) =>
      PICTURE.test(e.tag) ||
      e.kids.some(k => typeof k !== 'string' && PICTURE.test(k.tag)) ||
      (/absolute|fixed/.test(s.get('position') ?? '') && (s.has('background') || s.has('background-image'))),
  }
}
