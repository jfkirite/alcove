// The models on this computer as files that take space: how much, what needs them, and deleting them. Only files that
// were found here can be deleted. A name from outside is never used as a path, and links out of the folder are not followed.
import fs from 'node:fs'
import path from 'node:path'
import { runs } from './agent.ts'
import { modelsDir, settings } from './config.ts'
import { autoModels, engineState, letGo, listModels, unloadComfy, type LocalModel } from './engine.ts'
import { arriving, dropDownloads } from './hub.ts'
import { bestWorkflow, filesIn, listWorkflows, making, readWorkflow } from './media.ts'
import { PICKS } from './setup.ts'
import { comfyFolder } from './system.ts'

/** Something that can be deleted. The paths start at the models folder. */
type Thing = {
  id: string
  name: string
  kind: 'chat' | 'image' | 'video' | 'part'
  /** What makes it this model, and what it needs besides. Other models can need the second kind too. */
  main: string[]
  more: string[]
  /** Every file is here. */
  whole: boolean
}
const { dirname, basename } = path
const C = fs.constants

/** The model files here, each with its size and the space that is free without it. */
function filesHere() {
  const root = modelsDir()
  const out = new Map<string, { size: number; frees: number }>()
  const walk = (dir: string, only?: string[]) => {
    for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const at = path.join(dir, e.name)
      if (only && !only.includes(e.name)) continue
      if (e.isDirectory()) walk(at)
      else if (/\.(gguf|safetensors|part)$/i.test(e.name)) {
        const own = fs.lstatSync(path.join(root, at)),
          size = fs.statSync(path.join(root, at), { throwIfNoEntry: false })?.size ?? 0
        // Deleting a link, or one of two names of the same file, frees nothing.
        out.set(at, { size, frees: own.isFile() && own.nlink === 1 ? size : 0 })
      }
    }
  }
  if (fs.existsSync(root)) walk('', ['chat', 'comfy'])
  return out
}
/** The name a file has once its download is finished. */
const finished = (f: string) => f.replace(/\.[0-9a-f]{12}\.part$/, '')
const KINDS = ['image', 'image-large', 'video', 'video-from-image', 'video-continue', 'video-best', 'video-enlarge']
const suggested = PICKS.filter(p => p.kind !== 'chat')
type Pick = (typeof PICKS)[number]
const isPart = (p: Pick, f: string) =>
  p.files.some(([, re, kind]) => dirname(f) === `comfy/${kind}` && re.test(`${kind}/${basename(finished(f))}`))

function look() {
  const here = filesHere(),
    names = [...here.keys()],
    coming = arriving()
  const chat = listModels().map((m): Thing => {
    const file = path.join('chat', m.id),
      beside = names.filter(f => dirname(f) === dirname(file)),
      [end = ''] = /-of-\d{5}\.gguf$/.exec(file) ?? []
    // Large models come in several files, whose names differ only in the number before the end.
    const start = file.slice(0, -end.length - 5)
    const all = end ? beside.filter(f => f.startsWith(start) && f.endsWith(end) && f.length === file.length) : [file]
    return {
      id: m.id,
      name: m.name,
      kind: 'chat',
      main: all.length ? all : [file],
      more: beside.filter(f => /^mmproj/i.test(basename(f))),
      whole: true,
    }
  })
  // A file that two models can use says nothing about which of them was here.
  const only = (p: Pick, f: string) => !suggested.some(o => o !== p && isPart(o, f))
  const media = suggested.flatMap((p): Thing[] => {
    const files = names.filter(f => isPart(p, f)),
      main = files.filter(f => f.startsWith('comfy/diffusion_models/')),
      whole = p.files.every(([, re, kind]) => files.some(f => re.test(`${kind}/${basename(f)}`)))
    const kind = p.kind as 'image' | 'video'
    return whole || [...files, ...coming.filter(f => isPart(p, f))].some(f => only(p, f))
      ? [{ id: p.id, name: p.name, kind, main, more: files.filter(f => !main.includes(f)), whole }]
      : []
  })
  const comfy = comfyFolder()
  const elsewhere = (f: string) => !!comfy && fs.existsSync(path.join(comfy, 'models', f))
  /** Workflows that the user made, with files of their own or a mixture. One that can't be read needs nothing. */
  const own = KINDS.flatMap(listWorkflows)
    .flatMap(f => {
      try {
        return [{ name: `the workflow ${f.replace('.json', '')}`, files: filesIn(readWorkflow(f).graph) }]
      } catch {
        return []
      }
    })
    .filter(w => w.files.every(f => here.has(`comfy/${f}`) || elsewhere(f)))
    .map(w => ({ ...w, files: w.files.map(f => `comfy/${f}`) }))
    .filter(w => !suggested.some(p => w.files.every(f => isPart(p, f))))
  // A model that is not complete counts too. Its download can still be going, or be finished later.
  const needs = [...chat, ...media].map(t => ({ id: t.id, name: t.name, files: [...t.main, ...t.more] }))
  /** What still needs a file when this is gone. That file then stays. */
  const others = (t: Thing) => (f: string) =>
    [...needs.filter(n => n.id !== t.id), ...own].filter(
      n => n.files.includes(f) && !n.files.some(x => t.main.includes(x)),
    )
  const goes = (t: Thing) => [...t.main, ...t.more.filter(f => !others(t)(f).length)]

  const taken = [...chat, ...media].flatMap(t => [...t.main, ...t.more])
  const parts = names
    .filter(f => !taken.includes(f) && !coming.some(c => same(f, c)))
    .map((f): Thing => ({
      id: `part:${f}`,
      name: basename(finished(f)),
      kind: 'part',
      main: [f],
      more: [],
      whole: finished(f) === f,
    }))
  // Half of a picture model whose other files belong to a whole one is nothing to delete.
  const things = [...chat, ...media, ...parts].filter(t => t.whole || goes(t).length)
  return { here, things, goes, others, own, elsewhere }
}
/** Whether a download writes to this file. It has a longer name until it is finished, or when the name was taken. */
const same = (f: string, coming: string) => dirname(f) === dirname(coming) && basename(f).includes(basename(coming))

