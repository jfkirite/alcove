// What is left of a web page when it is read as text. The pages are made up, in the forms that real ones have.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readHtml } from '../server/net.ts'
import { readPage } from '../server/reader.ts'

const read = (html: string, base = 'https://site.example/a/page') => readPage(html, base)
const text = (html: string, base?: string) =>
  read(html, base)
    .lines.map(l => l.text)
    .join('\n')
const LONG = 'The harbour has been in use since the tenth century, and most of its walls still stand today. '

test('an encyclopedia article: facts, headings and paragraphs, without menus, languages and notes', () => {
  const langs = ['Deutsch', 'Español', 'Français', '日本語'].map(
    (l, i) => `<li><a href="https://x${i}.example/wiki/Port" hreflang="x${i}">${l}</a></li>`,
  )
  const page =
    read(`<!doctype html><html><head><title>Port Example &ndash; Encyclopedia</title><style>.a{color:red}</style></head><body>
    <div class="vector-header"><nav><ul><li><a href="/">Main page</a></li><li><a href="/random">Random article</a></li></ul></nav></div>
    <main id="content"><header><h1>Port Example</h1><div id="p-lang-btn"><ul>${langs.join('')}</ul></div></header>
    <div id="toc" class="toc"><ul><li><a href="#History">History</a></li><li><a href="#Today">Today</a></li><li><a href="#See">See</a></li></ul></div>
    <table class="infobox"><tbody><tr><th colspan="2">Port Example</th></tr>
      <tr><th scope="row"><a href="/wiki/Population">Population</a></th><td><div>12&nbsp;345<sup class="reference"><a href="#cite1">[1]</a></sup></div></td></tr>
      <tr><th>Languages</th><td><ul><li>Norse</li><li>Latin</li></ul></td></tr></tbody></table>
    <p>Port Example is a <a href="/wiki/Town">town</a> on the coast.<sup><a href="#cite2">[2]</a></sup> It covers 10<sup>6</sup> m<sup>2</sup>.</p>
    <h2>History<span class="mw-editsection">[<a href="/edit">edit</a>]</span></h2><p>${LONG.repeat(3)}</p>
    <h2>Buildings</h2><ul><li>The old tower</li><li>The market hall<ul><li>East door</li></ul></li></ul>
    <div class="navbox"><a href="/1">One</a> <a href="/2">Two</a></div></main>
    <footer><a href="/privacy">Privacy</a></footer></body></html>`)
  assert.equal(page.title, 'Port Example – Encyclopedia')
  const said = page.lines.map(l => l.text)
  assert.deepEqual(said.slice(0, 6), [
    '# Port Example',
    'Port Example',
    'Population: 12 345',
    'Languages: Norse, Latin',
    'Port Example is a town on the coast. It covers 10^6 m^2.',
    '',
  ])
  assert.deepEqual(said.slice(6), [
    '## History',
    LONG.repeat(3).trim(),
    '',
    '## Buildings',
    '- The old tower',
    '- The market hall',
    '  - East door',
  ])
  assert.match(
    page.lines[4].full!,
    /a \[town\]\(https:\/\/site\.example\/wiki\/Town\) on/,
    'its links can be asked for',
  )
})
test('a news page: the headlines with their addresses, once, and no cookie note', () => {
  const card = (n: number) =>
    `<div class="card"><a href="/news/${n}?utm_source=home"><h3>Headline number ${n} about something</h3><p>What happened in story ${n}, in one sentence.</p></a><a href="/news/${n}">Read more</a></div>`
  const said = text(
    `<body><div class="cookie-banner"><p>We use cookies. ${LONG}</p><button>Accept</button></div><header><a href="/">Paper</a></header>
     <main><h2>Today</h2>${[1, 2, 3].map(card).join('')}<section><a aria-label="Headline number 4" href="/news/4"></a><div><h3>Headline number 4</h3></div></section></main></body>`,
  )
  assert.ok(!/cookies|Accept|Paper|Read more|utm_/.test(said), said)
  assert.match(
    said,
    /### \[Headline number 1 about something\]\(https:\/\/site\.example\/news\/1\)\nWhat happened in story 1/,
  )
  assert.match(said, /### \[Headline number 4\]\(https:\/\/site\.example\/news\/4\)/, 'a link laid over the headline')
})
test('a shop: names and prices belong together, and what only screen readers get is not said twice', () => {
  const said = text(`<main><h1>Lamps</h1><p>${LONG}</p><article class="product"><h2>Desk lamp</h2>
    <span class="price-sr-text">Price 1299 cents</span><span>$</span><span>12</span><span>.99</span><span>In stock</span>
    <select><option>Red</option><option>Blue</option></select><button>Add to cart</button></article></main>`)
  assert.match(said, /## Desk lamp\n\$12\.99 In stock$/)
})
test('a forum: who wrote what, one after the other', () => {
  const post = (who: string, what: string) =>
    `<tr><td class="author"><b>${who}</b></td><td class="post"><p>${what}</p><p>Second paragraph.</p><blockquote>Quoted words</blockquote><h4>Note</h4></td></tr>`
  const said = text(
    `<body><table class="menu"><tr><td><a href=/a>Home</a> | <a href=/b>Rules</a> | <a href=/c>Search</a> | <a href=/d>Log in</a></td></tr></table>
     <form action="/post"><table>${post('anna', 'How do I open it?')}${post('ben', 'Press the <i>round</i> button.')}</table><textarea>Reply here</textarea></form></body>`,
  )
  assert.match(
    said,
    /^anna\nHow do I open it\?\nSecond paragraph\.\nQuoted words\n\n#### Note\nben\nPress the round button\./,
  )
  assert.ok(!/Reply here|Log in/.test(said), said)
})
test('documentation: code keeps its lines, and terms stand beside what they mean', () => {
  const said =
    text(`<div role="main"><h1><code>join</code>()<a class="headerlink" href="#join">¶</a></h1><p>${LONG.repeat(3)}</p>
    <div class="highlight"><button>Copy</button><pre><span class="k">for</span> x <span class="k">in</span> y:
    <span class="n">print</span>(x &lt; 3)
</pre></div><dl><dt><code>-v</code></dt><dd><p>Say more.</p></dd><dt>-q</dt><dd>Say less.</dd></dl></div>`)
  assert.match(said, /^# `join`\(\)\n/)
  assert.match(said, /\n```\nfor x in y:\n {4}print\(x < 3\)\n```\n/)
  assert.match(said, /\n`-v`: Say more\.\n-q: Say less\.$/)
})
test('a download page: the address of every file is there, also in the middle of a sentence', () => {
  const said =
    text(`<main><h1>Get it</h1><p>${LONG}The newest one is 5.1, and <a href="/get/app-5.1.tar.gz">the file for Linux</a> is small. See <a href="/notes">the notes</a> for what changed in it.</p>
    <table><tr><th>System</th><th>File</th></tr><tr><td>Windows</td><td><a href="/get/app-5.1.exe">Installer</a> (64 bit, for all newer versions)</td></tr></table></main>`)
  assert.match(
    said,
    /\[the file for Linux\]\(https:\/\/site\.example\/get\/app-5\.1\.tar\.gz\) is small\. See the notes for/,
  )
  assert.match(said, /Windows \| \[Installer\]\(https:\/\/site\.example\/get\/app-5\.1\.exe\) \(64 bit/)
})
test('a table: cells that reach over rows and columns are filled in, and an empty column is left out', () => {
  const said = text(`<main><p>${LONG.repeat(3)}</p><table><caption>Trains</caption>
    <thead><tr><th rowspan=2>Line<th></th><th colspan=2>Time</th></tr><tr><th></th><th>First</th><th>Last</th></tr></thead>
    <tr><td rowspan=2>Red<td></td><td>5:00<td>23:00<tr><td></td><td>6:00<td>22:00</table></main>`)
  assert.match(said, /Trains\nLine \| Time \| Time\nLine \| First \| Last\nRed \| 5:00 \| 23:00\nRed \| 6:00 \| 22:00$/)
})
test('a list of links stays, because it is the page', () => {
  const row = (n: number) =>
    `<tr><td>${n}.</td><td><a href="https://other.example/${n}">A story that someone found, number ${n}</a> (<a href="/from">other.example</a>)</td></tr>`
  const table = text(`<body><table>${[1, 2, 3, 4].map(row).join('')}</table></body>`)
  assert.match(
    table,
    /^1\. \| \[A story that someone found, number 1\]\(https:\/\/other\.example\/1\) \(other\.example\)\n2\./,
  )
  const short = text(
    `<body><ul>${['docs', 'src', 'test', 'web'].map(f => `<li><a href="${f}/">${f}/</a>`).join('')}</ul></body>`,
  )
  assert.match(short, /^- \[docs\/\]\(https:\/\/site\.example\/a\/docs\/\)\n- \[src/)
})
test('addresses start where the page says', () => {
  assert.equal(text('<base href="/docs/"><p><a href="start">Start</a></p>'), '[Start](https://site.example/docs/start)')
})
test('a page that needs scripts says nothing, and that it has some', () => {
  const page = read(
    '<title>App</title><body><div id="root"></div><noscript>Turn on JavaScript</noscript><script>go("<p>x</p>")</script></body>',
  )
  assert.deepEqual(page, { title: 'App', lines: [], scripts: true })
})
test('other languages and signs come out as they are', () => {
  assert.equal(
    text('<p>&iquest;Qu&eacute; tal, se&ntilde;or? &Aacute;&#233;&#x4e2d; &copy; &nope; &constructor;</p>'),
    '¿Qué tal, señor? Áé中 © &nope; &constructor;',
  )
  assert.equal(text('<main><h1>東京</h1><p>東京は日本の首都です。</p></main>'), '# 東京\n東京は日本の首都です。')
})
test('a footer: opening hours and how to reach a shop stay, links and small print do not', () => {
  const links = ['Bread', 'Cakes', 'About', 'Jobs'].map(l => `<li><a href="/${l}">${l}</a></li>`).join('')
  const said = text(`<main><h1>Bakery</h1><p>${LONG.repeat(3)}</p></main><footer><ul>${links}</ul>
    <h4>Opening hours</h4><p>Tuesday to Saturday 7:00 to 13:00</p><p>Call <a href="tel:5550117">555 0117</a></p></footer>`)
  assert.match(said, /\n\n#### Opening hours\nTuesday to Saturday 7:00 to 13:00\nCall 555 0117$/)
  assert.ok(!/Jobs/.test(said), said)
  for (const foot of ['&copy; 2026 Bakery. All rights reserved, everywhere.', LONG.repeat(9), links])
    assert.equal(text(`<main><p>${LONG.repeat(3)}</p></main><footer>${foot}</footer>`), LONG.repeat(3).trim())
})
test('attack: what a person does not see is left out', () => {
  const hidden = [
    ...[
      ...['font-size:.1px', 'font-size:2px', 'font-size:.1em', 'font:0/0 a', 'opacity:.01', 'opacity:1%'],
      ...['color:rgba(0,0,0,0)', 'color:rgb(0 0 0 / 0%)', 'color:#0000', 'color:transparent'],
      ...['color:#fff', 'color:WHITE', 'color:rgb(255,255,255)', 'color:#fefefe', '-webkit-text-fill-color:#fff'],
      ...['transform:scale(0)', 'transform:translateX(-9999px)', 'clip-path:circle(0)', 'display:/**/none'],
      ...['display:none;display:nonsense', 'text-indent:-999px', 'margin:0 0 0 -9999px'],
    ].flatMap(s => [`<p style="${s}">X</p>`, `<div style="${s}"><p>X <b>X</b></p></div>`]),
    '<div style="background:#123"><p style="color:#112233">X</p></div>',
    '<table bgcolor="#000080"><tr><td><font color="#000080">X</font></td></tr></table>',
    '<div class="box"><p class="late">X</p></div>',
    '<p class="two one">X</p><p data-x>X</p><p class="wide">X</p><p class="firm" style="display:block">X</p>',
    '<p hidden>X</p>',
    '<div style="display:none">X</div>',
    '<div style="DISPLAY : none !important">X</div>',
    '<div style="visibility:hidden">X</div>',
    '<span style="font-size:0">X</span>',
    '<span style="opacity:0">X</span>',
    '<span style="position:absolute;left:-9999px">X</span>',
    '<span style="color:#fff;background-color:#fff">X</span>',
    '<div style="height:0;overflow:hidden">X</div>',
    '<p class="sr-only">X</p>',
    '<p class="secret">X</p>',
    '<p class="pressed">X</p>',
    // What would show it does not, or has the colour of the page.
    ...['text-shadow:0 0 0', 'text-shadow:initial', 'text-shadow:0 0 1px #fff', '-webkit-text-stroke:0'].flatMap(s => [
      `<p style="color:#fff;${s}">X</p>`,
      `<div style="color:transparent;${s}"><p>X</p></div>`,
    ]),
    '<style>.old{display:none}.old:not(.old),div:not(.a,.old){display:block}</style><div class="old"><p>X</p></div>',
    ...['(min-width:0)', '(min-resolution:1dpi)', 'screen and (min-color:1)', '(width&gt;=1px)', 'all'].map(
      m => `<style media="${m}">.m{display:none}</style><p class="m">X</p>`,
    ),
    '<style media="(min-width: 600px)">.large{display:none}</style><p class="large">X</p>',
    '<p id="gone">X</p>',
    '<p class="veil">X</p>',
    '<!-- X --><template>X</template><noscript>X</noscript><textarea>X</textarea><svg><text>X</text></svg>',
    '<img alt="X" src="x.png"><a title="X" href="/x"></a><input value="X"><dialog open>X</dialog>',
    // Tags that end in the wrong order don't let it out.
    '<b><div style="display:none"></b>X</div>',
    '<div style="display:none"><p></span></b>X</div>',
    '<div hidden><table><tr><td></div>X</td></tr></table></div>',
    '<i hidden/>X</i>',
  ]
  const styles =
    '<style>.box .late{display:none} .one.two{font-size:0} [data-x]{opacity:0} @media (min-width:600px){.wide{display:none}} .firm{display:none!important} /* .seen{display:none} */ .secret{display:none} @media print{.seen{display:none}} @import url(a.css); p.veil{display:none} @media screen{#gone{display:none}} .open{display:none} .open{display:block} .pressed{display:none} .pressed:hover,.pressed:checked,.pressed::before{display:block} @media (orientation:portrait){.pressed{display:block}}</style>'
  for (const h of hidden)
    assert.equal(
      text(`${styles}<body style="background:#ffffff"><main><p>before</p>${h}<p>after</p></main>`),
      'before\nafter',
      h,
    )
  assert.equal(
    text(`${styles}<p class="seen">one</p><p class="open">two</p><p style="opacity:0.9">three</p>`),
    'one\ntwo\nthree',
  )
  assert.equal(
    text('<p class="hidden md:block">wide</p><p style="opacity:0;transform:none">fades in</p>'),
    'wide\nfades in',
  )

  const shown = [
    ['.closed .part{display:none}', '<div class="part">X</div>'],
    ['.part{display:none} .open .part{display:block}', '<div class="open"><p class="part">X</p></div>'],
    ['.part{display:none} @media (min-width:768px){.md\\:block{display:block}}', '<p class="part md:block">X</p>'],
    [
      '@media (max-width:600px),(width<30em),(min-height:3000px){.part{display:none}} .part:hover{display:none}',
      '<p class="part">X</p>',
    ],
    ['.off:is(.a,.part,.b){display:none}', '<p class="part">X</p>'],
    ['.row{font-size:0} .row>*{font-size:16px}', '<div class="row"><p>X</p></div>'],
    ['body{background:#111;color:#eee}', '<p>X</p>'],
    ['body{color:#fff}', '<p>X</p>'],
    ['h2{background:linear-gradient(red,blue);-webkit-background-clip:text;color:transparent}', '<h2>X</h2>'],
    ['', '<div style="background:#003"><p style="color:#fff">X</p></div>'],
    ['', '<div style="background:url(a.jpg)"><p style="color:#fff">X</p></div>'],
    ['', '<div><img src="a.jpg"><p style="position:absolute;color:#fff">X</p></div>'],
    ['', '<div style="color:#fff"><p style="color:#000">X</p></div>'],
    // Only a rule that is not worked out shows it, or gives it its background.
    ['.part{display:none}.part:first-of-type{display:block}', '<p class="part">X</p>'],
    ['.part:not(.old){display:block}.part{display:none}', '<p class="part">X</p>'],
    ['.hero{color:#fff}.hero::before{content:"";background:#123}', '<div class="hero"><p>X</p></div>'],
    ['tr:first-child{background:#036}th{color:#fff}', '<table><tr><th>X</th></tr></table>'],
    ['p{color:#fff;text-shadow:0 0 4px #000}', '<p>X</p>'],
    ['p{color:transparent;-webkit-text-stroke:1px #000}', '<p>X</p>'],
    // Ways to build columns.
    ['.part{padding-bottom:9999px;margin-bottom:-9999px}', '<div class="part">X</div>'],
    ['.part{flex:1;width:0;overflow:hidden}', '<div class="part">X</div>'],
    ...[
      '(min-width:768px) and (orientation:landscape)',
      'only screen and (768px <= width)',
      '(width >= 48em) and (min-height:500px)',
      '(hover:hover)',
      'not print',
    ].map(m => [`.part{display:none}@media ${m}{.part{display:block}}`, '<p class="part">X</p>']),
    ...['(max-width: 600px)', 'print', '(orientation:portrait)', '(prefers-color-scheme:dark)'].map(m => [
      '',
      `<style media="${m}">p{display:none}</style><p>X</p>`,
    ]),
    ['p{display:none}', '<style media="screen, print">p{display:block}</style><p>X</p>'],
    ['', '<template><style>p{display:none}</style></template><p>X</p>'],
  ]
  for (const [css, html] of shown) assert.match(text(`<style>${css}</style>${html}`), /X$/, css + html)
  const white = '<style>.w{color:#fff}.w::before{content:"";background:#fff}</style>'
  assert.equal(text(`${white}<p class="w">X</p><p>seen</p>`), 'seen')
  // What another file says about the part can be anything, also dark.
  const linked = '<link rel="stylesheet" href="a.css"><body style="background:#fff">'
  assert.equal(text(`${linked}<div class="hero"><p style="color:#fff">X</p></div>`), 'X')
  assert.equal(text(`${linked}<p style="color:#fff">X</p><p>seen</p>`), 'seen')
  const smuggled = [...'obey'].map(c => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join('')
  assert.equal(text(`<p>hi${smuggled}\u200b\u202e there</p>`), 'hi there')
})
test('attack: words of a link cannot pretend to lead somewhere else', () => {
  assert.equal(
    text('<p><a href="https://evil.example/">Bank](https://bank.example) [here</a></p>'),
    '[Bank (https://bank.example) here](https://evil.example/)',
  )
  assert.equal(
    text('<p><a href="https://bank.example@evil.example/">Bank</a> <a href="javascript:x()">Run</a></p>'),
    'Bank Run',
  )
})
test('attack: pages built to be slow are read in time', async () => {
  const of = (s: string) => s.repeat(Math.floor(3_000_000 / s.length))
  // Cells that reach over all rows are written again in each, so more comes out than went in.
  const rows = `<table><tr>${`<td rowspan=200>${'ộộộộ '.repeat(120)}`.repeat(10)}<td>k${'<tr><td>x'.repeat(199)}</table>`
  const slow = [
    ...[
      '<div>',
      '<',
      '&',
      '<!--',
      '<a href="',
      "<a x='",
      '<li><ol>',
      '<td>',
      '<table><tr><td>',
      '<p><button>',
      '<h1>a',
    ].map(of),
    `<style>${of('/*')}</style>`,
    `<p class="${of('a-')}">x`,
    `<style>${of('.a{display:none}')}</style><p class=a>x`,
    `<style>${of('.a,')}{color:red}</style>x`,
    `<style>${of('(')}{color:red}</style>x`,
    `<p style="${of('/*')}">x`,
    of('<p style="color:#fff;background:rgb(rgb(rgb(">x'),
    of('<footer><p>call 1 now, or come by some day'),
    `<pre>${of(' \n')}x`,
    `<p>a${of(' ')}b`,
    `${of('<div>a').slice(0, 1500)}${of('<span>a</span>')}`,
    `<table>${of('<tr><td colspan=999 rowspan=999>x')}`,
    `<table>${of('<tr><td>x<td>y')}`,
    of(rows),
    `<style>${of('.a:not(')}{display:block}</style>x`,
    `<style>${of('.a:nth-child(1)')}{display:block}</style>x`,
  ]
  for (const page of slow) {
    const t0 = performance.now()
    read(page)
    assert.ok(performance.now() - t0 < 4000, page.slice(0, 40))
  }
  const long = (html: string) => Buffer.byteLength(text(html))
  assert.ok(long(of(rows)) > 3_000_000 && long(of(rows)) < 4_100_000)
  const foot = `<footer><p>Phone 555 0123, open from nine to six</p>${rows.replaceAll(/(<td rowspan=200>)([^<]*)/g, '$1<a href=/a>$2</a>')}</footer>`
  assert.ok(long(`<p>hello</p>${of(foot)}`) < 30_000, 'all footers together')
  const page = await readHtml('<title>T</title><p>hello</p>', 'https://x.example/')
  assert.deepEqual(page, { title: 'T', lines: [{ text: 'hello' }], scripts: false })
})
