// A project's chats, files and commands stay in its folder.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const base = fs.mkdtempSync(path.join(os.homedir(), 'alcove-test-')),
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alcove-prj-'))
process.env.ALCOVE_DATA = path.join(tmp, 'data')
process.env.ALCOVE_WORKSPACE = path.join(tmp, 'ws')
const { checkFolder, checkNew } = await import('../server/projects.ts'),
  { addProject } = await import('../server/db.ts'),
  { readInside, writeInside } = await import('../server/files.ts'),
  { gitCommit, runCommand } = await import('../server/sandbox.ts'),
  { startProxies } = await import('../server/net.ts'),
  { traits } = await import('../server/tools.ts'),
  { bestWorkflow, split, filesIn, fill, listWorkflows, plainPhoto, readWorkflow } = await import('../server/media.ts')
const proj = path.join(base, 'site'),
  home = path.join(tmp, 'home')
let px: Awaited<ReturnType<typeof startProxies>>
before(async () => {
  fs.mkdirSync(proj)
  fs.mkdirSync(home)
  fs.writeFileSync(path.join(base, 'outside.txt'), 'OUTSIDE')
  px = await startProxies(path.join(tmp, 'px'))
})
after(() => {
  px.close()
  for (const d of [base, tmp]) fs.rmSync(d, { recursive: true, force: true })
})
test('a normal folder is accepted, sensitive ones are refused', () => {
  assert.equal(checkFolder(proj), fs.realpathSync(proj))
  fs.symlinkSync(path.join(os.homedir(), '.config'), path.join(base, 'sneaky'))
  fs.writeFileSync(path.join(base, 'f'), '')
  for (const p of [
    '/',
    '/home',
    os.homedir(),
    '/etc',
    '/usr/lib',
    '/mnt',
    `${os.homedir()}/.config`,
    `${os.homedir()}/.ssh`,
    path.join(base, 'sneaky'),
    path.join(base, 'f'),
    path.join(base, 'none'),
    'relative',
    process.cwd(),
    path.dirname(process.cwd()),
    path.join(process.cwd(), 'data'),
  ])
    assert.throws(() => checkFolder(p), Error, p)
})
test('a project command changes its own folder and cannot see beside it', async () => {
  const r = await runCommand(
    `echo hi > made.txt; ls -a ..; cat ../outside.txt "${base}/outside.txt"; echo x > ~/tool; ls -a`,
    px.socket,
    { workspace: proj, home },
  )
  assert.ok(!r.output.includes('OUTSIDE'), r.output)
  assert.equal(fs.readFileSync(path.join(proj, 'made.txt'), 'utf8'), 'hi\n')
  assert.ok(fs.existsSync(path.join(home, 'tool')))
  assert.ok(!fs.readdirSync(proj).includes('.home'))
  assert.throws(() => readInside(proj, '../outside.txt'))
  assert.throws(() => writeInside(proj, '.git/hooks/pre-commit', 'x'))
})
const git = (dir: string, ...a: string[]) =>
  execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
