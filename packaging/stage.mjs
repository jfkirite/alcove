// Collects what the packaged app needs into build/stage: the server, the built interface, its two libraries, Node itself,
// and what small systems lack. Needs npm and tar with xz, and fetches each download once into build/cache.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
const V = '24.24.0',
  SHA = 'e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17',
  NAME = `node-v${V}-linux-x64`
const root = path.resolve(import.meta.dirname, '..'),
  stage = path.join(root, 'build/stage'),
  cache = path.join(root, 'build/cache'),
  unpacked = path.join(root, 'build/unpacked')
for (const d of [stage, unpacked]) fs.rmSync(d, { recursive: true, force: true })
fs.mkdirSync(unpacked, { recursive: true })
fs.mkdirSync(path.join(stage, 'service'), { recursive: true })
fs.mkdirSync(cache, { recursive: true })
/** Fetches a file once, and refuses anything that is not exactly the file this script was written for. */
async function get(url, sha) {
  const to = path.join(cache, path.basename(url))
  if (!fs.existsSync(to)) {
    const r = await fetch(url)
    if (!r.ok) throw Error(`The download failed (${r.status}): ${url}`)
    fs.writeFileSync(to, Buffer.from(await r.arrayBuffer()))
  }
  if (createHash('sha256').update(fs.readFileSync(to)).digest('hex') !== sha) {
    fs.rmSync(to)
    throw Error(`The checksum does not match: ${url}`)
  }
  return to
}
const tgz = await get(`https://nodejs.org/dist/v${V}/${NAME}.tar.xz`, SHA)
execFileSync('tar', ['-xJf', tgz, '-C', stage, '--strip-components=2', `${NAME}/bin/node`])
execFileSync('tar', ['-xJf', tgz, '-C', stage, '--strip-components=1', `${NAME}/LICENSE`])
fs.renameSync(path.join(stage, 'LICENSE'), path.join(stage, 'NODE-LICENSE'))
for (const d of ['server', 'dist', 'workflows'])
  fs.cpSync(path.join(root, d), path.join(stage, 'service', d), {
    recursive: true,
    filter: f => !f.includes('__pycache__'),
  })
for (const f of ['package.json', 'package-lock.json'])
  fs.copyFileSync(path.join(root, f), path.join(stage, 'service', f))
execFileSync('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], {
  cwd: path.join(stage, 'service'),
  stdio: 'inherit',
})
fs.copyFileSync(path.join(root, 'assets/icon.png'), path.join(stage, 'icon.png'))

// What a small system may lack, so that nobody needs its password to get started. server/system.ts uses each of these only
// where the system has none of its own. libstdc++ is not here: Node needs it too, so without it the app itself can't open.
const DEBIAN = [
  [
    'debian/20261220T000000Z/pool/main/g/gcc-12/libgomp1_12.2.0-14+deb12u1_amd64.deb',
    '48fec46bda7f5b1638b9e959889bfbc20491247d402d120bb152687eb48143d7',
  ],
  [
    'debian-security/20261220T000000Z/pool/updates/main/o/openssl/libssl3_3.0.22-1~deb12u2_amd64.deb',
    'cb4784740daa9b3b0eaea2b444bbefa686794afbbf3d678d238c1fd9875f2efd',
  ],
  // The rest is only for the texts of the licenses.
  [
    'debian/20261220T000000Z/pool/main/g/gcc-12/gcc-12-base_12.2.0-14+deb12u1_amd64.deb',
    '1896a2aacf4ad681ff5eacc24a5b0ca4d5d9c9b9c9e4b6de5197bc1e116ea619',
  ],
  [
    'debian/20261220T000000Z/pool/main/b/base-files/base-files_12.4+deb12u15_amd64.deb',
    '3eb1ea6d85488f488cc2a163b98ad640ef88cee4c79287cf14e361aaf6206f47',
  ],
  [
    'debian/20261220T000000Z/pool/main/libc/libcap2/libcap2_2.66-4+deb12u3+b1_amd64.deb',
    '8d684c673e7483802a5c447834b0df6fce006eb3a7109e1be412f5ad425bb24f',
  ],
  [
    'debian/20261220T000000Z/pool/main/m/musl/musl_1.2.3-1_amd64.deb',
    '4fc1e3d9b579f5c682ca99a4d45aec08d72a2e6b82b4c2e1bbcb7095466ae96d',
  ],
]
/** A Debian package is an ar archive, and its files are in the part named data.tar.xz. */
function filesOf(deb) {
  for (let at = 8; at < deb.length;) {
    const size = Number(deb.toString('latin1', at + 48, at + 58))
    if (deb.toString('latin1', at, at + 16).startsWith('data.tar.xz')) return deb.subarray(at + 60, at + 60 + size)
    at += 60 + size + (size % 2)
  }
  throw Error('This is not a Debian package.')
}
for (const [file, sha] of DEBIAN) {
  const deb = await get(`https://snapshot.debian.org/archive/${file}`, sha)
  execFileSync('tar', ['-xJf', '-', '-C', unpacked, './usr'], { input: filesOf(fs.readFileSync(deb)) })
}
// One file that needs no libraries. Alpine 3.21 is closed, so this version stays there. An .apk is a .tar.gz.
const BWRAP = await get(
  'https://dl-cdn.alpinelinux.org/alpine/v3.21/main/x86_64/bubblewrap-static-0.12.0-r0.apk',
  '15bf53ccbcea7ffc513dd966a47e6968964927bd220b3b753fbef2ee4c8520ca',
)
execFileSync('tar', ['-xzf', BWRAP, '-C', unpacked, '--warning=no-unknown-keyword', 'usr/bin/bwrap.static'])
const ship = (from, to) => {
  fs.mkdirSync(path.dirname(path.join(stage, 'service/native', to)), { recursive: true })
  fs.copyFileSync(path.join(unpacked, 'usr', from), path.join(stage, 'service/native', to))
}
ship('bin/bwrap.static', 'bwrap')
ship('lib/x86_64-linux-gnu/libgomp.so.1', 'libgomp.so.1/libgomp.so.1')
for (const f of ['libssl.so.3', 'libcrypto.so.3']) ship(`lib/x86_64-linux-gnu/${f}`, `libssl.so.3/${f}`)

