// Buttons, fields, switches and other basic controls.
import { useId, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react'
import { Icon, type IconName } from './Icon.tsx'

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { look?: 'solid' | 'ghost' | 'danger'; icon?: IconName }
export function Button({ look, icon, className = '', type = 'button', children, ...rest }: ButtonProps) {
  return (
    <button type={type} className={`button ${look ?? ''} ${className}`} {...rest}>
      {icon && <Icon name={icon} size={17} />}
      {children}
    </button>
  )
}

type IconButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { icon: IconName; label: string; small?: boolean }
/** A round button with only an icon. Its label is read out and shown when pointed at. */
export function IconButton({ icon, label, small, ...rest }: IconButtonProps) {
  return (
    <button type="button" className={`icon-button ${small ? 'small' : ''}`} aria-label={label} title={label} {...rest}>
      <Icon name={icon} size={small ? 15 : 18} />
    </button>
  )
}

type PillProps = { on: boolean; onClick: () => void; icon?: IconName; title?: string; children: ReactNode }
export function Pill({ on, onClick, icon, title, children }: PillProps) {
  return (
    <button type="button" className="pill" aria-pressed={on} title={title} onClick={onClick}>
      {icon && <Icon name={icon} size={16} />}
      {children}
    </button>
  )
}

type OneOfProps<T extends string> = {
  label: string
  value: T
  options: readonly (readonly [value: T, name: string])[]
  onChange: (value: T) => void
}
/** Pills where exactly one is chosen. Arrow keys move the choice. */
export function OneOf<T extends string>({ label, value, options, onChange }: OneOfProps<T>) {
  return (
    <div className="pill-group" role="radiogroup" aria-label={label} onKeyDown={arrowKeys}>
      {options.map(([v, name]) => (
        <button
          type="button"
          role="radio"
          className="pill"
          key={v}
          aria-checked={v === value}
          tabIndex={v === value ? 0 : -1}
          onClick={() => onChange(v)}
        >
          {name}
        </button>
      ))}
    </div>
  )
}

/** Moves through a group of radio buttons with the arrow keys, as screen readers and keyboards expect. */
export function arrowKeys(e: React.KeyboardEvent<HTMLElement>) {
  const move = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]
  if (!move) return
  const all = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role=radio]')]
  const next = all[(all.indexOf(e.target as HTMLButtonElement) + move + all.length) % all.length]
  e.preventDefault()
  next?.focus()
  next?.click()
}

type SwitchProps = {
  on: boolean
  onChange: (on: boolean) => void
  label: string
  note?: ReactNode
  disabled?: boolean
  id?: string
}
export function Switch({ on, onChange, label, note, disabled, id }: SwitchProps) {
  return (
    <label className="switch">
      <span className="switch-text">
        <b>{label}</b>
        {note && <span className="note">{note}</span>}
      </span>
      <input
        id={id}
        type="checkbox"
        role="switch"
        checked={on}
        disabled={disabled}
        onChange={e => onChange(e.target.checked)}
      />
    </label>
  )
}

/** A label above a control, with an optional note under it. */
export function Field({
  label,
  note,
  children,
}: {
  label: string
  note?: ReactNode
  children: (id: string) => ReactNode
}) {
  const id = useId()
  return (
    <div className="field-row">
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      {children(id)}
      {note && <p className="note">{note}</p>}
    </div>
  )
}

type InputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange'> & { onChange: (value: string) => void }
export function Input({ onChange, className = '', ...rest }: InputProps) {
  return <input className={`input ${className}`} onChange={e => onChange(e.target.value)} {...rest} />
}

/** A button that copies text and says so for a moment. */
export function CopyButton({ text, children = 'Copy command' }: { text: string; children?: ReactNode }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    await navigator.clipboard.writeText(text)
    setCopied(true)
    setTimeout(() => setCopied(false), 1600)
  }
  return (
    <Button className={copied ? 'copied' : ''} onClick={copy}>
      {copied ? 'Copied' : children}
    </Button>
  )
}
