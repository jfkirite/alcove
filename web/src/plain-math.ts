// Shows simple formulas from a model as readable text.
const SIGNS: Record<string, string> = {
  times: '×',
  cdot: '·',
  div: '÷',
  pm: '±',
  approx: '≈',
  neq: '≠',
  ne: '≠',
  leq: '≤',
  le: '≤',
  geq: '≥',
  ge: '≥',
  rightarrow: '→',
  to: '→',
  implies: '⇒',
  infty: '∞',
  pi: 'π',
  theta: 'θ',
  alpha: 'α',
  beta: 'β',
  lambda: 'λ',
  Delta: 'Δ',
  sum: '∑',
  sqrt: '√',
  degree: '°',
  circ: '°',
  ldots: '…',
  dots: '…',
  quad: ' ',
  qquad: '  ',
  left: '',
  right: '',
  propto: '∝',
}
const UP: Record<string, string> = {
  0: '⁰',
  1: '¹',
  2: '²',
  3: '³',
  4: '⁴',
  5: '⁵',
  6: '⁶',
  7: '⁷',
  8: '⁸',
  9: '⁹',
  n: 'ⁿ',
  '-': '⁻',
  '+': '⁺',
}
const readable = (m: string) =>
  m
    .replace(/\\(?:text|mathrm|mathbf|boxed)\{([^{}]*)\}/g, '$1')
    .replace(/\\frac\{([^{}]*)\}\{([^{}]*)\}/g, (_a, x: string, y: string) =>
      [x, y].map(v => (/^[\w.]+$/.test(v) ? v : `(${v})`)).join('/'),
    )
    .replace(/\\([A-Za-z]+)/g, (all, k: string) => SIGNS[k] ?? all)
    .replace(/\\([%$#&_,;! ])/g, (_a, c: string) => (/[,;! ]/.test(c) ? ' ' : c))
    .replace(/\^\{?([-+]?[\dn]+)\}?/g, (_a, p: string) => [...p].map(c => UP[c] ?? c).join(''))
    .replace(/[{}]/g, '')
    .replace(/([*_])/g, '\\$1')
    .trim()

/** Small models write maths in LaTeX. Everyday formulas read fine as plain text, so show them that way. Code is left alone. */
export const plainMath = (text: string) =>
  text
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/)
    .map((part, i) =>
      i % 2
        ? part
        : part
            .replace(
              /\\\[([\s\S]+?)\\\]|\$\$([\s\S]+?)\$\$/g,
              (_a, x?: string, y?: string) => `\n\n${readable(x ?? y ?? '')}\n\n`,
            )
            .replace(/\\\(([\s\S]+?)\\\)/g, (_a, x: string) => readable(x))
            .replace(/(?<![\\\w$])\$(?=\S)([^$\n]{1,200}?)(?<=\S)\$(?![\w$])/g, (all, x: string) =>
              /[\\^=+*/<>]|^[A-Za-z]$|^\d+(\.\d+)?$/.test(x) ? readable(x) : all,
            ),
    )
    .join('')
