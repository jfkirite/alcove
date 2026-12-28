// The dropdown used everywhere.
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Icon, type IconName } from './Icon.tsx'

type Option<T extends string> = { value: T; label: string; note?: string; tag?: string; disabled?: boolean }
type Props<T extends string> = {
  label: string
  value: T
  options: Option<T>[]
  onChange: (value: T) => void
  /** field: a full-width form control. pill and plain: compact, for the prompt box. */
  look?: 'field' | 'pill' | 'plain'
  id?: string
  icon?: IconName
  /** Shorter text for the closed control. */
  shown?: string
  /** One extra row at the end that does something other than choosing a value. */
  action?: { label: string; run: () => void }
}

/** Keeps the list inside the window: below the control if it fits, otherwise on the side with more room. */
function place(list: HTMLElement, control: HTMLElement, wide: boolean) {
  const box = control.getBoundingClientRect()
  const gap = 6
  const edge = 8
  list.style.maxHeight = ''
  list.style.width = wide ? `${Math.min(340, innerWidth - edge * 2)}px` : ''
  list.style.minWidth = `${box.width}px`
  const below = innerHeight - box.bottom - gap - edge
  const above = box.top - gap - edge
  const down = list.offsetHeight <= below || below >= above
  list.style.maxHeight = `${Math.min(420, down ? below : above)}px`
  const left = wide && !control.matches('.field') ? box.right - list.offsetWidth : box.left
  list.style.left = `${Math.max(edge, Math.min(left, innerWidth - list.offsetWidth - edge))}px`
  list.style.top = `${down ? box.bottom + gap : box.top - gap - list.offsetHeight}px`
}

/** A dropdown. The keyboard works as in a native one: arrows, Home, End, Enter, Escape, and typing the first letters. */
export function Select<T extends string>(props: Props<T>) {
  const { label, value, options, onChange, look = 'field', id, icon, shown, action } = props
  const listId = useId()
  const control = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const typed = useRef({ text: '', at: 0 })
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const chosen = options.findIndex(o => o.value === value)
  const count = options.length + (action ? 1 : 0)
  const wide = options.some(o => o.note)

  const show = () => {
    setActive(Math.max(0, chosen))
    setOpen(true)
  }
  const pick = (i: number) => {
    if (options[i]?.disabled) return
    setOpen(false)
    control.current?.focus()
    if (i < options.length) onChange(options[i].value)
    else action?.run()
  }

  useLayoutEffect(() => {
    if (!open || !list.current || !control.current) return
    list.current.showPopover()
    place(list.current, control.current, wide)
  }, [open, wide])
  useLayoutEffect(() => {
    if (open) list.current?.children[active]?.scrollIntoView({ block: 'nearest' })
  }, [open, active])
  useEffect(() => {
    if (!open) return
    const close = () => setOpen(false)
    const inside = (t: EventTarget | null) => list.current?.contains(t as Node) || control.current?.contains(t as Node)
    const pointer = (e: PointerEvent) => !inside(e.target) && close()
    // Stays with its control while the page scrolls, and closes once the control is out of sight.
    const scroll = (e: Event) => {
      if (!list.current || !control.current || list.current.contains(e.target as Node)) return
      const { top, bottom } = control.current.getBoundingClientRect()
      if (bottom < 0 || top > innerHeight) close()
      else place(list.current, control.current, wide)
    }
    addEventListener('pointerdown', pointer, true)
    addEventListener('scroll', scroll, true)
    addEventListener('resize', close)
    addEventListener('blur', close)
    return () => {
      removeEventListener('pointerdown', pointer, true)
      removeEventListener('scroll', scroll, true)
      removeEventListener('resize', close)
      removeEventListener('blur', close)
    }
  }, [open, wide])

  const move = (from: number, by: number) => {
    for (let i = from + by; i >= 0 && i < count; i += by) if (!options[i]?.disabled) return setActive(i)
  }
  const keys = (e: KeyboardEvent) => {
    if (e.key === 'Tab') return setOpen(false)
    if (!open) {
      if (!['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) return
      e.preventDefault()
      return show()
    }
    if (e.key === 'Escape') setOpen(false)
    else if (e.key === 'ArrowDown') move(active, 1)
    else if (e.key === 'ArrowUp') move(active, -1)
    else if (e.key === 'Home') move(-1, 1)
    else if (e.key === 'End') move(count, -1)
    else if (e.key === 'Enter' || e.key === ' ') pick(active)
    else if (e.key.length === 1) {
      const now = Date.now()
      typed.current = { text: (now - typed.current.at < 700 ? typed.current.text : '') + e.key.toLowerCase(), at: now }
      const hit = options.findIndex(o => !o.disabled && o.label.toLowerCase().startsWith(typed.current.text))
      if (hit >= 0) setActive(hit)
    } else return
    e.preventDefault()
    e.stopPropagation()
  }

  return (
    <>
      <button
        type="button"
        ref={control}
        id={id}
        className={`select ${look}`}
        role="combobox"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        title={look === 'field' ? undefined : label}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={keys}
      >
        {icon && <Icon name={icon} size={16} />}
        <span className="truncate">{shown ?? options[chosen]?.label ?? 'Choose'}</span>
        <Icon name="down" size={14} />
      </button>
      {open && (
        <div
          ref={list}
          id={listId}
          className="popup"
          popover="manual"
          role="listbox"
          aria-label={label}
          onMouseDown={e => e.preventDefault()}
        >
          {options.map((o, i) => (
            <div
              key={o.value}
              id={`${listId}-${i}`}
              className={`option ${i === active ? 'active' : ''}`}
              role="option"
              aria-selected={i === chosen}
              aria-disabled={o.disabled || undefined}
              onPointerMove={() => !o.disabled && setActive(i)}
              onClick={() => pick(i)}
            >
              <span>
                <b>{o.label}</b>
                {o.tag && <span className="tag cloud">{o.tag}</span>}
              </span>
              {i === chosen && <Icon name="check" size={16} />}
              {o.note && <span className="note">{o.note}</span>}
            </div>
          ))}
          {action && (
            <div
              id={`${listId}-${options.length}`}
              className={`option action ${active === options.length ? 'active' : ''}`}
              role="option"
              aria-selected={false}
              onPointerMove={() => setActive(options.length)}
              onClick={() => pick(options.length)}
            >
              <b>{action.label}</b>
            </div>
          )}
        </div>
      )}
    </>
  )
}
