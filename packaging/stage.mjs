// Collects what the packaged app needs into build/stage: the server, the built interface, its two libraries and Node itself.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
const V = '24.24.0',
  SHA = 'e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17',
  NAME = `node-v${V}-linux-x64`
const root = path.resolve(import.meta.dirname, '..'),
  stage = path.join(root, 'build/stage'),
  cache = path.join(root, 'build/cache')
fs.rmSync(stage, { recursive: true, force: true })
fs.mkdirSync(path.join(stage, 'service'), { recursive: true })
fs.mkdirSync(cache, { recursive: true })
const tgz = path.join(cache, NAME + '.tar.xz')
if (!fs.existsSync(tgz)) {
  const r = await fetch(`https://nodejs.org/dist/v${V}/${NAME}.tar.xz`)
  if (!r.ok) throw Error('Node download failed')
  fs.writeFileSync(tgz, Buffer.from(await r.arrayBuffer()))
}
if (createHash('sha256').update(fs.readFileSync(tgz)).digest('hex') !== SHA) {
  fs.rmSync(tgz)
  throw Error('Node checksum mismatch')
}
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
fs.writeFileSync(path.join(stage, 'service/THIRD-PARTY-LICENSES.txt'), out.join('\n\n' + '='.repeat(72) + '\n\n'))
fs.copyFileSync(path.join(root, 'LICENSE'), path.join(stage, 'service/LICENSE'))
console.log('staged with', out.length, 'licenses')
