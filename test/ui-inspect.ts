// Finds visual mistakes by measuring what is on screen.
// Each problem reads: kind|element|its text|details
/** Runs in the page: measures what is on screen and reports what is wrong. */
export function inspect(): string[] {
  const out: string[] = [],
    seen = new Set<string>(),
    say = (kind: string, el: any, more = '') => {
      const t = (el.innerText || el.getAttribute?.('aria-label') || el.value || '').replace(/\s+/g, ' ').slice(0, 40),
        k = `${kind}|${el.tagName.toLowerCase()}.${String(el.className?.baseVal ?? el.className)
          .trim()
          .replace(/\s+/g, '.')}|${t}|${more}`
      if (!seen.has(k)) {
        seen.add(k)
        out.push(k)
      }
    }
  const top = [...document.querySelectorAll('dialog[open]')].at(-1) ?? document.body,
    shown = (e: any) => {
      if (!e.checkVisibility()) return false
      const r = e.getBoundingClientRect(),
        s = getComputedStyle(e)
      return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && !e.closest('[inert]')
    }
  // How much of an element its scrolling or clipping ancestors leave visible
  const clip = (e: any) => {
    let c = { l: 0, t: 0, r: innerWidth, b: innerHeight }
    for (
      let p = e.matches(':popover-open, dialog') ? null : e.parentElement;
      p && p !== document.documentElement;
      p = p.parentElement
    ) {
      if (p.matches?.(':popover-open, dialog')) {
        const r = p.getBoundingClientRect()
        c = { l: Math.max(c.l, r.left), t: Math.max(c.t, r.top), r: Math.min(c.r, r.right), b: Math.min(c.b, r.bottom) }
        break
      }
      const s = getComputedStyle(p)
      if (/(auto|scroll|hidden|clip)/.test(s.overflowX + s.overflowY)) {
        const r = p.getBoundingClientRect()
        c = {
          l: Math.max(c.l, r.left + p.clientLeft),
          t: Math.max(c.t, r.top + p.clientTop),
          r: Math.min(c.r, r.left + p.clientLeft + p.clientWidth),
          b: Math.min(c.b, r.top + p.clientTop + p.clientHeight),
        }
      }
      if (s.position === 'fixed') break
    }
    return c
  }
  const all: any[] = [...top.querySelectorAll<HTMLElement>('*')].filter(shown)
  for (const e of top.querySelectorAll<HTMLElement>('.prompt button, .item button, .dialog button')) {
    if (!shown(e)) continue
    const r = e.getBoundingClientRect()
    const box = e.closest('.prompt, .item, .dialog')!.getBoundingClientRect()
    if (r.right > box.right + 0.5 || r.left < box.left - 0.5) say('sticks out of its box', e)
  }
  if (document.documentElement.scrollWidth > innerWidth)
    say('page is wider than the window', document.body, String(document.documentElement.scrollWidth - innerWidth))
  const rgba = (c: string) => {
    const m = c.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0, 0]
    if (c.startsWith('color(srgb')) return [m[0] * 255, m[1] * 255, m[2] * 255, m[3] ?? 1]
    return [m[0], m[1], m[2], m[3] ?? 1]
  }
  const lum = (c: number[]) => {
    const f = (v: number) => {
      v /= 255
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
    }
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2])
  }
  const over = (a: number[], b: number[]) => [0, 1, 2].map(i => a[i] * a[3] + b[i] * (1 - a[3])).concat(1)
  const ground = (e: any) => {
    const layers: number[][] = []
    for (let p = e; p; p = p.parentElement) {
      const c = rgba(getComputedStyle(p).backgroundColor)
      if (c[3] > 0) layers.push(c)
      if (c[3] === 1) break
    }
    return layers.reverse().reduce((b, c) => over(c, b), [255, 255, 255, 1])
  }
  for (const e of all) {
    const s = getComputedStyle(e),
      r = e.getBoundingClientRect(),
      own = [...e.childNodes].some((n: any) => n.nodeType === 3 && n.data.trim()),
      c = clip(e),
      on = r.bottom > c.t && r.top < c.b && r.right > c.l && r.left < c.r
    if (!on || (e.closest('svg') && e.tagName !== 'svg')) continue
    if (r.right > c.r + 1 && !e.closest('pre, .prose table, .files-body'))
      say('cut off on the right', e, `${Math.round(r.right - c.r)}px`)
    if (r.left < c.l - 1 && !e.closest('.only-read')) say('cut off on the left', e, `${Math.round(c.l - r.left)}px`)
    if (
      own &&
      /(hidden|clip)/.test(s.overflowX) &&
      s.textOverflow !== 'ellipsis' &&
      e.scrollWidth > e.clientWidth + 1 &&
      !e.closest('.only-read')
    )
      say('text cut without an ellipsis', e)
    if (own && /(hidden|clip)/.test(s.overflowY) && e.scrollHeight > e.clientHeight + 2 && !e.closest('.only-read'))
      say('text cut at the bottom', e)
    if (
      own &&
      s.whiteSpace === 'nowrap' &&
      s.overflowX === 'visible' &&
      e.scrollWidth > e.clientWidth + 1 &&
      s.display !== 'inline'
    )
      say('text runs out of its box', e, `${e.scrollWidth - e.clientWidth}px`)
    if (own && !e.closest(':disabled, .only-read, [aria-disabled=true]')) {
      const g = ground(e),
        f = over(rgba(s.color), g),
        a = lum(f),
        b = lum(g),
        ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
        big = parseFloat(s.fontSize) >= 24
      if (/^rgb\((0, 0, 238|158, 158, 255)\)$/.test(s.color)) say('default link colour', e)
      if (ratio < (big ? 3 : 4.5)) say('weak contrast', e, ratio.toFixed(2))
    }
    // Neighbours in a row need the same middle and a gap. Bare text counts as a neighbour too.
    if (/flex/.test(s.display) && s.flexDirection === 'row') {
      const kids = [...e.childNodes].flatMap((k: any) => {
        // Pieces of text that touch are one phrase, so only the first piece speaks for all of them.
        if (k.nodeType === 3 && k.previousSibling?.nodeType === 3) return []
        if (k.nodeType === 3 && k.data.trim()) {
          const range = document.createRange()
          range.setStartBefore(k)
          let last = k
          while (last.nextSibling?.nodeType === 3) last = last.nextSibling
          range.setEndAfter(last)
          return [{ el: e, text: k.data.trim(), box: range.getBoundingClientRect() }]
        }
        if (k.nodeType !== 1 || !shown(k) || getComputedStyle(k).position !== 'static') return []
        return [{ el: k, text: k.innerText ?? '', box: k.getBoundingClientRect() }]
      })
      for (let i = 1; i < kids.length; i++) {
        const { box: a, text } = kids[i - 1]
        const { box: b, el } = kids[i]
        if (b.top >= a.bottom || a.top >= b.bottom) continue
        const gap = b.left - a.right
        if (gap < 3 && !e.matches('.app, .main'))
          say('no gap between', el, `${gap.toFixed(1)}px after "${text.slice(0, 20)}"`)
        if (s.alignItems === 'center' && Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2) > 1.01)
          say('not level with its neighbour', el)
      }
    }
  }
  const controls = all.filter(e =>
    e.matches('button, a[href], select, input:not([type=hidden]), textarea, summary, [role=option]'),
  )
  for (const e of controls) {
    const r = e.getBoundingClientRect()
    // A control inside something that looks like the control: its focus ring then goes round only a part of it
    const outer = e.closest('label')
    if (outer && !e.matches('[type=checkbox], [type=radio]') && parseFloat(getComputedStyle(outer).borderTopWidth) > 0)
      say('focus ring goes round only part of the control', e, `inside "${outer.innerText.slice(0, 20)}"`)
    if ((r.width < 24 || r.height < 24) && !e.closest('.prose') && !e.matches('.link, input[type=radio]'))
      say('too small to press', e, `${Math.round(r.width)}x${Math.round(r.height)}`)
    if (!(e.innerText?.trim() || e.getAttribute('aria-label') || e.labels?.length || e.title)) say('no name', e)
  }
  for (let i = 0; i < controls.length; i++)
    for (let j = i + 1; j < controls.length; j++) {
      const a = controls[i],
        b = controls[j]
      if (a.contains(b) || b.contains(a) || a.closest('.backdrop') || b.closest('.backdrop')) continue
      const la = a.closest(':popover-open, .sidebar, .files'),
        lb = b.closest(':popover-open, .sidebar, .files')
      if (la !== lb) continue
      const x = a.getBoundingClientRect(),
        y = b.getBoundingClientRect(),
        ca = clip(a),
        cb = clip(b)
      const w = Math.min(x.right, y.right, ca.r, cb.r) - Math.max(x.left, y.left, ca.l, cb.l),
        h = Math.min(x.bottom, y.bottom, ca.b, cb.b) - Math.max(x.top, y.top, ca.t, cb.t)
      if (w > 1 && h > 1 && !(a.matches('.side-item > button, .search > .input') && b.matches('.icon-button')))
        say('overlaps', b, `"${(a.innerText || a.getAttribute('aria-label') || '').slice(0, 20)}"`)
    }
  // The focus ring must be whole
  const before = document.activeElement as HTMLElement | null
  before?.blur?.()
  // It can be scrolled into view, and nothing nearer than that cuts it off
  const rolls = (e: any, w: number) => {
    const r = e.getBoundingClientRect()
    for (let p = e.parentElement; p; p = p.parentElement) {
      const s = getComputedStyle(p),
        b = p.getBoundingClientRect()
      if (/(auto|scroll)/.test(s.overflowY)) return true
      if (/(hidden|clip)/.test(s.overflowY) && (r.top - w < b.top || r.bottom + w > b.bottom)) return false
    }
    return false
  }
  for (const e of controls) {
    if (e.disabled || e.matches('[role=option], .backdrop')) continue
    e.focus({ preventScroll: true, focusVisible: true })
    if (document.activeElement !== e) continue
    const s = getComputedStyle(e),
      w = s.outlineStyle === 'none' ? 0 : parseFloat(s.outlineWidth) + Math.max(0, parseFloat(s.outlineOffset)),
      r = e.getBoundingClientRect(),
      c = clip(e)
    if (!w && !e.matches(':is(.prompt, .change) textarea')) say('no focus ring', e)
    if (r.top < c.t || r.bottom > c.b) continue
    if (
      w &&
      parseFloat(s.outlineOffset) >= 0 &&
      (r.left - w < c.l - 0.6 ||
        r.right + w > c.r + 0.6 ||
        (!rolls(e, w) && (r.top - w < c.t - 0.6 || r.bottom + w > c.b + 0.6)))
    )
      say('focus ring cut off', e)
  }
  before?.focus?.({ preventScroll: true })
  return out
}
