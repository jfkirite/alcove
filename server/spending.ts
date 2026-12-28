// Counts what models of other services use, and holds the limits the user set. Only what a service reports is counted.
// Prices are never guessed: money is known when the service says it, or when the user entered the prices.
import fs from 'node:fs'
import path from 'node:path'
import { DATA, writePrivate } from './config.ts'
import { db } from './db.ts'
import { cloudModels, serviceOf, type Where } from './providers.ts'

export type Limit = { amount: number; unit: 'money' | 'tokens' }
/** Dollars for a million tokens. */
export type Price = { input: number; output: number }
/** What a service said an answer used. `cost` in dollars, when it said that too. */
export type Usage = { input: number; output: number; cost?: number }
type Stored = {
  month?: Limit
  reply?: Limit
  prices: Record<string, Price>
  /** Up to where the user allowed to go on this month. */
  more?: { month: string; upTo: number; unit: Limit['unit'] }
  /** Models that may be used this month although nobody can tell what they use or cost. */
  unknown?: { month: string; models: string[] }
}

db.exec(`CREATE TABLE IF NOT EXISTS spent(seq INTEGER PRIMARY KEY, at INTEGER, month TEXT, model TEXT, name TEXT,
  provider TEXT, reply TEXT, input INTEGER, output INTEGER, cost REAL, cut INTEGER);
CREATE INDEX IF NOT EXISTS sp_month ON spent(month);
CREATE INDEX IF NOT EXISTS sp_reply ON spent(reply);`)

const FILE = path.join(DATA, 'spending.json')
let stored: Stored = { prices: {} }
try {
  stored = { ...stored, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }
} catch {
  /* nothing set yet */
}
function store(change: Partial<Stored>) {
  const next = { ...stored, ...change }
  writePrivate(FILE, JSON.stringify(next, null, 2))
  stored = next // only once it is safely stored
}

const monthOf = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
export const costAt = (p: Price, u: Pick<Usage, 'input' | 'output'>) => (u.input * p.input + u.output * p.output) / 1e6
/** A model on this computer or at home costs nothing, unless the user or its own service says so. */
const counts = (s: { where: Where; source: string }) =>
  s.where === 'cloud' ||
  !!stored.prices[s.source] ||
  !!db.prepare('SELECT 1 FROM spent WHERE model=? AND cost>0 LIMIT 1').get(s.source)

type Service = { name: string; title: string; where: Where; source: string }
/** Counts one answer. Without `usage` the service did not say it, and with `cut` there was no time to. */
export function note(s: Service, reply: string, { usage: u, cut = false }: { usage?: Usage; cut?: boolean }) {
  if (!u?.cost && !counts(s)) return
  const price = stored.prices[s.source]
  const cost = u?.cost ?? (u && price ? costAt(price, u) : null)
  db.prepare(
    'INSERT INTO spent(at, month, model, name, provider, reply, input, output, cost, cut) VALUES(?,?,?,?,?,?,?,?,?,?)',
  ).run(...[Date.now(), monthOf(), s.source, s.title, s.name, reply], u?.input ?? null, u?.output ?? null, cost, +cut)
}
/** What was used in a month or by a reply. Money only where it is known. */
function used(by: 'month' | 'reply', value: string) {
  const r = db
    .prepare(`SELECT TOTAL(cost) money, TOTAL(input) + TOTAL(output) tokens FROM spent WHERE ${by}=?`)
    .get(value) as { money: number; tokens: number }
  return r
}

export const money = (n: number) => (n > 0 && n < 0.01 ? 'less than $0.01' : `$${n.toFixed(2)}`)
const amount = (n: number, unit: Limit['unit']) =>
  unit === 'money' ? money(n) : `${Math.round(n).toLocaleString('en')} tokens`
const monthName = (m = monthOf()) =>
  new Date(`${m}-15T12:00`).toLocaleDateString('en', { month: 'long', year: 'numeric' })

/** What the question about a limit is called in a chat. */
export const LIMIT = 'Spending limit'
/** The user did not want to go over a limit. */
export class OverLimit extends Error {
  constructor(more = '') {
    super(`Stopped, because this would go over your spending limit. You can change it on the Models page.${more}`)
  }
}
export type Question = { label: string; value: string }[]
/** How far each reply may go, once the user allowed more than its limit. */
const allowed = new Map<string, number>()
/**
 * Called before anything is sent to a service. `letters` is the length of what will be sent. When a limit would be
 * passed the user is asked, and nothing is sent without a yes.
 */