/** Why something can't be deleted now, or nothing. */
function blocked(t: Thing, here: Map<string, unknown>): string {
  if (!t.main.every(f => here.has(f)))
    return 'This model is in another folder that is only linked here. Alcove deletes nothing there.'
  const pick = suggested.find(p => p.id === t.id)
  const loads = arriving().some(c =>
    t.kind === 'chat' ? dirname(c) === dirname(t.main[0]) : pick ? isPart(pick, c) : same(t.main[0], c),
  )
  if (loads) return 'Files of this model are still being downloaded. Stop the download first.'
  if (t.kind === 'chat' && [...runs.values()].some(r => !r.ended && r.model === t.id)) return ANSWERS
  if (t.kind !== 'chat' && making) return 'A picture or video is being made now. Stop it or wait until it is done.'
  return ''
}
const ANSWERS = 'This model is writing an answer now. Stop it or wait until it is done.'

/** What the user notices when a language model is gone. */
async function withoutModel(id: string): Promise<string[]> {
  const all = listModels(),
    rest = all.filter(m => m.id !== id)
  if (!rest.length) return ['Chat, code and agents have no model on this computer any more.']
  const used = async (list: LocalModel[]) => {
    const auto = await autoModels(list),
      own = (picked: string, usual: string) => list.find(m => m.id === picked)?.id ?? usual
    return { chat: own(settings().chatModel, auto.chat), work: own(settings().codeModel, auto.work) }
  }
  const name = (m: string) => rest.find(x => x.id === m)?.name
  const [was, will] = [await used(all), await used(rest)]
  const [chat, work] = [was.chat === id, was.work === id]
  return [
    chat && work && will.chat === will.work ? `Chat, code and agents use ${name(will.chat)} instead.` : '',
    chat && !(work && will.chat === will.work) ? `Chat uses ${name(will.chat)} instead.` : '',
    work && !(chat && will.chat === will.work) ? `Code and agents use ${name(will.work)} instead.` : '',
    all.some(m => m.vision) && !rest.some(m => m.vision) ? 'No model on this computer can see pictures any more.' : '',
  ].filter(Boolean)
}
/** What the user notices when these files for pictures and videos are gone. */
async function withoutFiles(gone: string[], { here, elsewhere, own }: ReturnType<typeof look>): Promise<string[]> {
  const best = async (left: (f: string) => boolean) => {
    const files = await Promise.all(KINDS.map(k => bestWorkflow(k, undefined, g => filesIn(g).every(left))))
    const w = Object.fromEntries(KINDS.map((k, i) => [k, files[i]]))
    return { ...w, words: w.video || (w.image && w['video-from-image']) } as Record<string, string>
  }
  const was = await best(f => here.has(`comfy/${f}`) || elsewhere(f)),
    will = await best(f => (here.has(`comfy/${f}`) && !gone.includes(`comfy/${f}`)) || elsewhere(f))
  const lost = (k: string) => !!was[k] && !will[k]
  const madeWith = (w: string) => {
    const files = filesIn(readWorkflow(w).graph)
    return suggested.find(p => files.every(f => isPart(p, `comfy/${f}`)))?.name ?? w.replace('.json', '')
  }
  const other = (k: string) => (was[k] && will[k] && was[k] !== will[k] ? madeWith(will[k]) : '')
  const films = will.words || will['video-from-image']
  const said = [
    lost('image') ? "You can't make pictures any more." : '',
    other('image') ? `Pictures are made with ${other('image')} instead.` : '',
    !films && (was.words || was['video-from-image']) ? "You can't make videos any more." : '',
    films && lost('words') ? 'Videos can only be made from your own pictures.' : '',
    will.words && lost('image') && was['video-from-image'] ? 'Videos follow your words less closely.' : '',
    films && other('video-from-image') ? `Videos are made with ${other('video-from-image')} instead.` : '',
    films && lost('video-continue') ? 'Videos can be at most 5 seconds long.' : '',
    films && lost('video-best') ? 'Best quality for videos stops working.' : '',
    will['video-best'] && lost('video-enlarge') ? 'Best quality videos stay smaller than 1920 x 1080.' : '',
  ].filter(Boolean)
  const broken = own.filter(w => w.files.some(f => gone.includes(f)))
  return [...said, ...broken.map(w => `${w.name.replace('the', 'The')} stops working.`)]
}

