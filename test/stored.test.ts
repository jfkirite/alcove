// Deleting models: what is shared stays until its last user goes, and nothing outside the models folder is ever touched.
import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const home = (process.env.ALCOVE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'alcove-stored-')))
after(() => fs.rmSync(home, { recursive: true, force: true }))
const models = path.join(home, 'models'),
  outside = path.join(home, 'outside')
const { saveSettings } = await import('../server/config.ts')
const { runs, send } = await import('../server/agent.ts')
const { createChat } = await import('../server/db.ts')
const { complete, engineState, letGo, listModels, unloadAll } = await import('../server/engine.ts')
const { listDownloads, startDownload, stopDownload } = await import('../server/hub.ts')
const { filesIn, generate, readWorkflow } = await import('../server/media.ts')
const { PICKS } = await import('../server/setup.ts')
const { deleteModel, listStored } = await import('../server/stored.ts')

const MB = 1_000_000
/** Files that have a size but take no room. */
const put = (f: string, mb = 1, root = models) => {
  fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true })
  fs.closeSync(fs.openSync(path.join(root, f), 'w'))
  fs.truncateSync(path.join(root, f), mb * MB)
}
/** What is there, without going through links. */
const left = (dir = models): string[] =>
  fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap(e => (e.isDirectory() ? left(path.join(dir, e.name)).map(f => `${e.name}/${f}`) : [e.name]))
    .sort()
const SWIFT = 'chat/OS-Software__Swift-Qwen4-35B-A3B-Uncensored-Heretic-GGUF/Swift-35B-A3B'
const LIGHT = 'chat/HauhauCS__Qwen3.5-4B-Uncensored-HauhauCS-Aggressive'
const IMAGE = {
  small: ['diffusion_models/z_image_turbo_int8_convrot', 'text_encoders/qwen_3_4b_fp4_mixed', 'vae/ae'],
  full: ['diffusion_models/z_image_turbo_bf16', 'text_encoders/qwen_3_4b', 'vae/ae'],
}
const VIDEO = {
  small: [
    'diffusion_models/wan2.2_ti2v_5B_fp16',
    'text_encoders/umt5_xxl_int8_convrot',
    'vae/wan2.2_vae',
    'loras/Wan22_TI2V_5B_Turbo_lora_rank_64_fp16',
  ],
  large: [
    'diffusion_models/wan2.2_i2v_high_noise_14B_fp8_scaled',
    'diffusion_models/wan2.2_i2v_low_noise_14B_fp8_scaled',
    'loras/wan2.2_i2v_lightx2v_4steps_lora_v1_high_noise',
    'loras/wan2.2_i2v_lightx2v_4steps_lora_v1_low_noise',
    'text_encoders/umt5_xxl_int8_convrot',
    'vae/wan_2.1_vae',
  ],
}
const comfy = (list: string[], mb = 10) => {
  for (const f of list) put(`comfy/${f}.safetensors`, mb)
}
const get = async (name: string | RegExp) => {
  const all = await listStored(),
    m = all.find(x => (typeof name === 'string' ? x.id === name : name.test(x.name)))
  assert.ok(m, `${name} in ${all.map(x => x.id)}`)
  return m
}
const text = async (id: string) => (await get(id)).stops.join(' ')
beforeEach(() => {
  for (const d of [models, outside]) fs.rmSync(d, { recursive: true, force: true })
  put('chat/keep.txt')
  put('secret.gguf', 1, outside)
})

