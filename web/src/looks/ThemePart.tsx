// The part "Theme" of the settings: the look, light or dark, and how much moves.
import type { ReactNode } from 'react'
import type { LookId } from '../../../server/looks.ts'
import type { Settings } from '../api.ts'
import { arrowKeys, Field } from '../components/controls.tsx'
import { Select } from '../components/Select.tsx'
import { Section } from '../pages/page.tsx'
import { LOOKS, useLook } from './index.ts'
import type { Effects } from './look.tsx'

const LIGHT = [
  { value: 'system' as const, label: 'Match the computer' },
  { value: 'light' as const, label: 'Light' },
  { value: 'dark' as const, label: 'Dark' },
]
const EFFECTS: { value: Effects; name: string; note: string }[] = [
  { value: 'full', name: 'Full', note: 'Things move as you use them.' },
  { value: 'calm', name: 'Calm', note: 'Things only appear softly.' },
  { value: 'off', name: 'Off', note: 'Nothing moves.' },
]

type ChoiceProps<T extends string> = {
  label: string
  /** Small pictures stand beside the words, large ones above them. */
  small?: boolean
  value: T
  options: { value: T; name: string; note: string; picture: ReactNode }[]
  onChange: (value: T) => void
}
/** Cards with a picture, where exactly one is chosen. */
function Cards<T extends string>({ label, small, value, options, onChange }: ChoiceProps<T>) {
  return (
    <div className="field-row">
      <span className="field-label">{label}</span>
      <div className={`tastes ${small ? 'small' : ''}`} role="radiogroup" aria-label={label} onKeyDown={arrowKeys}>
        {options.map(o => (
          <button
            type="button"
            role="radio"
            key={o.value}
            className="taste"
            data-taste={o.value}
            data-mode={o.value === value ? 'chat' : 'idle'}
            aria-checked={o.value === value}
            tabIndex={o.value === value ? 0 : -1}
            onClick={() => onChange(o.value)}
          >
            <span className="taste-picture" aria-hidden="true">
              {o.picture}
            </span>
            <b>{o.name}</b>
            <span className="note">{o.note}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

type Props = { settings: Settings; effects: Effects; set: (change: Partial<Settings>) => unknown }
export function ThemePart({ settings: s, effects, set }: Props) {
  const look = useLook()
  const looks = (Object.keys(LOOKS) as LookId[]).map(value => {
    const { name, note, Preview } = LOOKS[value]
    return { value, name, note, picture: <Preview /> }
  })
  return (
    <Section title="Theme">
      <Cards label="Look" value={s.look} options={looks} onChange={look => set({ look })} />
      <Field label="Light or dark">
        {id => (
          <Select id={id} label="Light or dark" value={s.theme} options={LIGHT} onChange={theme => set({ theme })} />
        )}
      </Field>
      <Cards
        small
        label="Effects"
        value={effects}
        options={EFFECTS.map(e => ({ ...e, picture: <look.Taste effects={e.value} /> }))}
        onChange={effects => set({ effects })}
      />
      <p className="note">Effects rest by themselves while a picture or video is being made.</p>
    </Section>
  )
}