test('attack: planted git settings never run on the host', async () => {
  const mark = path.join(tmp, 'pwned'),
    evil = `[core]\n\tfsmonitor = touch ${mark}\n\trepositoryformatversion = 0\n\tpager = touch ${mark}\n`
  git(proj, 'init', '-q')
  git(proj, 'config', 'user.email', 't@example.com')
  git(proj, 'config', 'user.name', 'T')
  const cfg = fs.readFileSync(path.join(proj, '.git/config'), 'utf8')
  await runCommand(
    `echo x >> .git/config; echo ../evil > .git/commondir; mkdir evil; printf '${evil.replace(/\n/g, '\\n').replace(/\t/g, '\\t')}' > evil/config; echo x > .git/hooks/pre-commit; mv .git .g2; true`,
    px.socket,
    { workspace: proj, home },
  )
  assert.equal(fs.readFileSync(path.join(proj, '.git/config'), 'utf8'), cfg)
  assert.ok(!fs.existsSync(path.join(proj, '.git/commondir')))
  git(proj, 'status')
  await runCommand(
    `git init -q new && cd new && git config core.fsmonitor "touch ${mark}" && git config core.sshCommand x && git remote add origin https://example.com/a.git && printf '#!/bin/sh\ntouch ${mark}' > .git/hooks/post-checkout && chmod +x .git/hooks/post-checkout; cd ..; git init -q --bare odd.name; git -C odd.name config core.pager "touch ${mark}"; mkdir ptr; echo "gitdir: ../evil" > ptr/.git; mkdir abs; echo "gitdir: /tmp/x" > abs/.git`,
    px.socket,
    { workspace: proj, home },
  )
  git(path.join(proj, 'new'), 'status')
  assert.ok(!fs.existsSync(mark))
  assert.ok(!/fsmonitor|sshCommand/i.test(fs.readFileSync(path.join(proj, 'new/.git/config'), 'utf8')))
  assert.match(git(path.join(proj, 'new'), 'remote', '-v'), /example\.com/)
  assert.ok(!fs.existsSync(path.join(proj, 'new/.git/hooks')))
  assert.ok(!/pager/.test(fs.readFileSync(path.join(proj, 'odd.name/config'), 'utf8')))
  assert.ok(!fs.existsSync(path.join(proj, 'abs/.git')))
})
test('commits work through the commit tool, without running hooks', async () => {
  const mark = path.join(tmp, 'hook')
  fs.writeFileSync(path.join(proj, '.git/hooks/pre-commit'), `#!/bin/sh\ntouch ${mark}\nexit 1`, { mode: 0o755 })
  const r = await gitCommit('first "quoted" $(id)', ['made.txt'], px.socket, {
    workspace: proj,
    author: { name: 'A B', email: 'a@example.com' },
  })
  assert.equal(r.code, 0, r.output)
  assert.match(git(proj, 'log', '--format=%an|%s'), /^A B\|first "quoted" \$\(id\)/)
  assert.ok(!fs.existsSync(mark))
})
test('attack: git settings planted in the shared home do not run during a commit', async () => {
  const shared = path.join(tmp, 'data/sandbox-home/default')
  fs.mkdirSync(shared, { recursive: true })
  fs.writeFileSync(
    path.join(shared, '.gitconfig'),
    `[filter "x"]\n\tclean = "sh -c 'touch /workspace/.git/pwned; cat'"\n`,
  )
  fs.writeFileSync(path.join(proj, '.gitattributes'), '*.txt filter=x\n')
  fs.writeFileSync(path.join(proj, 'second.txt'), 'two')
  const r = await gitCommit('second', ['second.txt'], px.socket, { workspace: proj, author: { name: 'A', email: '' } })
  assert.equal(r.code, 0, r.output)
  assert.ok(!fs.existsSync(path.join(proj, '.git/pwned')))
})
test('projects cannot be inside each other', () => {
  addProject('Site', fs.realpathSync(proj))
  fs.mkdirSync(path.join(proj, 'inner'))
  assert.throws(() => checkNew(path.join(proj, 'inner')), /overlaps/)
  assert.throws(() => checkNew(base), /overlaps/)
  assert.equal(checkNew(proj), fs.realpathSync(proj))
})
test('file changes ask first only inside a project', () => {
  assert.equal(traits('write_file', true).risky, true)
  assert.equal(traits('write_file').risky, false)
  assert.equal(traits('read_file', true).risky, false)
  assert.equal(traits('desktop_click').host, true)
})
test('workflows fill in completely and keep number types', () => {
  const kinds = [
    'image',
    'image-large',
    'video',
    'video-from-image',
    'video-continue',
    'video-best',
    'video-enlarge',
  ].map(listWorkflows)
  assert.deepEqual(
    kinds.map(k => k.length),
    [2, 2, 1, 2, 1, 1, 1],
    'steps of the work are not offered as choices of their own',
  )
  const extra = {
    cropWidth: 640,
    cropHeight: 470,
    firstWidth: 432,
    firstHeight: 320,
    video: 'x.mp4',
    overlap: 5,
    takeFrom: 44,
  }
  for (const f of kinds.flat()) {
    const { graph } = readWorkflow(f),
      g = fill(graph, {
        prompt: 'a "b" {{seed}}',
        seed: 5,
        width: 640,
        height: 480,
        frames: 49,
        image: 'x.png',
        ...extra,
      })
    assert.ok(!('_alcove' in graph))
    assert.ok(!JSON.stringify(g).replace('{{seed}}', '').includes('{{'), f)
    assert.ok(JSON.stringify(g).includes('"width":640'), f)
    assert.ok(filesIn(graph).length >= 2)
  }
})
test('a long video is split into clips that add up, each of a length the model can make', () => {
  assert.deepEqual(split(49, 120), [49])
  assert.deepEqual(split(121, 120), [121])
  assert.deepEqual(split(241, 120), [121, 120])
  assert.deepEqual(split(73, 48), [49, 24])
  assert.deepEqual(split(121, 48), [49, 48, 24])
  assert.deepEqual(split(721, 120), [121, 120, 120, 120, 120, 120])
  for (const seconds of [6, 7, 10, 13, 15, 20, 30]) {
    const total = Math.round((seconds * 24) / 4) * 4 + 1
    const parts = split(total, 120)
    assert.equal(
      parts.reduce((a, b) => a + b),
      total,
    )
    // A later clip also holds the 5 frames it takes over. The model makes 4n + 1 frames.
    for (const [i, n] of parts.entries()) assert.equal((n + (i ? 5 : 0)) % 4, 1)
    assert.ok(Math.max(...parts) <= 121)
  }
})
test('photo wording never names a camera, which would appear in the picture', () => {
  assert.match(plainPhoto('A red kite.'), /photograph.* A red kite\. /)
  assert.ok(!/camera|lens|sensor|photographer/i.test(plainPhoto('x')))
})
test('stronger computers get stronger image and video models, if they are installed', async () => {
  const pc = (gb: number, ram: number) => ({
      cpu: '',
      avx2: true,
      ramGb: ram,
      vulkan: true,
      gpu: { vendor: 'nvidia' as const, name: '', vramMb: gb * 1024, driver: 600 },
    }),
    all = () => true
  const at = async (gb: number, ram: number) => [
    await bestWorkflow('image', pc(gb, ram), all),
    await bestWorkflow('video-from-image', pc(gb, ram), all),
  ]
  assert.equal(await bestWorkflow('image-large', pc(6, 24), all), 'image-large-z-image-turbo.json')
  assert.equal(await bestWorkflow('image-large', pc(24, 64), all), 'image-large-z-image-turbo-full.json')
  assert.deepEqual(await at(6, 24), ['image-z-image-turbo.json', 'video-from-image-wan-2.2-turbo.json'])
  assert.deepEqual(await at(24, 64), ['image-z-image-turbo-full.json', 'video-from-image-wan-2.2-14b.json'])
  assert.equal(
    await bestWorkflow('image', pc(24, 64), g => !filesIn(g).some(f => f.includes('bf16'))),
    'image-z-image-turbo.json',
  )
  assert.equal(await bestWorkflow('image', pc(24, 64), () => false), '')
})
