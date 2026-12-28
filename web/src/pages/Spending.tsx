// What models of other services used this month, and the limits for it.
import { useCallback, useEffect, useState } from 'react'
import type { Limit, Spent, spending } from '../../../server/spending.ts'
import { api } from '../api.ts'
import { Button, Field, Input } from '../components/controls.tsx'
import { Select } from '../components/Select.tsx'
import { usePolling } from '../hooks.ts'
import { ErrorText, Item, Section, useAction } from './page.tsx'

type Data = ReturnType<typeof spending>
const UNITS = [
  { value: 'money' as const, label: 'US dollars' },
  { value: 'tokens' as const, label: 'Tokens' },
]
const money = (n: number) => (n > 0 && n < 0.01 ? 'Less than $0.01' : `$${n.toFixed(2)}`)
const count = (n: number) => Math.round(n).toLocaleString('en')
/** Reads a number as people write it: "2.50", "2,50", "0,075" or "1,000,000". */
const numberIn = (text: string) => {
  const t = text.trim()
  return Number((/^0*,/.test(t) ? t : t.replace(/,(?=\d{3}(\D|$))/g, '')).replace(',', '.'))
}

/** `tick` changes when services were added or removed. */
export function Spending({ tick }: { tick: unknown }) {
  const { error, run } = useAction()
  const [data, setData] = useState<Data | null>(null)
  const load = useCallback(() => api<Data>('spending').then(setData), [])
  useEffect(() => void run(load()), [load, run, tick])
  usePolling(load, 10_000)

  if (!data) return <ErrorText text={error} />
  const { used, limits, models } = data
  if (!models.length && !limits.month && !limits.reply) return null
  const share = limits.month && used[limits.month.unit] / limits.month.amount
  return (
    <Section title="Spending">
      <p className="note">
        What the models of other services used this month, as these services report it. Models on this computer cost
        nothing. Agents such as Codex and Claude Code use accounts of their own, so Alcove can't count or stop those.
      </p>
      <ErrorText text={error} />
      <div className="spent">
        <h3>{data.month}</h3>
        <p className="spent-sum">
          {used.money || !used.tokens ? money(used.money) : 'Money not known'}
          <span className="note">{count(used.tokens)} tokens</span>
        </p>
        {share !== null && <progress max={1} value={Math.min(1, share)} aria-label="How much of the limit is used" />}
        {used.unpriced > 0 && (
          <p className="note">
            {used.money
              ? `${count(used.unpriced)} of these tokens are not in the sum, because`
              : 'Only tokens are counted, because'}{' '}
            nobody told Alcove their price. Enter it below.
          </p>
        )}
        {used.silent > 0 && (
          <p className="note">
            {used.silent === 1 ? '1 answer is' : `${used.silent} answers are`} missing here, because the service gave no
            numbers for {used.silent === 1 ? 'it' : 'them'}. This happens when you stop an answer.
          </p>
        )}
      </div>
      <div className="form">
        <LimitField
          key={`month ${JSON.stringify(limits.month)}`}
          label="Limit for each month"
          limit={limits.month}
          onSave={month => api('spending', { month }).then(load)}
        />
        <LimitField
          key={`reply ${JSON.stringify(limits.reply)}`}
          label="Limit for each reply"
          limit={limits.reply}
          onSave={reply => api('spending', { reply }).then(load)}
        />
        <p className="note">
          Alcove stops and asks you before the next step would go over a limit. An answer that is already being written
          can still go a little over it, because the service only says afterwards what it used.
        </p>
      </div>
      {models.length > 0 && (
        <ul className="list" aria-label="Models and their prices">
          {models.map(m => (
            <ModelCost
              key={m.model}
              model={m}
              onSave={price => api('spending/price', { model: m.model, price }).then(load)}
            />
          ))}
        </ul>
      )}
    </Section>
  )
}

type LimitProps = { label: string; limit: Limit | null; onSave: (l: Limit | null) => Promise<unknown> }
/** Saves when you leave it or press Enter. Empty means that there is no limit. */
function LimitField({ label, limit, onSave }: LimitProps) {
  const { error, run } = useAction()
  const [text, setText] = useState(limit ? String(limit.amount) : '')
  const [unit, setUnit] = useState<Limit['unit']>(limit?.unit ?? 'money')
  const save = (to = unit) => {
    if (!text.trim()) return limit && void run(onSave(null))
    const amount = numberIn(text)
    if (amount !== limit?.amount || to !== limit.unit) void run(onSave({ amount, unit: to }))
  }
  return (
    <Field label={label} note={error && <span className="error">{error}</span>}>
      {id => (
        <div className="bar limit">
          <Input
            id={id}
            className="stretch"
            inputMode="decimal"
            placeholder="No limit"
            value={text}
            onChange={setText}
            onBlur={() => save()}
            onKeyDown={e => e.key === 'Enter' && save()}
          />
          <Select
            label={`${label}, in`}
            value={unit}
            options={UNITS}
            onChange={u => {
              setUnit(u)
              save(u)
            }}
          />
        </div>
      )}
    </Field>
  )
}

type CostProps = { model: Spent; onSave: (price: Spent['price'] | null) => Promise<unknown> }
function ModelCost({ model: m, onSave }: CostProps) {
  const { error, run } = useAction()
  const [open, setOpen] = useState(false)
  const [input, setInput] = useState(String(m.price?.input ?? ''))
  const [output, setOutput] = useState(String(m.price?.output ?? ''))
  const tokens = m.input + m.output
  const cost = m.unpriced >= tokens && tokens ? 'Price not known' : `${money(m.money)}${m.unpriced ? ' and more' : ''}`
  const save = async (price: Spent['price'] | null) => {
    if (await run(onSave(price))) setOpen(false)
  }
  // Where the service says it itself, there is nothing to enter.
  const told = !m.price && tokens > 0 && !m.unpriced
  return (
    <Item
      wraps
      name={m.name}
      note={
        <>
          {m.provider}.{' '}
          {tokens ? `Read ${count(m.input)} and wrote ${count(m.output)} tokens. ${cost}.` : 'Not used this month.'}
          {m.price && ` You entered $${m.price.input} for reading and $${m.price.output} for writing a million tokens.`}
        </>
      }
      end={
        !told && (
          <Button aria-expanded={open} onClick={() => setOpen(!open)}>
            {m.price ? 'Change prices' : 'Enter prices'}
          </Button>
        )
      }
      more={
        open && (
          <form
            className="form"
            onSubmit={e => {
              e.preventDefault()
              void save({ input: input.trim() ? numberIn(input) : NaN, output: output.trim() ? numberIn(output) : NaN })
            }}
          >
            <div className="pair">
              <Field label="Reading (input)">
                {id => <Input id={id} inputMode="decimal" placeholder="Such as 3" value={input} onChange={setInput} />}
              </Field>
              <Field label="Writing (output)">
                {id => (
                  <Input id={id} inputMode="decimal" placeholder="Such as 15" value={output} onChange={setOutput} />
                )}
              </Field>
            </div>
            <p className="note">
              In US dollars for a million tokens. You find both on the website of {m.provider}. If it says what an
              answer cost, Alcove uses that instead. Some services charge less for text they read before, so the real
              cost can be lower.
            </p>
            <ErrorText text={error} />
            <div className="bar end">
              {m.price && <Button onClick={() => save(null)}>Forget prices</Button>}
              <Button type="submit" look="solid">
                Save prices
              </Button>
            </div>
          </form>
        )
      }
    />
  )
}