test('the names here are the ones the workflows ask for', () => {
  const small = filesIn(readWorkflow('image-z-image-turbo.json').graph).map(f => f.replace('.safetensors', ''))
  assert.deepEqual([...new Set(small)].sort(), [...IMAGE.small].sort())
})
test('a language model goes with all of its files, and what it shares goes with the last one', async () => {
  for (const [name, mb] of [
    ['GSQ-RCO-IQ3_XXS', 40],
    ['UD-Q4_K_XL', 60],
  ] as const)
    for (const n of [1, 2]) put(`${SWIFT}-${name}-0000${n}-of-00002.gguf`, mb)
  put(`${path.dirname(SWIFT)}/mmproj-BF16.gguf`, 5)
  put(`${LIGHT}/Qwen3.5-4B-Uncensored-Q4_K_M.gguf`, 20)
  const [light, first, second] = [await get(/4B/), await get(/IQ3/), await get(/UD/)]
  assert.deepEqual([first.size, first.frees, first.stays], [85 * MB, 80 * MB, 5 * MB])
  assert.deepEqual(first.neededBy, [second.name])
  assert.equal(first.inSetup && second.inSetup && light.inSetup, true)
  assert.match(light.stops.join(' '), /^Chat uses Swift.* instead\.$/)
  await deleteModel(first.id)
  assert.deepEqual(
    listModels()
      .map(m => m.id)
      .sort(),
    [light.id, second.id].sort(),
  )
  const last = await get(second.id)
  assert.deepEqual([last.frees, last.stays, last.neededBy], [125 * MB, 0, []])
  assert.match(last.stops.join(' '), /^Code and agents use Qwen.* instead\. No model on this computer can see pictures/)
  await deleteModel(second.id)
  assert.deepEqual(left(), [`${LIGHT}/Qwen3.5-4B-Uncensored-Q4_K_M.gguf`, 'chat/keep.txt'])
  assert.ok(!fs.existsSync(path.join(models, path.dirname(SWIFT))), 'its empty folder is gone')
  assert.match(await text(light.id), /^Chat, code and agents have no model/)
  await deleteModel(light.id)
  assert.deepEqual(left(), ['chat/keep.txt'], 'other files are left alone')
})
test('the model that the user picked counts, not the automatic one', async () => {
  for (const n of ['A-1B', 'B-2B', 'C-3B']) put(`chat/${n}.gguf`)
  saveSettings({ chatModel: 'B-2B.gguf', codeModel: 'B-2B.gguf' })
  assert.match(await text('B-2B.gguf'), /^Chat, code and agents use \S+ instead\.$|^Chat uses .* Code and agents use /)
  assert.deepEqual((await get('A-1B.gguf')).stops, [])
  await deleteModel('B-2B.gguf')
  saveSettings({ chatModel: '', codeModel: '' })
  assert.equal(listModels().length, 2)
})
test('picture models share a file, which stays until the last of them is deleted', async () => {
  comfy([...IMAGE.small, ...IMAGE.full])
  const small = await get('image')
  assert.deepEqual([small.size, small.frees, small.stays], [30 * MB, 20 * MB, 10 * MB])
  assert.deepEqual(small.neededBy, ['Z-Image Turbo, full quality'])
  assert.ok(!/can't make pictures/.test(small.stops.join()))
  await deleteModel('image')
  assert.deepEqual(left(path.join(models, 'comfy')), [...IMAGE.full].map(f => `${f}.safetensors`).sort())
  assert.match(await text('image-full'), /^You can't make pictures any more\.$/)
  await deleteModel('image-full')
  assert.deepEqual(left(path.join(models, 'comfy')), [])
  assert.deepEqual(await listStored(), [])
})
test('says what stops: length, quality, and videos that begin with a picture', async () => {
  comfy([...IMAGE.small, ...VIDEO.small, ...VIDEO.large])
  comfy(['diffusion_models/seedvr2_3b_int8_convrot', 'vae/seedvr2_ema_vae_fp16'])
  assert.match(await text('enlarge'), /stay smaller than 1920 x 1080/)
  assert.match(await text('image'), /can't make pictures.*follow your words less closely/)
  const video = await get('video')
  assert.deepEqual(video.neededBy, ['Wan 2.2 14B'])
  assert.match(video.stops.join(' '), /at most 5 seconds long.*Best quality for videos stops/)
  await deleteModel('video')
  assert.ok(left().includes('comfy/text_encoders/umt5_xxl_int8_convrot.safetensors'))
  await deleteModel('image')
  assert.match(await text('video-14b'), /^You can't make videos any more\.$/)
  await deleteModel('video-14b')
  assert.deepEqual(left(path.join(models, 'comfy')), [
    'diffusion_models/seedvr2_3b_int8_convrot.safetensors',
    'vae/seedvr2_ema_vae_fp16.safetensors',
  ])
})
test('half of a model, unfinished downloads and other parts can be deleted too', async () => {
  comfy(IMAGE.small.slice(1))
  put(`comfy/diffusion_models/z_image_turbo_int8_convrot.safetensors.0123456789ab.part`, 7)
  put('comfy/loras/mine.safetensors', 3)
  put('chat/a__B/half.gguf.0123456789ab.part', 9)
  put('chat/a__B/big-00001-of-00002.gguf', 4)
  const image = await get('image')
  assert.deepEqual([image.whole, image.frees], [false, 27 * MB])
  assert.ok(!(await listStored()).some(x => x.id === 'image-full'), 'a file they share does not make a second one')
  assert.deepEqual(
    (await listStored())
      .filter(x => x.kind === 'part')
      .map(x => [x.name, x.whole, x.frees / MB])
      .sort(),
    [
      ['big-00001-of-00002.gguf', true, 4],
      ['half.gguf', false, 9],
      ['mine.safetensors', true, 3],
    ],
  )
  for (const m of await listStored()) await deleteModel(m.id)
  assert.deepEqual(left(), ['chat/keep.txt'])
})
test("the user's own workflow keeps what it needs, and is named when it can't work any more", async () => {
  comfy([...IMAGE.small, 'diffusion_models/mine'])
  fs.mkdirSync(path.join(home, 'workflows'), { recursive: true })
  const node = (class_type: string, inputs: object) => ({ class_type, inputs })
  const graph = {
    1: node('UNETLoader', { unet_name: 'mine.safetensors' }),
    2: node('VAELoader', { vae_name: 'ae.safetensors' }),
  }
  const file = path.join(home, 'workflows/image-mine.json')
  fs.writeFileSync(file, JSON.stringify(graph))
  try {
    const image = await get('image')
    assert.deepEqual([image.stays, image.neededBy], [10 * MB, ['the workflow image-mine']])
    await deleteModel('image')
    assert.ok(left().includes('comfy/vae/ae.safetensors'))
    const mine = await get(/^mine/)
    assert.match(mine.stops.join(' '), /The workflow image-mine stops working/)
    await deleteModel(mine.id)
    fs.writeFileSync(file, '{ not finished')
    await deleteModel((await get(/^ae/)).id) // a damaged one holds nothing up
  } finally {
    fs.rmSync(file)
  }
})
test('attack: links lead nowhere, and nothing outside is deleted', async () => {
  fs.mkdirSync(path.join(models, 'comfy/vae'), { recursive: true })
  fs.symlinkSync(outside, path.join(models, 'chat/linked'))
  fs.symlinkSync(path.join(outside, 'secret.gguf'), path.join(models, 'chat/link.gguf'))
  fs.symlinkSync(outside, path.join(models, 'comfy/loras'))
  put('chat/real.gguf')
  fs.linkSync(path.join(models, 'chat/real.gguf'), path.join(models, 'chat/twin.gguf'))
  for (const n of [1, 2]) put(`big-0000${n}-of-00002.gguf`, 1, outside)
  const away = await get('linked/secret.gguf')
  assert.match(away.blocked, /another folder/)
  await assert.rejects(deleteModel('linked/big-00001-of-00002.gguf'), /deletes nothing there/)
  await assert.rejects(deleteModel(away.id), /deletes nothing there/)
  assert.deepEqual([(await get('link.gguf')).frees, (await get('twin.gguf')).frees], [0, 0], 'these free nothing')
  await deleteModel('link.gguf')
  await deleteModel('twin.gguf')
  assert.deepEqual(left(outside), ['big-00001-of-00002.gguf', 'big-00002-of-00002.gguf', 'secret.gguf'])
  assert.deepEqual(left(), ['chat/keep.txt', 'chat/linked', 'chat/real.gguf', 'comfy/loras'])
  // The whole folder for language models can be a link as well.
  fs.renameSync(path.join(models, 'chat'), path.join(outside, 'chat'))
  fs.symlinkSync(path.join(outside, 'chat'), path.join(models, 'chat'))
  await assert.rejects(deleteModel('real.gguf'), /another folder/)
  assert.ok(fs.existsSync(path.join(outside, 'chat/real.gguf')))
})
test('attack: only names from the list are accepted, never a path', async () => {
  put('chat/real.gguf')
  const before = [left(), left(outside)]
  for (const id of [
    '../outside/secret.gguf',
    path.join(outside, 'secret.gguf'),
    'part:../outside/secret.gguf',
    'part:chat/real.gguf',
    'part:chat/keep.txt',
    'chat/real.gguf',
    'chat',
    '',
    '.',
    '__proto__',
    'image',
  ])
    await assert.rejects(deleteModel(id), /not here any more/, id)
  assert.deepEqual([left(), left(outside)], before)
})
test('a file that can not be deleted is named, and the rest stays usable', async t => {
  if (process.getuid?.() === 0) return t.skip('the administrator may delete everything')
  put('chat/locked/a.gguf')
  fs.chmodSync(path.join(models, 'chat/locked'), 0o500)
  await assert.rejects(deleteModel('locked/a.gguf'), /a\.gguf could not be deleted/)
  fs.chmodSync(path.join(models, 'chat/locked'), 0o700)
  await deleteModel('locked/a.gguf')
  assert.deepEqual(listModels(), [])
})

/** A stand-in for the engine. When it is ended, it notes whether its model was still there. */
const log = path.join(home, 'log')
const engine = path.join(home, 'engine.mjs')
fs.writeFileSync(
  engine,
  `#!${process.execPath}
import fs from 'node:fs'
import http from 'node:http'
const arg = n => process.argv[process.argv.indexOf(n) + 1]
process.on('SIGTERM', () => {
  fs.appendFileSync('${log}', fs.existsSync(arg('-m')) ? 'ended first\\n' : 'deleted first\\n')
  process.exit()
})
http.createServer((q, r) => {
  if (q.url === '/health') return r.end('ok')
  r.writeHead(200, { 'content-type': 'text/event-stream' })
  setTimeout(() => r.end('data: {"choices":[{"delta":{"content":"hi"}}]}\\n\\ndata: [DONE]\\n\\n'), 400)
}).listen(Number(arg('--port')), '127.0.0.1')
`,
  { mode: 0o755 },
)
const switches = { web: false }
const over = (run: ReturnType<typeof send>) =>
  new Promise<void>(ok => (run.ended ? ok() : run.subs.add(e => e.t === 'end' && ok())))
test('a model in use is refused, and one that only rests on the card is unloaded first', async () => {
  saveSettings({ llamaServer: engine })
  for (const n of ['A-1B', 'B-2B']) put(`chat/${n}.gguf`)
  const run = send(createChat('chat', 'T'), [{ type: 'text', text: 'Hi' }], {
    ...{ mode: 'chat', model: 'A-1B.gguf', harness: 'alcove', switches },
  })
  assert.match((await get('A-1B.gguf')).blocked, /writing an answer/)
  await assert.rejects(deleteModel('A-1B.gguf'), /writing an answer/)
  await deleteModel('B-2B.gguf') // this one has nothing to do with it
  await over(run)
  assert.ok(run.parts.some(p => p.type === 'text' && p.text === 'hi'))
  assert.equal(engineState().loaded, 'A-1B.gguf')
  // Also when something other than a chat asks it, such as a connected program.
  const quiet = { say() {}, onText() {}, onThinking() {} }
  const asked = complete({
    ...{ model: 'A-1B.gguf', activity: 'chat', messages: [], signal: AbortSignal.timeout(9000) },
    ...quiet,
  })
  await assert.rejects(deleteModel('A-1B.gguf'), /writing an answer/)
  assert.equal(await letGo('A-1B.gguf'), false)
  await asked
  await deleteModel('A-1B.gguf')
  assert.equal(fs.readFileSync(log, 'utf8'), 'ended first\n')
  assert.equal(engineState().loaded, '')
  assert.deepEqual(listModels(), [])
  await unloadAll()
  assert.equal([...runs.values()].filter(r => !r.ended).length, 0)
})
test('while a picture is made, its model stays', async () => {
  comfy(IMAGE.small)
  const work = generate('image', { prompt: 'x' }, () => {}, new AbortController().signal)
  await assert.rejects(deleteModel('image'), /being made now/)
  await assert.rejects(work, /not set up yet/)
  await deleteModel('image')
  assert.deepEqual(left(), ['chat/keep.txt'])
})
test('files that are still arriving are left alone, and leave the list of downloads when deleted', async t => {
  t.mock.method(fs, 'statfsSync', () => ({ bavail: 1e9, bsize: 4096 }))
  const body = Buffer.alloc(100, 1),
    real = globalThis.fetch
  let go = () => {}
  const wait = new Promise<void>(ok => (go = ok))
  globalThis.fetch = (async (u: string) => {
    if (String(u).includes('/api/models/')) {
      const sha256 = createHash('sha256').update(body).digest('hex')
      const siblings = ['m.gguf', 'mmproj.gguf'].map(rfilename => ({ rfilename, size: 100, lfs: { sha256 } }))
      return Response.json({ sha: 'c', gated: false, siblings })
    }
    if (String(u).includes('mmproj')) await wait
    return new Response(body)
  }) as typeof fetch
  try {
    await startDownload('one/R', 'm.gguf', 'chat')
    await startDownload('one/R', 'mmproj.gguf', 'chat')
    while (listDownloads()[0].state !== 'ready') await new Promise(r => setTimeout(r, 5))
    await assert.rejects(deleteModel('one__R/m.gguf'), /still being downloaded/)
    stopDownload('one/R/mmproj.gguf')
    go()
    await deleteModel('one__R/m.gguf')
    assert.deepEqual(
      listDownloads().map(j => [j.file, j.state]),
      [['mmproj.gguf', 'stopped']],
    )
  } finally {
    globalThis.fetch = real
  }
})
test('a shared file stays for a model that is not all here yet', { timeout: 20_000 }, async t => {
  t.mock.method(fs, 'statfsSync', () => ({ bavail: 1e9, bsize: 4096 }))
  const body = Buffer.alloc(100, 1),
    real = globalThis.fetch,
    large = PICKS.find(p => p.id === 'video-14b')!,
    encoder = `comfy/${VIDEO.large[4]}.safetensors`
  let go = () => {}
  const wait = new Promise<void>(ok => (go = ok))
  globalThis.fetch = (async (u: string) => {
    if (!String(u).includes('/api/models/')) {
      await wait
      return new Response(body)
    }
    const sha256 = createHash('sha256').update(body).digest('hex')
    const names = VIDEO.large.map(f => `split_files/${f}.safetensors`)
    return Response.json({
      ...{ sha: 'c', gated: false },
      siblings: names.map(rfilename => ({ rfilename, size: 100, lfs: { sha256 } })),
    })
  }) as typeof fetch
  const jobs = () => listDownloads().filter(j => VIDEO.large.some(f => j.file.includes(f)))
  const until = async (state: string, n: number) => {
    while (jobs().filter(j => j.state === state).length < n) await new Promise(r => setTimeout(r, 5))
  }
  const check = async () => {
    const small = await get('video')
    assert.deepEqual([small.blocked, small.stays, small.neededBy], ['', 100, ['Wan 2.2 14B']])
    await deleteModel('video')
    assert.ok(left().includes(encoder))
    assert.ok(!left().some(f => /5B|wan2\.2_vae/.test(f)))
  }
  const small = () => {
    comfy(VIDEO.small)
    fs.writeFileSync(path.join(models, encoder), body)
  }
  try {
    small()
    // The file they share is here already, so it is only checked. All the others are still to come.
    const [first] = large.files.filter(([, re]) => re.test(encoder))
    for (const f of new Set([first, ...large.files])) await startDownload(...f)
    await until('ready', 1)
    await check()
    assert.match((await get('video-14b')).blocked, /still being downloaded/)
    go()
    await until('ready', large.files.length)
    assert.equal((await get('video-14b')).whole, true)
    // Now only the last file is missing, and nothing is going on.
    fs.rmSync(path.join(models, `comfy/${VIDEO.large[5]}.safetensors`))
    small()
    await check()
    const half = await get('video-14b')
    assert.deepEqual([half.whole, half.blocked, half.stays], [false, '', 0])
    await deleteModel('video-14b') // and with that one the shared file goes too
    assert.deepEqual(left(), ['chat/keep.txt'])
  } finally {
    globalThis.fetch = real
  }
})
