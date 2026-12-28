// Searches, pages and the weather, and that every question gets an answer. The websites and the models are stand-ins.
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
const home = (process.env.ALCOVE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'alcove-web-')))
process.env.ALCOVE_DATA = path.join(home, 'data')
const { saveSettings } = await import('../server/config.ts')
const { createChat, getMessages } = await import('../server/db.ts')
const { send, stuck, system, wanted } = await import('../server/agent.ts')
const { toolsFor } = await import('../server/tools.ts')
const { placeFor } = await import('../server/projects.ts')
const { saveProvider } = await import('../server/providers.ts')
const { keyWords, languageOf, weather, webFetch, webSearch, whenIs } = await import('../server/web.ts')
type Mode = Parameters<typeof send>[2]['mode']

/** What was asked of the web, and what it answers: by the beginning of the address, text, an object or a status. */
const visited: URL[] = []
let web: Record<string, unknown> = {}
const site = http.createServer((q, res) => {
  const url = new URL(q.url!, `https://${q.headers['x-host']}`)
  visited.push(url)
  const key = Object.keys(web)
    .filter(k => (url.host + url.pathname + decodeURIComponent(url.search)).includes(k))
    .sort((a, b) => b.length - a.length)[0]
  const found = key === undefined ? 404 : web[key]
  if (typeof found === 'number') return res.writeHead(found, { 'content-type': 'text/html' }).end('<p>No</p>')
  const json = typeof found === 'object' && !Buffer.isBuffer(found)
  res.setHeader('content-type', json ? 'application/json' : /\.txt$/.test(url.pathname) ? 'text/plain' : 'text/html')
  res.end(json ? JSON.stringify(found) : found)
})
type Sent = { messages: { role: string; content: string }[]; tools?: { function: { name: string } }[] }
const heard: Sent[] = []
let says: (sent: Sent, n: number) => { text?: string; call?: [name: string, args: object] } = () => ({ text: 'fine' })
const model = http.createServer(async (req, res) => {
  let b = ''
  for await (const c of req) b += c
  heard.push(JSON.parse(b))
  const { text, call } = says(heard.at(-1)!, heard.length)
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const send = (delta: object) => res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`)
  for (const piece of text?.match(/[\s\S]{1,3}/g) ?? []) send({ content: piece })
  if (call)
    send({
      tool_calls: [
        { index: 0, id: crypto.randomUUID(), function: { name: call[0], arguments: JSON.stringify(call[1]) } },
      ],
    })
  res.end('data: [DONE]\n\n')
})
const real = https.get
const listen = async (s: http.Server) => {
  await new Promise<void>(ok => s.listen(0, '127.0.0.1', ok))
  return (s.address() as AddressInfo).port
}
let modelAt = ''
before(async () => {
  const port = await listen(site)
  modelAt = `http://127.0.0.1:${await listen(model)}/v1`
  saveSettings({ externalUrl: modelAt })
  https.get = ((url: URL, o: object, cb: (r: http.IncomingMessage) => void) =>
    http.get(
      { host: '127.0.0.1', port, path: url.pathname + url.search, headers: { 'x-host': url.host }, ...pick(o) },
      cb,
    )) as typeof https.get
})
const pick = (o: { signal?: AbortSignal }) => ({ signal: o.signal })
beforeEach(() => {
  visited.length = heard.length = 0
  web = {}
  says = () => ({ text: 'fine' })
})
after(() => {
  https.get = real
  for (const s of [site, model]) {
    s.close()
    s.closeAllConnections()
  }
  fs.rmSync(home, { recursive: true, force: true })
})

const signal = AbortSignal.timeout(60_000)
let n = 0
const article = (title: string, extract: string, more: object = {}) => ({
  title,
  extract,
  index: ++n,
  length: 5000,
  fullurl: `https://en.wikipedia.org/wiki/${title.replaceAll(' ', '_')}`,
  ...more,
})
const found = (...all: object[]) => ({
  query: { pages: Object.fromEntries(all.map((a, i) => [i, { ...a, index: i + 1 }])) },
})
const searched = () => visited.map(u => u.searchParams.get('gsrsearch')).filter(Boolean)
/** Asks the built-in agent something, and gives what it showed and said. */
async function ask(mode: Mode, text: string, more: object = {}) {
  const chat = createChat(mode, 't')
  const run = send(chat as Parameters<typeof send>[0], [{ type: 'text', text }], {
    ...{ mode, model: '', switches: { web: true }, harness: 'alcove' as const },
    ...more,
  })
  run.subs.add(e => {
    if (e.t === 'patch' && 'state' in e.patch && e.patch.state === 'waiting')
      setTimeout(() => run.pending.forEach(decide => decide('no')))
  })
  if (!run.ended) await new Promise<void>(ok => run.subs.add(e => e.t === 'end' && ok()))
  const parts = getMessages(chat.id).at(-1)!.parts
  return {
    parts,
    said: parts.flatMap(p => (p.type === 'text' ? [p.text] : [])).join('\n'),
    steps: parts.flatMap(p => (p.type === 'tool' ? [p] : [])),
  }
}

