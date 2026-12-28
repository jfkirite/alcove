// What the agent's browser runs inside a web page. The Browser panel of the app window and the separate Chrome window
// both use it, so the numbers, the checks and what a question shows are the same in both.

/** What the agent gets to know about a page. */
export type Reading = { title: string; text: string; items: string[]; password: boolean }
/** What a control is, in the words that are shown to the user. */
export type About = { label: string; link: string; secret: boolean }
export const CHANGED =
  'The page changed since this step was shown, so nothing was done. Call browser_read and try again.'

export const NO_ENTER =
  'The text was typed, but then the page changed, so Enter was not pressed. Call browser_read and try again.'
export const UNCHECKED =
  'A part of the page could not be checked for passwords, so no picture was taken. Use browser_read instead.'

/** Sent to the page as text, so it can only use what is inside it. */
export function pageTools() {
  type Field = HTMLInputElement & Pick<HTMLSelectElement, 'options' | 'selectedOptions'>
  let list: HTMLElement[] = []
  const tidy = (s: string | null | undefined, max: number) =>
    (s ?? '').slice(0, 5000).replace(/\s+/g, ' ').trim().slice(0, max)
  const named = (e: HTMLElement) => tidy([...((e as Field).labels ?? [])].map(l => l.innerText).join(' '), 120)
  /** A button that shows a password turns the field into an ordinary one, so its name counts too. */
  const hidden = (e: HTMLElement) => {
    const i = e as Field
    return (
      i.type === 'password' ||
      /password|one-time-code|cc-/.test(i.autocomplete || '') ||
      (/^(INPUT|TEXTAREA)$/.test(i.tagName) &&
        !/^(button|submit|checkbox|radio)$/.test(i.type) &&
        /passw|passcode|pwd/i.test(`${i.name} ${i.id}`))
    )
  }
  const secret = (e: HTMLElement) => hidden(e) || !!(e as Field).form?.querySelector('input[type=password]')
  const seen = (e: Element) => {
    const b = e.getBoundingClientRect(),
      s = getComputedStyle(e)
    return b.width > 0 && b.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'
  }
  const chosen = (e: HTMLElement) => tidy((e as Field).selectedOptions?.[0]?.label, 60)
  /** An address without a name before the host, which can look like another site: https://bank.example@evil.example */
  const plain = (address: string) => {
    const url = URL.parse(address)
    if (!url || !(url.username || url.password)) return address
    url.username = url.password = ''
    return url.href
  }
  const describe = (e: HTMLElement): About => {
    const i = e as Field,
      said = tidy(i.getAttribute('aria-label'), 120),
      select = i.tagName === 'SELECT',
      shown = tidy(
        (!select && i.innerText) ||
          (i.type !== 'password' && /button|submit/.test(i.type) && i.value) ||
          named(i) ||
          i.placeholder ||
          i.name ||
          i.title,
        120,
      )
    return {
      label:
        `${i.getAttribute('role') || i.tagName.toLowerCase()} "${shown || said || 'no visible text'}"` +
        (said && shown && said !== shown ? `, described as "${said}"` : ''),
      link: plain(String((e as unknown as HTMLAnchorElement).href || '')).slice(0, 300),
      secret: secret(e),
    }
  }
  /** Whether a press there presses this control: on itself, on something in it, or on the words that belong to it. */
  const reaches = (e: HTMLElement, path: EventTarget[]) => {
    if (path.includes(e)) return true
    for (const n of path) {
      if (n instanceof HTMLLabelElement) return n.control === e
      if (n instanceof Element && n.matches('a[href],button,input,select,textarea,summary,[role]')) return false
    }
    return false
  }
  const pathAt = (x: number, y: number) => {
    const path: Node[] = []
    for (let n: Node | null = document.elementFromPoint(x, y); n; n = n.parentNode) path.push(n)
    return path
  }
  const pause = (ms: number) => new Promise(ok => setTimeout(ok, ms))
  let landed: boolean | null = null, // null: nothing was guarded in this document, or nothing came
    unguard = () => {}
  /** Stops what is pressed or typed, unless `right` says that it is where it belongs. */
  const watch = (types: string[], right: (ev: Event) => boolean) => {
    unguard()
    const check = (ev: Event) => {
      if (!ev.isTrusted || right(ev)) return
      ev.preventDefault()
      ev.stopImmediatePropagation()
    }
    for (const t of types) addEventListener(t, check, true)
    unguard = () => {
      for (const t of types) removeEventListener(t, check, true)
    }
  }
  /** Fields that lie in a part of the page with a tree of its own are found too, as far as scripts can see it. */
  const fields = (root: Document | ShadowRoot): HTMLInputElement[] =>
    [...root.querySelectorAll('*')].flatMap(e => [
      ...(e.matches('input,textarea') ? [e as HTMLInputElement] : []),
      ...(e.shadowRoot ? fields(e.shadowRoot) : []),
    ])

  return {
    describe,
    plain,
    get: (n: number) => (list[n - 1]?.isConnected ? list[n - 1] : null),
    /** Numbers every control on the page so the model can point at one. */
    number(): Reading {
      const items: string[] = []
      list = []
      const all = document.querySelectorAll<HTMLElement>(
        'a[href],button,input,select,textarea,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[contenteditable=true]',
      )
      for (const e of all) {
        const i = e as Field,
          select = i.tagName === 'SELECT'
        if (list.length >= 90) break
        if (i.type === 'hidden' || !seen(e)) continue
        const label = tidy(
          e.getAttribute('aria-label') || i.placeholder || named(e) || (!select && e.innerText) || i.name || e.title,
          70,
        )
        if (!label && e.tagName === 'A') continue
        const value = select
          ? chosen(e)
          : /^(checkbox|radio)$/.test(i.type)
            ? i.checked
              ? 'on'
              : 'off'
            : e.tagName === 'INPUT'
              ? tidy(i.value, 50)
              : ''
        list.push(e)
        items.push(
          `[${list.length}] ${e.tagName === 'INPUT' ? `input:${i.type}` : e.getAttribute('role') || e.tagName.toLowerCase()} "${label}"` +
            (value ? ` = ${secret(e) ? '(filled in, not shown)' : `"${value}"`}` : '') +
            (select ? `, choices: ${tidy([...i.options].map(o => o.label).join(' | '), 200)}` : ''),
        )
      }
      const main = document.querySelector<HTMLElement>('main,article') ?? document.body
      return {
        title: document.title.slice(0, 300),
        text: (main?.innerText ?? '').replace(/\n{3,}/g, '\n\n').slice(0, 5000),
        items,
        password: !!document.querySelector('input[type=password]'),
      }
    },
    /** A password or card number that can be read on the page right now. A picture of the page would show it. */
    exposed: () =>
      fields(document).some(e => e.type !== 'password' && e.type !== 'hidden' && !!e.value && hidden(e) && seen(e)),
    /** Waits until the page has stopped changing for a moment, but never long. */
    quiet: (most: number) =>
      new Promise<void>(ok => {
        const done = () => {
          watch.disconnect()
          clearTimeout(still)
          clearTimeout(end)
          ok()
        }
        const watch = new MutationObserver(() => {
          clearTimeout(still)
          still = setTimeout(done, 400)
        })
        let still = setTimeout(done, 400)
        const end = setTimeout(done, most)
        watch.observe(document, { subtree: true, childList: true, characterData: true, attributes: true })
      }),
    /** Brings a control into view and finds a spot where a press reaches it. Empty when something lies over it. */
    async aim(e: HTMLElement): Promise<{ x: number; y: number } | null> {
      e.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' })
      let last = ''
      for (let i = 0; i < 20; i++) {
        const { x, y, width, height } = e.getBoundingClientRect(),
          now = [x, y, width, height].join()
        if (now === last) break
        last = now
        await pause(60)
      }
      for (const r of e.getClientRects())
        for (const [across, down] of [
          [0.5, 0.5],
          [0.25, 0.5],
          [0.75, 0.5],
          [0.1, 0.2],
          [0.9, 0.8],
        ]) {
          const x = r.left + r.width * across,
            y = r.top + r.height * down
          if (reaches(e, pathAt(x, y))) return { x, y }
        }
      return null
    },
    /** Whether a press at this point still reaches the control. */
    under: (e: HTMLElement, x: number, y: number) => reaches(e, pathAt(x, y)),
    /** Lets the next press through only if it lands on this control, and it still is what the user was shown. */
    guard(e: HTMLElement, label: string, link: string) {
      landed = false
      watch(['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'], ev => {
        if (ev.type === 'pointerdown' || ev.type === 'mousedown') {
          const now = describe(e)
          landed = reaches(e, ev.composedPath()) && now.label === label && now.link === link
        }
        return !!landed
      })
    },
    /** Lets what is typed through only if it lands in this control. */
    hold(e: HTMLElement) {
      landed = false
      watch(['keydown', 'beforeinput', 'textInput'], ev => {
        const at = ev.composedPath()[0] as HTMLElement
        // The part of a text editor that was picked can lie inside the one that has the keyboard.
        return (landed ||= at === e || (!!at.isContentEditable && at.contains(e)))
      })
    },
    /**
     * Lets nothing of it into another page or frame. There, `beforeinput` does not always come before the text. It ends
     * by itself if nobody ends it.
     */
    shut() {
      landed = null
      watch(['keydown', 'keypress', 'keyup', 'beforeinput', 'textInput'], () => (landed = false))
      setTimeout(unguard, 30_000)
    },
    landed: () => landed,
    unguard: () => unguard(),
    /** Gets a field ready: answers 'type' when text can follow, 'set' for lists and dates, which are done at once, or why not. */
    prepare(e: HTMLElement, text: string): string {
      const i = e as Field
      if (i.matches(':disabled') || i.readOnly) return 'This control can not be changed right now.'
      e.scrollIntoView({ block: 'center', behavior: 'instant' })
      const tell = () => {
        e.dispatchEvent(new Event('input', { bubbles: true }))
        e.dispatchEvent(new Event('change', { bubbles: true }))
      }
      if (i.tagName === 'SELECT') {
        const same = (s: string) => s.trim().toLowerCase() === text.trim().toLowerCase(),
          option = [...i.options].find(o => same(o.label) || same(o.value))
        if (!option || option.disabled) return `"${tidy(text, 60)}" is not one of the choices.`
        e.focus()
        i.value = option.value
        tell()
        return 'set'
      }
      if (/^(date|time|datetime-local|month|week|color|range)$/.test(i.type)) {
        e.focus()
        i.value = text
        if (i.value !== text) return 'That is not a value this control can have.'
        tell()
        return 'set'
      }
      const words =
        /^(INPUT|TEXTAREA)$/.test(i.tagName) && !/^(file|button|submit|reset|image|checkbox|radio)$/.test(i.type)
      if (!i.isContentEditable && !words) return 'This control can not be typed into.'
      e.focus()
      if (i.isContentEditable) getSelection()?.selectAllChildren(e)
      else i.select()
      return 'type'
    },
  }
}
export type PageTools = ReturnType<typeof pageTools>
/** For the address of the page itself, which is shown and compared too. */
export const { plain } = pageTools()

/** What someone typed in the address field: an address, or words to search for. */
export function addressFor(typed: string): string {
  const text = typed.trim()
  if (/^https?:\/\//i.test(text)) {
    const url = URL.parse(text)
    if (!url) throw new Error('This is not a web address.')
    return url.href
  }
  // "example.com:8080" looks like a scheme too, but a number follows.
  if (/^[a-z][a-z\d+.-]*:(?!\d+(\/|$))/i.test(text) && !/\s/.test(text))
    throw new Error('Only web pages can be opened here. Their addresses start with https://')
  const url = /\s/.test(text) || !/[.:]/.test(text) ? null : URL.parse(`https://${text}`)
  return url?.hostname ? url.href : `https://duckduckgo.com/?q=${encodeURIComponent(text)}`
}