export async function hold(s: Service, reply: string, letters: number, ask?: (q: Question) => Promise<boolean>) {
  if (!counts(s) || !(stored.month || stored.reply)) return
  const refuse = async (q: Question) => {
    if (!ask) throw new OverLimit()
    if (!(await ask(q))) throw new OverLimit()
  }
  // What earlier answers of this model were like says best what the next one will be.
  const before = db
    .prepare(
      `SELECT AVG(output) output, SUM(cost) / SUM(CASE WHEN cost IS NULL THEN 0 ELSE input + output END) perToken
       FROM (SELECT * FROM spent WHERE model=? ORDER BY seq DESC LIMIT 20)`,
    )
    .get(s.source) as { output: number | null; perToken: number | null }
  const last = db
    .prepare('SELECT input, cost FROM spent WHERE model=? AND cut=0 ORDER BY seq DESC LIMIT 1')
    .get(s.source)
  const next = { input: letters / 4, output: before.output ?? 500 },
    price = stored.prices[s.source]
  const nextIn = {
    tokens: next.input + next.output,
    money: price ? costAt(price, next) : (next.input + next.output) * (before.perToken ?? 0),
  }
  const month = monthOf()
  const fine = stored.unknown?.month === month ? stored.unknown.models : []
  const inMoney = [stored.reply, stored.month].some(l => l?.unit === 'money')
  const silent = !!last && last.input === null && last.cost === null
  if ((silent || (inMoney && !price && last && last.cost === null)) && !fine.includes(s.source)) {
    await refuse([
      {
        label: 'Not known',
        value: `${silent ? `How much ${s.title} uses` : `What ${s.title} costs`}. ${s.name} does not say it, so your spending limit can't stop it`,
      },
      ...(silent
        ? []
        : [{ label: 'Better', value: 'Decline, then enter its prices under "Spending" on the Models page' }]),
      {
        label: 'If you allow',
        value: `It goes on for the rest of this month${silent ? '' : ', and only its tokens are counted'}`,
      },
    ])
    store({ unknown: { month, models: [...fine, s.source] } })
  }
  for (const by of ['reply', 'month'] as const) {
    const limit = stored[by]
    if (!limit || (by === 'reply' && !reply)) continue
    const { unit } = limit,
      now = used(by, by === 'month' ? month : reply)[unit],
      then = now + nextIn[unit]
    const more = stored.more?.month === month && stored.more.unit === unit ? stored.more.upTo : 0,
      top = Math.max(limit.amount, by === 'month' ? more : (allowed.get(reply) ?? 0))
    if (then <= top) continue
    const again = by === 'month' ? limit.amount / 10 : limit.amount,
      upTo = Math.max(top, then) + again
    await refuse([
      { label: 'Used', value: `${amount(now, unit)} ${by === 'month' ? `in ${monthName()}` : 'by this reply'}` },
      { label: 'Your limit', value: `${amount(limit.amount, unit)} for each ${by}` },
      { label: 'Next step', value: `About ${amount(nextIn[unit], unit)} more, at ${s.name}` },
      { label: 'If you allow', value: `It goes on. Alcove asks again at about ${amount(upTo, unit)}` },
    ])
    if (by === 'month') store({ more: { month, upTo, unit } })
    else {
      if (allowed.size > 100) allowed.clear()
      allowed.set(reply, upTo)
    }
  }
}

// For the Models page --------------------------------------------------------
export type Spent = {
  model: string
  name: string
  provider: string
  input: number
  output: number
  /** Dollars, as far as they are known, and the tokens that are not in them. */
  money: number
  unpriced: number
  /** Answers without numbers, such as those that were stopped. */
  silent: number
  price?: Price
}
export function spending() {
  const month = monthOf()
  const rows = db
    .prepare(
      `SELECT model, MAX(seq) last, name, provider, TOTAL(input) input, TOTAL(output) output, TOTAL(cost) money,
       TOTAL(CASE WHEN cost IS NULL THEN input + output END) unpriced, COUNT(*) - COUNT(input) silent
       FROM spent WHERE month=? GROUP BY model ORDER BY money DESC, input DESC`,
    )
    .all(month) as unknown as (Spent & { last?: number })[]
  // Models that were not used yet are listed too, so their prices can be entered before.
  for (const m of cloudModels()) {
    const s = serviceOf(m.id)!
    if (m.where === 'cloud' && !rows.some(r => r.model === s.source))
      rows.push({
        ...{ model: s.source, name: m.name, provider: m.provider },
        ...{ input: 0, output: 0, money: 0, unpriced: 0, silent: 0 },
      })
  }
  const total = (k: 'input' | 'output' | 'money' | 'unpriced' | 'silent') => rows.reduce((n, r) => n + r[k], 0)
  return {
    month: monthName(),
    limits: { month: stored.month ?? null, reply: stored.reply ?? null },
    used: {
      tokens: total('input') + total('output'),
      money: total('money'),
      unpriced: total('unpriced'),
      silent: total('silent'),
    },
    models: rows.map(({ last: _l, ...r }): Spent => ({ ...r, price: stored.prices[r.model] })),
  }
}
function limitFrom(v: unknown): Limit | undefined {
  if (v === null || v === undefined) return
  const { amount, unit } = v as Limit
  if (!['money', 'tokens'].includes(unit)) throw new Error('Unknown kind of limit.')
  if (!(Number.isFinite(amount) && amount > 0 && amount <= 1e12)) throw new Error('A limit has to be more than 0.')
  return { amount, unit }
}
export function setLimits(b: Record<string, unknown>) {
  const change: Partial<Stored> = {}
  for (const by of ['month', 'reply'] as const) if (by in b) change[by] = limitFrom(b[by])
  // A yes was for the limit of that time.
  store({ ...change, more: undefined, unknown: undefined })
  allowed.clear()
}
/** Sets what a model costs, or forgets it. Answers of this month without a price get this one, and no others change. */
export function setPrice(b: Record<string, unknown>) {
  const model = String(b.model ?? ''),
    { [model]: _old, ...prices } = stored.prices
  if (!model) throw new Error('Unexpected request.')
  if (b.price === null) return store({ prices })
  const { input, output } = (b.price ?? {}) as Price
  if (![input, output].every(n => Number.isFinite(n) && n >= 0 && n <= 1e6))
    throw new Error('Enter both prices as numbers.')
  store({ prices: { ...prices, [model]: { input, output } } })
  db.prepare(
    'UPDATE spent SET cost=(input * ? + output * ?) / 1e6 WHERE model=? AND month=? AND cost IS NULL AND input IS NOT NULL',
  ).run(input, output, model, monthOf())
}
/** Older numbers are not shown anywhere. */
export const tidySpending = () => void db.prepare('DELETE FROM spent WHERE at<?').run(Date.now() - 400 * 86_400_000)