// The licenses of everything that ends up inside the download.
const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8')).packages,
  seen = new Set(),
  out = []
const shipped = [
  'react',
  'react-dom',
  'scheduler',
  'marked',
  'dompurify',
  'highlight.js',
  'three',
  '@fontsource-variable/literata',
  '@fontsource-variable/hanken-grotesk',
  '@fontsource-variable/jetbrains-mono',
].map(n => 'node_modules/' + n)
for (const k of [...Object.keys(lock).filter(k => k && !lock[k].dev && !lock[k].optional), ...shipped]) {
  const d = path.join(root, k)
  if (seen.has(k) || !fs.existsSync(d)) continue
  seen.add(k)
  const f = fs.readdirSync(d).find(n => /^(licen[sc]e|copying|ofl)/i.test(n)),
    j = JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8'))
  out.push(
    `${j.name} ${j.version} (${j.license})\n\n${f ? fs.readFileSync(path.join(d, f), 'utf8').trim() : 'No separate license file.'}`,
  )
}
/** Unchanged files from Alpine and Debian: whose they are, where their source is, and the texts of their licenses. */
const from = (title, source, ...texts) =>
  out.push(
    [`${title}\nSource: ${source}`, ...texts.map(f => fs.readFileSync(path.join(unpacked, 'usr/share', f), 'utf8'))]
      .map(t => t.trim())
      .join('\n\n'),
  )
from(
  'bubblewrap 0.12.0 as built by Alpine Linux (LGPL-2.1-or-later)',
  'https://github.com/containers/bubblewrap/releases/tag/v0.12.0',
  'common-licenses/LGPL-2.1',
)
from(
  'libcap, inside bubblewrap (BSD-3-Clause)',
  'https://git.kernel.org/pub/scm/libs/libcap/libcap.git',
  'doc/libcap2/copyright',
)
from('musl, inside bubblewrap (MIT)', 'https://musl.libc.org', 'doc/musl/copyright')
from(
  'libgomp from GCC 12.2.0 as built by Debian (GPL-3.0 with the GCC Runtime Library Exception)',
  'https://snapshot.debian.org/package/gcc-12/12.2.0-14%2Bdeb12u1/',
  'doc/gcc-12-base/copyright',
  'common-licenses/GPL-3',
)
from(
  'OpenSSL 3.0.22 as built by Debian (Apache-2.0)',
  'https://snapshot.debian.org/package/openssl/3.0.22-1~deb12u2/',
  'doc/libssl3/copyright',
  'common-licenses/Apache-2.0',
)
fs.writeFileSync(path.join(stage, 'service/THIRD-PARTY-LICENSES.txt'), out.join('\n\n' + '='.repeat(72) + '\n\n'))
fs.copyFileSync(path.join(root, 'LICENSE'), path.join(stage, 'service/LICENSE'))
console.log('staged with', out.length, 'licenses')