export async function listStored() {
  const all = look(),
    { here, things, goes, others } = all
  const sum = (files: string[], what: 'size' | 'frees') => files.reduce((n, f) => n + (here.get(f)?.[what] ?? 0), 0)
  return Promise.all(
    things.map(async t => {
      const gone = goes(t),
        stays = t.more.filter(f => !gone.includes(f))
      return {
        ...{ id: t.id, name: t.name, kind: t.kind, whole: t.whole },
        size: sum([...t.main, ...t.more], 'size'),
        frees: sum(gone, 'frees'),
        /** The size of what stays, and what still needs it. */
        stays: sum(stays, 'size'),
        neededBy: [...new Set(stays.flatMap(f => others(t)(f).map(n => n.name)))],
        stops: await (t.kind === 'chat' ? withoutModel(t.id) : withoutFiles(gone, all)).catch(() => [
          'Alcove could not find out what stops working.',
        ]),
        /** Setup offers it again. */
        inSetup: PICKS.some(p => p.id === t.id || (t.kind === 'chat' && p.files[0][1].test(basename(t.id)))),
        blocked: blocked(t, here),
      }
    }),
  )
}

export async function deleteModel(id: string) {
  const find = () => {
    const all = look(),
      t = all.things.find(x => x.id === id)
    if (!t) throw new Error('That model is not here any more.')
    const why = blocked(t, all.here)
    if (why) throw new Error(why)
    return { t, files: all.goes(t) }
  }
  const { t } = find()
  // A program that has the file open would keep its space taken.
  if (t.kind === 'chat') {
    if (!(await letGo(id))) throw new Error(ANSWERS)
  } else if (t.main.concat(t.more).some(f => f.startsWith('comfy/'))) await unloadComfy()
  // Looked up again, because it can have changed while the model was unloaded. From here on nothing waits.
  const { files } = find()
  if (engineState().loaded === id) throw new Error(ANSWERS)
  for (const f of files) remove(f)
  dropDownloads(files)
}
/** Deletes one file, but only in the folder where it was found: the open folder itself is asked where it is. */
function remove(file: string) {
  const root = fs.realpathSync(modelsDir()),
    dir = path.join(root, dirname(file))
  const fd = fs.openSync(dir, C.O_RDONLY | C.O_DIRECTORY)
  try {
    if (fs.readlinkSync(`/proc/self/fd/${fd}`) !== dir) throw new Error('it is in another place now')
    fs.unlinkSync(`/proc/self/fd/${fd}/${basename(file)}`)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
      throw new Error(`${basename(file)} could not be deleted: ${(e as Error).message}`)
  } finally {
    fs.closeSync(fd)
  }
  // The folder of a language model goes with its last file. This does nothing to a folder that is not empty.
  if (dirname(dirname(file)) === 'chat')
    try {
      fs.rmdirSync(dir)
    } catch {
      /* something else is still in there */
    }
}