test('only the words that matter are searched for, in the language of the question', () => {
  assert.deepEqual(keyWords('what is the newest version of Blender right now 2026'), ['Blender'])
  assert.deepEqual(keyWords('who won the 2026 FIFA World Cup?'), ['won', '2026', 'FIFA', 'World', 'Cup'])
  // The year of today is no guess, and years to come are not either. Older ones are.
  const year = new Date().getFullYear()
  assert.deepEqual(keyWords(`last Wimbledon winner ${year}`), ['Wimbledon', 'winner', `${year}`])
  assert.deepEqual(keyWords(`last Wimbledon winner ${year - 2}`), ['Wimbledon', 'winner'])
  assert.deepEqual(keyWords(`next eclipse ${year} ${year + 1} ${year + 2}`), ['eclipse'])
  assert.deepEqual(keyWords("Schindler's list"), ['Schindler', 'list'])
  assert.deepEqual(keyWords('¿Cuál es la capital de Australia?'), ['capital', 'Australia'])
  assert.deepEqual(keyWords('the who'), ['the', 'who'])
  const said = [
    'world war 2',
    'Los Angeles',
    'la capital de Australia',
    'presidente ng Pilipinas',
    'wie hoch ist der Turm',
    '東京の人口',
  ]
  assert.deepEqual(said.map(languageOf), ['en', 'en', 'es', 'tl', 'de', 'ja'])
})
test('a search finds the article itself, and shows the facts at its beginning', async () => {
  web['en.wikipedia.org/w/api.php'] = found(
    article('Towers of the world', 'A list of tall buildings.'),
    article('Tall Tower', 'Tall Tower may refer to', { pageprops: { disambiguation: '' } }),
    article('Tall Tower (Example)', 'The Tall Tower is a tower in Example.'),
    article('Banana', 'A fruit.'),
  )
  web['/wiki/Tall_Tower_(Example)'] =
    '<main><table class="infobox"><tr><th>Height</th><td>330 m</td></tr></table><p>The Tall Tower is a tower.</p></main>'
  const said = await webSearch('how tall is the Tall Tower', { signal })
  assert.deepEqual(searched(), ['Tall Tower'])
  assert.match(
    said,
    /^The page "Tall Tower \(Example\)" begins like this:\nHeight: 330 m\nThe Tall Tower is a tower\.\n\n- /,
  )
  assert.match(
    said,
    /\n- Tall Tower \(Example\) \[Wikipedia\]\n {2}https:\S+\n {2}The Tall Tower is a tower in Example\./,
  )
  assert.ok(!/may refer|Banana/.test(said), said)
  assert.match(said, /Wikipedia only\. .*web_fetch/)
  assert.ok(!/browser_open/.test(said), 'a tool that is not there is not named')
  const height = await webSearch('Tall Tower height', { signal, tools: ['browser_open'] })
  assert.match(height, /It says about "height":\nHeight: 330 m\n/)
  assert.match(height, /browser_open/)
})
test('a year or another number in common does not make it the right article', async () => {
  const year = `${new Date().getFullYear()}`
  web['en.wikipedia.org/w/api.php'] = found(
    article(`${year} Chess Circuit`, 'A row of tournaments.'),
    article(year, `${year} is a year.`),
    article(`${year} Racer 2 Championship`, 'The second class of Racer.'),
    article(`${year} Racer One World Championship`, 'The season was won by Ann Example.'),
  )
  const said = await webSearch(`last Racer 1 season ${year}`, { signal })
  assert.match(said, new RegExp(`^- ${year} Racer One World Championship`))
  assert.ok(!/Chess|is a year/.test(said), said)
})
test('the last season is the newest one that is over, whichever is found first', async () => {
  const year = new Date().getFullYear(),
    season = (y: number, is: string) =>
      article(`${y} Racer World Series`, `The ${y} Racer World Series ${is} a season.`)
  web['en.wikipedia.org/w/api.php'] = found(
    season(year - 4, 'was'),
    season(year - 2, 'was'),
    article('Racer', 'A race.'),
  )
  web['en.wikipedia.org/w/api.php?action=query&titles='] = found(season(year, 'is'), season(year - 1, 'was'))
  const said = await webSearch('who won the last Racer Series season', { signal })
  assert.match(said, new RegExp(`^- ${year - 1} Racer World Series`))
  assert.match(said, new RegExp(`The newest of these that is over is "${year - 1} Racer World Series"\\.`))
})
test('a question about several years gets the rows of a list, and not the article about one of them', async () => {
  web['en.wikipedia.org/w/api.php'] = found(
    article('Song Prize 2026', 'The prize of 2026 was won in May.'),
    article('List of Song Prize winners', 'These songs won the Song Prize, from 2001 to 2026.'),
  )
  web['/wiki/List_of_Song_Prize_winners'] =
    `<main><p>Songs that won.</p><table>${[2001, 2023, 2024, 2025, 2026].map(y => `<tr><td>${y}</td><td>Song of ${y}</td></tr>`).join('')}</table></main>`
  const said = await webSearch('Song Prize winners 2024 to 2026', { signal })
  assert.match(said, /^The page "List of Song Prize winners" begins/)
  assert.match(
    said,
    /\n\nIts rows for these years:\n2024 \| Song of 2024\n2025 \| Song of 2025\n2026 \| Song of 2026\n\n/,
  )
})
test('the article about the whole is found before those about its parts', async () => {
  const cup = ['Chess Cup Group A', 'Chess Cup Group B', 'Chess Cup'].map(t => article(t, `About the ${t}.`))
  web['gsrsearch=Chess Cup winner'] = found(...cup)
  web['gsrsearch=Chess Cup Group B winner'] = found(...cup)
  assert.match(await webSearch('Chess Cup winner', { signal }), /^- Chess Cup \[/)
  assert.match(await webSearch('Chess Cup Group B winner', { signal }), /^- Chess Cup Group B \[/)
})
test('when the words lead nowhere, the name alone does', async () => {
  web['gsrsearch=Quick Game system requirements'] = found(article('Earthquake', 'The ground shakes.'))
  web['gsrsearch=Quick Game&'] = found(article('Quick Game', 'Quick Game is a video game.'))
  assert.match(await webSearch('Quick Game system requirements', { signal }), /^- Quick Game \[/)
  assert.deepEqual(searched(), ['Quick Game system requirements', 'Quick Game'])
})
test('dates say whether they are past, and which event was the last', async () => {
  const on = (days: number, style: 'en-US' | 'en-GB') =>
    new Date(Date.now() + days * 86_400_000).toLocaleDateString(style, { dateStyle: 'long', timeZone: 'UTC' })
  assert.equal(whenIs(`Eclipse of ${on(-139, 'en-US')}`), 'past, 5 months ago')
  assert.equal(whenIs(`It takes place on ${on(20, 'en-GB')}.`), 'still to come, in 20 days')
  assert.deepEqual([whenIs(on(0, 'en-GB')), whenIs(on(-1500, 'en-GB'))], ['today', 'past, 4 years ago'])
  assert.deepEqual(['May 2026', 'a tower', 'born on 10 December 1815'].map(whenIs), ['', '', ''])
  const eclipse = (days: number) => article(`Eclipse of ${on(days, 'en-US')}`, 'A total eclipse of the sun.')
  web['wikipedia.org/w/api.php'] = found(eclipse(-900), eclipse(-139), eclipse(217))
  const said = await webSearch('last total eclipse', { signal })
  assert.ok(
    said.startsWith(
      `Of the pages found, the last one before today is "Eclipse of ${on(-139, 'en-US')}". There may be a later one that was not found.`,
    ),
    said,
  )
  const next = await webSearch('next total eclipse', { signal })
  assert.ok(
    next.includes(`the first one after today is "Eclipse of ${on(217, 'en-US')}". There may be an earlier`),
    next,
  )
})
test('of a row of events the nearest is looked for, also when the search finds only the best known', async () => {
  const on = (days: number) => new Date(Date.now() + days * 86_400_000)
  const parade = (days: number, about: string) =>
    article(`Night Parade of ${on(days).toLocaleDateString('en-US', { dateStyle: 'long', timeZone: 'UTC' })}`, about)
  const grand = 'A grand parade through the town.'
  web['wikipedia.org/w/api.php'] = found(parade(217, grand))
  web[`intitle:"Night Parade of" intitle:${on(217).getUTCFullYear()}`] = found(
    parade(20, `A small parade through the town. ${'It is small. '.repeat(15)}A grand one is larger.`),
    parade(40, grand),
  )
  for (const [q, days] of [
    ['next Night Parade', 20],
    ['next grand Night Parade', 40],
  ] as const) {
    const said = await webSearch(q, { signal })
    assert.ok(said.includes(`the first one after today is "${parade(days, '').title}"`), said)
  }
})
test('the newest version of a program comes with its date', async () => {
  web['en.wikipedia.org/w/api.php'] = found(
    article('Mixer', 'A machine for the kitchen.', { pageprops: { wikibase_item: 'Q1' } }),
    article('Mixer (software)', 'Mixer is a free software for films.', { pageprops: { wikibase_item: 'Q2' } }),
  )
  const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10)
  const claim = (value: string, rank: string, time: string, kind: string) => ({
    ...{ rank, mainsnak: { datavalue: { value } } },
    qualifiers: { P577: [{ datavalue: { value: { time } } }], P548: [{ datavalue: { value: { id: kind } } }] },
  })
  web['wikidata.org/w/api.php?action=wbgetclaims&entity=Q2'] = {
    claims: {
      P348: [
        claim('4.9', 'normal', `+${ago(500)}T00:00:00Z`, 'Q2804309'),
        claim('5.1', 'preferred', `+${ago(48)}T00:00:00Z`, 'Q2804309'),
        claim('6.0b1', 'preferred', `+${ago(27)}T00:00:00Z`, 'Q3295609'),
      ],
    },
  }
  const said = await webSearch('latest Mixer version 2026', { signal })
  assert.ok(said.includes(`Wikidata: 6.0b1 (test version, from ${ago(27)}), 5.1 (stable, from ${ago(48)})`), said)
  assert.ok(!/4\.9|kitchen/.test(said), said)
})
test('programming sites are only asked about programming, and news only for news', async () => {
  web['en.wikipedia.org/w/api.php'] = found(article('Garden chair', 'A chair for the garden.'))
  await webSearch('garden chair', { signal })
  assert.ok(!visited.some(u => /stackexchange|github|algolia|featured/.test(u.href)))
  await webSearch('garden chair', { signal, code: true })
  assert.ok(
    visited.some(u => u.host === 'api.github.com'),
    'in Code everything is about programming',
  )
  web['api.stackexchange.com'] = { items: [{ title: 'Sort a list', link: 'https://so.example/1', is_answered: true }] }
  assert.match(
    await webSearch('python sort list error', { signal }),
    /Sort a list \[Stack Overflow\]\n.*\n {2}answered/,
  )
  web['/api/rest_v1/feed/featured/'] = { news: [{ story: '<b>Something</b> happened.', links: [] }] }
  assert.match(
    await webSearch("today's news", { signal }),
    /^- Something happened\. \[In the news on Wikipedia\][\s\S]*bbc\.com\/news/,
  )
})
test('a question in another language is looked up in that language', async () => {
  web['es.wikipedia.org/w/api.php'] = found(article('Capital de Ejemplo', 'La capital de Ejemplo es Villa.'))
  assert.match(await webSearch('la capital de Ejemplo', { signal }), /es Villa/)
  assert.ok(visited.every(u => u.host !== 'en.wikipedia.org' || u.pathname.startsWith('/wiki/')))
})
test('after the second search that finds nothing, the model is told to answer', async () => {
  web['wikipedia.org/w/api.php'] = {}
  const before: never[] = []
  assert.match(await webSearch('zzgl brrt', { signal, before }), /^Nothing that fits was found\.[\s\S]*Try once more/)
  assert.match(await webSearch('ooph klint', { signal, before }), /second search for this, so do not search again/)
  visited.length = 0
  await webSearch('ooph klint', { signal, before })
  assert.match(
    await webSearch('klint ooph', { signal, before }),
    /^This search was not made, because you made two like it already/,
  )
  assert.deepEqual(visited, [])
})
test('a job goes on without searching when nothing is found, and can still write its file', async () => {
  web['wikipedia.org/w/api.php'] = {}
  says = (sent, i) =>
    i < 10
      ? {
          call: [
            'web_search',
            { query: ['Anna', 'Bert', 'Cleo', 'Dora', 'Emil', 'Fred', 'Gina', 'Hugo', 'Ines'][i - 1] },
          ],
        }
      : i === 10
        ? { call: ['write_file', { path: 'shops.md', content: 'unknown' }] }
        : { text: 'I wrote shops.md.' }
  const r = await ask('agent', 'look up nine shops and write them to shops.md')
  says = sent =>
    sent.tools
      ? { call: ['web_search', { query: `${String.fromCharCode(97 + sent.messages.length).repeat(6)} shop` }] }
      : { text: 'Nothing found.' }
  const vain = await ask('agent', 'look up a hundred shops')
  assert.deepEqual([vain.steps.length, vain.said], [10, 'Nothing found.'], 'it does not go on for ever')
  assert.deepEqual(
    r.steps.map(s => `${s.name} ${s.state}`),
    [...Array(7).fill('web_search done'), ...Array(2).fill('web_search failed'), 'write_file done'],
  )
  assert.match(r.steps[8].result ?? '', /Go on without it, and say what you could not find/)
})
test('a page of a wiki without a name or an address is left out', async () => {
  web['wikipedia.org/w/api.php'] = found({ extract: 'x' }, article('Picket gate', 'A gate.'))
  assert.match(await webSearch('picket gate', { signal }), /^- Picket gate/m)
})
test('the same search for another year or model is another search', async () => {
  web['wikipedia.org/w/api.php'] = found(article('Song Prize', 'A prize for songs.'))
  for (const [what, numbers] of [
    ['winner of the Song Prize', ['2024', '2025', '2026']],
    ['Song Prize results', ['S24', 'S25', 'S26']],
  ] as const) {
    const before: never[] = []
    for (const n of numbers)
      assert.ok(!/do not search again|not made/.test(await webSearch(`${what} ${n}`, { signal, before })), what + n)
  }
  // The year in a question for the newest version is only a guess, so it does not count.
  const before: never[] = []
  for (const year of [2025, 2026]) await webSearch(`newest Song Maker version ${year}`, { signal, before })
  assert.match(await webSearch('newest Song Maker version 2024', { signal, before }), /not made/)
})
test('without the internet, or behind a sign-in page, the words are plain', async () => {
  web['open-meteo.com'] = web['wikipedia.org'] = '<html>Log in to the Wi-Fi</html>'
  const plain = /^\S+ gave an answer that can't be read\. Check your internet connection\. Some Wi-Fi/
  await assert.rejects(webSearch('garden fence', { signal }), { message: plain })
  await assert.rejects(weather('Springfield', signal), { message: plain })
  web['geocoding-api.open-meteo.com'] = { results: [{ name: 'X', latitude: 1, longitude: 2 }] }
  web['api.open-meteo.com/v1/forecast'] = { reason: 'odd' }
  await assert.rejects(weather('X', signal), { message: plain })
  const get = https.get
  try {
    for (const [fault, words] of [
      // As Node says it when none of the addresses of a website answers: without any words.
      [new AggregateError([], ''), /^\S+ can't be reached\. Check your internet connection\./],
      [Object.assign(new Error('getaddrinfo'), { code: 'ENOTFOUND' }), /^\S+ can't be reached\. Check your/],
      [Object.assign(new Error('altnames'), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' }), /prove that it is the real one/],
      [Object.assign(new Error('aborted'), { name: 'AbortError', code: 'ABORT_ERR' }), /took too long to answer\.$/],
    ] as const) {
      https.get = (() => {
        throw fault
      }) as unknown as typeof https.get
      await assert.rejects(webSearch('garden gate', { signal }), { message: words })
      await assert.rejects(webFetch('https://gate.example/', { signal }), { message: words })
    }
  } finally {
    https.get = get
  }
})
test('a service that wants a rest is not asked again and again', async () => {
  web['wikipedia.org/w/api.php'] = 429
  await assert.rejects(webSearch('busy day', { signal }), /too many questions just now, so this could not be checked/)
  const busy = { error: { code: 'cirrussearch-too-busy-error' } }
  web['wikipedia.org/w/api.php'] = busy
  await assert.rejects(webSearch('busy day', { signal }), /too busy just now/)
  visited.length = 0
  setTimeout(() => (web['wikipedia.org/w/api.php'] = found(article('Calm day', 'A calm day.'))), 300)
  assert.match(await webSearch('calm day', { signal }), /A calm day/, 'it is asked again a moment later')
  assert.equal(searched().length, 2)
  visited.length = 0
  await webSearch('calm day', { signal })
  assert.deepEqual(searched(), [], 'the same question is not sent twice')
})

test('a long page comes in parts, or only the places with a word', async () => {
  const chapter = (i: number) =>
    `<h2>Chapter ${i}</h2><p>${`Sentence of chapter ${i}. `.repeat(120)}</p><p>In chapter ${i} there is <a href="/c${i}">a secret number ${i * 111}</a> for you.</p>`
  web['long.example/book'] = `<title>Book</title><main>${[1, 2, 3, 4, 5, 6].map(chapter).join('')}</main>`
  const first = await webFetch('long.example/book', { signal })
  assert.match(first, /^Address: https:\/\/long\.example\/book\nTitle: Book\n\n## Chapter 1\n/)
  assert.match(first, /part 1 of 3\. .*web_fetch with part 2, or with find.*Still to come: .*Chapter 6\]$/)
  const all = [first, ...(await Promise.all([2, 3].map(part => webFetch('long.example/book', { signal, part }))))]
  for (let i = 1; i <= 6; i++)
    assert.equal(all.filter(t => t.includes(`secret number ${i * 111}`)).length, 1, `chapter ${i}`)
  assert.ok(all.every(t => t.length < 9000) && !all[2].includes('To read on'))
  const place = await webFetch('long.example/book', { signal, find: 'SECRET number 444' })
  assert.match(
    place,
    /\n\n## Chapter 4\nIn chapter 4 there is \[a secret number 444\]\(https:\/\/long\.example\/c4\) for you\.\n\n\[End of/,
  )
  assert.match(await webFetch('long.example/book', { signal, find: 'dragon' }), /"dragon" is not on this page\.$/)
  assert.equal(visited.length, 1, 'the page is fetched once')
})
test('attack: a page built to be slow does not hold up the app', async () => {
  const of = (s: string) => s.repeat(Math.floor(3_000_000 / s.length))
  const slow = {
    'lines.txt': of('a\n'),
    'empty.txt': of('\n'),
    'tags.txt': of(`# ${'<'.repeat(7990)}\n`),
    'links.txt': of(`# ${']('.repeat(3990)}\n`),
    'heads.txt': of('# a\na\n'),
    'one.txt': `# ${of('a ')}`,
    'accents.txt': `a${'\u0301\u0316'.repeat(700_000)}`,
    'breaks.html': of('a<br>b<br>'),
  }
  let longest = 0,
    last = performance.now()
  const watch = setInterval(() => {
    longest = Math.max(longest, performance.now() - last)
    last = performance.now()
  }, 5)
  try {
    for (const [name, page] of Object.entries(slow)) {
      web[`slow.example/${name}`] = Buffer.from(page)
      for (const find of [undefined, 'a', ' ', 'a b c d e f g h i j k l m n o p q r s t u v w x y z '.repeat(20)]) {
        longest = 0
        const said = await webFetch(`https://slow.example/${name}`, { signal, find })
        await new Promise(ok => setTimeout(ok, 10))
        assert.ok(longest < 1500, `${name} with ${find}: ${Math.round(longest)} ms`)
        assert.ok(said.length < 10_000, `${name} with ${find}: ${said.length} letters`)
      }
    }
  } finally {
    clearInterval(watch)
  }
})
test('the model hears in plain words why a page can not be read', async () => {
  web['shut.example/'] = 403
  web['app.example/'] = '<body><div id="root"></div><script src="/app.js"></script></body>'
  await assert.rejects(webFetch('https://gone.example/x', { signal }), /no page at this address\./)
  await assert.rejects(webFetch('https://shut.example/', { signal }), /did not let Alcove read the page \(status 403\)/)
  await assert.rejects(webFetch('cheap flights to Rome', { signal }), /not the address of a page/)
  assert.match(
    await webFetch('app.example', { signal }),
    /shows nothing without scripts\. It can only be read in a browser/,
  )
  assert.match(await webFetch('app.example', { signal, tools: ['browser_open'] }), /Open it with browser_open/)
})
test('attack: a small page that grows when it is read holds nothing up, also when a word is looked for', async () => {
  const table = `<p>hello</p><table><tr>${`<td rowspan=200>${'ộộộộ '.repeat(120)}`.repeat(10)}<td>k${'<tr><td>x'.repeat(199)}</table>`
  web['grow.example/'] = `<title>T</title>${table.repeat(120)}`
  let last = performance.now(),
    worst = 0
  const beat = setInterval(() => {
    worst = Math.max(worst, performance.now() - last)
    last = performance.now()
  }, 5)
  assert.match(await webFetch('grow.example', { signal, find: 'zebra' }), /"zebra" is not on this page/)
  assert.match(await webFetch('grow.example', { signal, find: 'hello' }), /hello/)
  clearInterval(beat)
  assert.ok(worst < 2000, `${worst} ms`)
})
test('a page that is cut off before its text says so', async () => {
  web['long.example/'] = `<title>T</title><script>${' '.repeat(3_100_000)}</script><p>News</p>`
  assert.match(await webFetch('long.example', { signal }), /This page is too large to be read here\. It can only/)
  assert.match(await webFetch('long.example', { signal, find: ' ' }), /too large to be read/)
})
test('pages in older ways of storing letters can be read', async () => {
  web['old.example/'] = Buffer.from('<meta charset="iso-8859-1"><p>El ni\xf1o comi\xf3</p>', 'latin1')
  assert.match(await webFetch('old.example', { signal }), /El niño comió/)
})

const days = ['2026-12-28', '2026-12-29', '2026-12-30']
const forecast = {
  current: {
    time: '2026-12-28T14:15',
    temperature_2m: 7.4,
    apparent_temperature: 3.6,
    weather_code: 3,
    wind_speed_10m: 12,
  },
  daily: {
    ...{ time: days, weather_code: [61, 0, 95], temperature_2m_max: [9, 10, 11], temperature_2m_min: [4, 5, 6] },
    ...{ precipitation_sum: [2.5, 0, 9], precipitation_probability_max: [80, 0, 90], wind_speed_10m_max: [30, 20, 60] },
  },
}
test('the weather: the right place, in the units people use there, with the source', async () => {
  const town = (admin1: string, country: string, country_code: string) => ({
    ...{ name: 'Springfield', admin1, country, country_code, latitude: 1, longitude: 2 },
  })
  web['geocoding-api.open-meteo.com'] = {
    results: [town('Missouri', 'United States', 'US'), town('Otago', 'New Zealand', 'NZ')],
  }
  web['api.open-meteo.com/v1/forecast'] = forecast
  const said = await weather('springfield, new zealand', signal)
  assert.match(
    said,
    /^According to Open-Meteo, the weather in Springfield, Otago, New Zealand\. The local time there is 14:15 on Monday 28 December\.\nNow: cloudy, 7 °C, feels like 4 °C, wind 12 km\/h/,
  )
  assert.match(
    said,
    /\nTomorrow, Tuesday 29 December: clear sky, 5 to 10 °C, 0% chance of rain, wind up to 20 km\/h\nWednesday/,
  )
  assert.match(said, /Source: Open-Meteo/)
  assert.ok(!visited[1].search.includes('unit'))
  assert.match(await weather('Springfield', signal), /Missouri[\s\S]*°F[\s\S]*mph/)
  assert.match(visited.at(-1)!.search, /temperature_unit=fahrenheit&wind_speed_unit=mph&precipitation_unit=inch/)
  web['api.open-meteo.com/v1/forecast'] = {
    ...forecast,
    daily: { ...forecast.daily, weather_code: [73, 3, 61], temperature_2m_min: [36, 40, 33] },
  }
  const cold = await weather('Springfield, MO', signal)
  assert.deepEqual(
    [...cold.matchAll(/chance of rain( or snow)?/g)].map(m => !!m[1]),
    [true, false, true],
    'only when it is cold enough for snow',
  )
  // A day without its numbers is left out, and nothing is made up.
  web['api.open-meteo.com/v1/forecast'] = {
    ...forecast,
    daily: { ...forecast.daily, temperature_2m_min: [4, null, 6], precipitation_sum: undefined },
  }
  assert.deepEqual((await weather('Springfield', signal)).match(/Today|Tomorrow|Wednesday/g), ['Today', 'Wednesday'])
  for (const odd of [
    { ...forecast, current: { time: forecast.current.time } },
    { ...forecast, daily: { time: days, weather_code: [1, 2, 3] }, current: undefined },
  ]) {
    web['api.open-meteo.com/v1/forecast'] = odd
    await assert.rejects(weather('Springfield', signal), /gave an answer that can't be read/)
  }
  web['geocoding-api.open-meteo.com'] = { results: [town('Lazio', 'Italy', 'ITA1')] }
  await assert.rejects(weather('Springfield, Italy', signal), /gave an answer that can't be read/)
  web['geocoding-api.open-meteo.com'] = {}
  await assert.rejects(weather('Nowhere', signal), /No place called "Nowhere" was found/)
  await assert.rejects(weather(' ', signal), /Which place\?/)
})

test('the weather is never that of another town with the same name', async () => {
  const town = (name: string, admin1: string, country: string, country_code: string) => ({
    ...{ name, admin1, country, country_code, latitude: 1, longitude: 2 },
  })
  web['geocoding-api.open-meteo.com'] = {}
  web['geocoding-api.open-meteo.com/v1/search?name=Perth&'] = web[
    'geocoding-api.open-meteo.com/v1/search?name=perth&'
  ] = {
    results: [
      town('Perth', 'Western Australia', 'Australia', 'AU'),
      town('Perth', 'Scotland', 'United Kingdom', 'GB'),
      town('Perth', 'Maine', 'United States', 'US'),
    ],
  }
  web['geocoding-api.open-meteo.com/v1/search?name=New Delhi&'] = {
    results: [town('New Delhi', 'Delhi', 'India', 'IN')],
  }
  web['api.open-meteo.com/v1/forecast'] = forecast
  for (const [place, where] of [
    ['Perth, UK', 'Scotland, United Kingdom'],
    ['perth uk', 'Scotland, United Kingdom'],
    ['Perth, Reino Unido', 'Scotland, United Kingdom'],
    ['Perth, ME', 'Maine, United States'],
    ['Perth, Maine, USA', 'Maine, United States'],
    ['Perth tomorrow', 'Western Australia, Australia'],
    ['New Delhi India', 'Delhi, India'],
  ])
    assert.ok((await weather(place, signal)).includes(`, ${where}. The local time`), place)
  await assert.rejects(
    weather('Perth, España', signal),
    /in "España"\. These were found: Perth, Western Australia, Australia; Perth, Scotland, United Kingdom; Perth, Maine/,
  )
})

const NO_MORE = /no more tools/
test('a model that searches in circles gets a last round without tools, and answers', async () => {
  web['wikipedia.org/w/api.php'] = {}
  says = (sent, i) =>
    sent.tools ? { call: ['web_search', { query: `Moon base ${'news '.repeat(i)}` }] } : { text: 'I am not sure.' }
  const r = await ask('chat', 'is there a base on the moon?')
  assert.deepEqual([r.steps.length, r.said], [3, 'I am not sure.'])
  assert.match(heard.at(-1)!.messages.at(-1)!.content, NO_MORE)
  assert.equal(heard.at(-1)!.messages.at(-1)!.role, 'user')
})
test('when the steps run out there is an answer in Chat, and a report in Code', async () => {
  for (const [mode, steps, words] of [
    ['chat', 7, /Answer me now/],
    ['code', 40, /what is done, what is not done/],
  ] as const) {
    heard.length = 0
    web['many.example'] = '<p>A page</p>'
    says = (sent, i) =>
      sent.tools ? { call: ['web_fetch', { url: `https://many.example/${mode}${i}` }] } : { text: 'Here it is.' }
    const r = await ask(mode, 'read all of it')
    assert.deepEqual([r.steps.length, r.said], [steps, 'Here it is.'], mode)
    assert.match(heard.at(-1)!.messages.at(-1)!.content, words)
    assert.ok(!r.parts.some(p => p.type === 'status' && /maximum/.test(p.text)))
  }
})
test('a tool call written down as words is never shown, and there still is an answer', async () => {
  web['wikipedia.org/w/api.php'] = {}
  const call = '<tool_call>\n<function=web_search>\n<parameter=query>moon</parameter></function></tool_call>'
  for (const [text, said] of [
    [`Not found. ${call}`, 'Not found. '],
    ['1 < 2, and <b>that</b> is it', '1 < 2, and <b>that</b> is it'],
    [call, 'I did not get to an answer. Ask me again in other words, or ask for one part of it.'],
    ['', 'I did not get to an answer. Ask me again in other words, or ask for one part of it.'],
  ]) {
    says = sent => (sent.tools ? { call: ['web_search', { query: 'moon base' }] } : { text })
    assert.equal((await ask('chat', 'moon?')).said, said)
  }
})
test('a service keeps its tools in the last round, is told in words, and does no more steps', async () => {
  const { id } = await saveProvider({ name: 'Acme', url: modelAt, key: 'k-123456', models: [{ id: 'm' }] })
  web['wikipedia.org/w/api.php'] = {}
  says = (sent, i) => ({
    ...{ call: ['web_search', { query: `Moon base ${'news '.repeat(i)}` }] },
    ...(NO_MORE.test(sent.messages.at(-1)!.content) && { text: 'I could not find it.' }),
  })
  const r = await ask('chat', 'is there a base on the moon?', { model: `cloud:${id}/m` })
  assert.deepEqual([r.steps.length, r.said], [3, 'I could not find it.'])
  assert.ok(
    heard.every(h => h.tools?.length),
    'services refuse steps without tools',
  )
})

test('a model that writes the same line over and over is stopped, and the first one stays', async () => {
  const step = (n: number) => `${n}. Stir the pot again.\n`,
    many = (n: number) => Array.from({ length: n }, (_, i) => step(i + 3)).join('')
  says = () => ({ text: `1. Fry it.\n2. Add water.\n${many(400)}` })
  const r = await ask('chat', 'how do I cook adobo for 4 people?')
  assert.equal(r.said, '1. Fry it.\n2. Add water.\n3. Stir the pot again.')
  assert.ok(r.parts.some(p => p.type === 'status' && /began to repeat itself/.test(p.text)))
  const some = '- 1 cup vinegar\n- 2 onions\n- 3 leaves\n'
  says = () => ({ text: `You need:\n${some.repeat(200)}` })
  assert.equal((await ask('chat', 'what do I need for adobo?')).said, `You need:\n${some}`.trimEnd())
  says = () => ({ text: many(20) })
  assert.equal((await ask('chat', 'write "Stir the pot again." 20 times')).said, many(20))
  const whole = Array.from({ length: 12 }, (_, i) => `- Line ${'x'.repeat(i + 1)}\n`).join('')
  assert.equal(stuck(`Tips:\n${whole.repeat(3)}`), `Tips:\n${whole}`.length - 1, 'the more lines, the sooner')
  assert.equal(stuck(whole.repeat(20), 20), undefined)
  assert.equal(stuck(many(40)), step(3).length - 1)
  // Finished code counts as one line, and a number in the question does not hide a loop of many lines.
  const code = 'Here is the fixed code:\n```python\ndef add(a, b):\n    return a + b\n```\nThis adds them.\n'
  assert.equal(stuck(code.repeat(12)), code.length - 1)
  const some20 = Array.from({ length: 20 }, (_, i) => `Idea ${'y'.repeat(i + 1)}\n`).join('')
  assert.equal(stuck(some20.repeat(9), 7), some20.length - 1)
  for (const text of [
    code,
    whole.repeat(2),
    many(31), // the days of a month
    `Sure:\n\`\`\`\n${many(99)}\`\`\`\nHere it is.\n`,
    `${'Oh sing with me\nSing by the sea\nSing for the free\nSing for you\n'.repeat(4)}`,
    `\`\`\`\n${many(20)}`,
    '| | |\n'.repeat(20),
    '- Name: ______\n'.repeat(20),
    '\n'.repeat(99),
  ])
    assert.equal(stuck(text), undefined, text.slice(0, 40))
})

test('how often the user wants something is understood, also in words and the message after it', async () => {
  const same = (n: number) => 'I will not talk in class.\n'.repeat(n)
  for (const [q, n] of [
    ['write it a hundred times', 100],
    ['write it fifty times', 50],
    ['write it 1,000 times', 1000],
    ['write it 1000 times', 1000],
    ['schreib es hundert mal', 100],
  ] as const) {
    says = () => ({ text: same(n) })
    assert.equal((await ask('chat', q)).said, same(n), q)
  }
  says = () => ({ text: same(200) })
  for (const q of ['what did they write in 2026?', 'tell me about the Thousand Islands'])
    assert.equal((await ask('chat', q)).said, same(1).trim(), 'this is no number of times')
})

test('the model knows the date, what to look up, and how pictures are made', () => {
  const place = placeFor('')
  const chat = (picture: boolean) => system('chat', toolsFor('chat', { picture }), place)
  assert.ok(chat(false).includes(`Today is ${new Date().toLocaleDateString('en-GB', { dateStyle: 'full' })}`))
  assert.match(chat(false), /recipes, writing, translations and maths yourself at once/)
  assert.match(chat(false), /not made here, but with the buttons Image and Video above the prompt box/)
  assert.match(chat(true), /only then, call generate_image\. Videos are not made here, but with the button Video/)
  assert.deepEqual(
    [toolsFor('chat', {}), toolsFor('chat', { picture: true })].map(l => l.includes('generate_image')),
    [false, true],
  )
  assert.ok(!toolsFor('chat', { picture: true }).includes('generate_video'))
  assert.ok(toolsFor('chat', {}).includes('weather') && !toolsFor('chat', { web: false }).includes('weather'))
  assert.ok(!/Look up only|web_fetch/.test(system('chat', toolsFor('chat', { web: false }), place)))
})
test('who wants a picture or a video made in Chat is told which button to press', async () => {
  for (const [text, what] of [
    ['make me a video of a dog', 'Video'],
    ['can you turn my photo into a video?', 'Video'],
    ['haz un video de un gato', 'Video'],
    ['turn this photo of my dog into a nice short video', 'Video'],
    ['make a cartoon video of two cats', 'Video'],
    ['animate this photo as a video', 'Video'],
    ['how do I turn off the video in a call?', ''],
    ['make a video for my sister', 'Video'],
    ['make a thumbnail picture for my YouTube video', 'Image'],
    ['create an image I can use as the cover of my video', 'Image'],
    ['draw a cartoon cat for my video', 'Image'],
    ['haz una imagen para la portada de mi video', 'Image'],
    ['erstelle ein Bild für mein Video', 'Image'],
    ['make a title for my video', ''],
    ['take this picture of my dog and make a video', 'Video'],
    ['usa las fotos de mi boda y crea un video', 'Video'],
    ['erstelle aus dem Bild von meinem Hund ein Video', 'Video'],
    ['fais une vidéo de la mer', 'Video'],
    ['make a picture of a cat', 'Image'],
    ['please draw a small house', 'Image'],
    ['gumawa ka ng larawan ng aso', 'Image'],
    ['what does a cat need?', ''],
    ['who won the prize for the best photo?', ''],
  ] as const)
    assert.deepEqual([wanted(text, false), wanted(text, true)], [what, what === 'Video' ? what : ''], text)
  for (const what of ['Video', 'Image']) {
    await ask('chat', `create a ${what} of the sea`)
    assert.match(heard.at(-1)!.messages[0].content, new RegExp(`tell the user to press "${what}" above the prompt box`))
  }
  const told = async (text: string) => {
    await ask('chat', text)
    return heard.at(-1)!.messages[0].content
  }
  assert.ok(!/tell the user to press|look it up before/.test(await told('tell me about the sea')))
  for (const q of ['who was the last king?', '¿quién fue el último rey?'])
    assert.match(await told(q), /look it up before you answer\.$/)
})
