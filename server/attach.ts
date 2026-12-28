// Files that connected tools give back: pictures, sound, videos and 3D models, on their own, inside text or as links.
import path from 'node:path'
import { saveFile } from './media.ts'
import { guardedGet } from './net.ts'

const TYPES: Record<string, string> = {
  glb: 'model/gltf-binary',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  flac: 'audio/flac',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  mp4: 'video/mp4',
  webm: 'video/webm',
}
const FILES = 3,
  LARGEST = 200_000_000
const endOf = (u: URL) => path.extname(u.pathname).slice(1).toLowerCase()

/** What a file is, judged by how it begins. Services often only say "octet-stream". */
export function sniff(d: Buffer): string {
  const at = (i: number, s: string) => d.toString('latin1', i, i + s.length) === s
  if (at(0, '\x89PNG')) return 'image/png'
  if (at(0, '\xff\xd8\xff')) return 'image/jpeg'
  if (at(0, 'GIF8')) return 'image/gif'
  if (at(0, 'RIFF')) return at(8, 'WEBP') ? 'image/webp' : at(8, 'WAVE') ? 'audio/wav' : ''
  if (at(0, 'glTF')) return 'model/gltf-binary'
  if (at(0, 'OggS')) return 'audio/ogg'
  if (at(0, 'fLaC')) return 'audio/flac'
  if (at(0, '\x1a\x45\xdf\xa3')) return 'video/webm'
  if (at(4, 'ftyp') && !/^(avi|hei|mif)/.test(d.toString('latin1', 8, 11)))
    return at(8, 'M4A') ? 'audio/mp4' : 'video/mp4'
  if (at(0, 'ID3') || (d[0] === 0xff && (d[1] & 0xe6) === 0xe2)) return 'audio/mpeg'
  return ''
}
export const essence = (type: string) => type.split(';')[0].trim().toLowerCase()
export const keep = (data: Buffer, type: string) =>
  saveFile(data, sniff(data) || essence(type) || 'application/octet-stream')

/** Some services put a finished picture or sound inside their JSON. It becomes a file, so the model is not fed its letters. */
export function filesInside(text: string): { text: string; media: string[] } {
  const media: string[] = []
  let out = '',
    from = 0
  // Goes from quote to quote, because one search pattern gives up on strings of several megabytes.
  for (let a = text.indexOf('"'), b; a >= 0 && (b = text.indexOf('"', a + 1)) > 0; a = b) {
    if (b - a < 1000) continue
    const letters = text
      .slice(a + 1, b)
      .replace(/^data:[^,]{1,100};base64,/, '')
      .replaceAll('\\/', '/')
    if (/[^\w+/=-]/.test(letters)) continue
    const data = Buffer.from(letters, 'base64')
    let shown = `[${data.length} bytes of encoded data left out]`
    try {
      const type = sniff(data)
      if (type && media.length < FILES) media.push((shown = keep(data, type)))
    } catch {
      /* a kind that can't be shown */
    }
    out += `${text.slice(from, a)}"${shown}"`
    from = b + 1
  }
  return { text: out + text.slice(from), media }
}

/** What a tool answered: its words, its files, and links the service itself gives for a file. */
export type Answer = { text: string; media: string[]; links: string[] }
/** The value itself, when it is nothing but a link to a file that can be shown. */
export function fileLink(v: unknown): string[] {
  const url = typeof v === 'string' && /^https:\/\/\S+$/i.test(v) && URL.parse(v)
  return url && endOf(url) in TYPES ? [url.href] : []
}
/**
 * Links to files in a JSON answer. Links inside sentences are left alone: those are often the words of a stranger, such
 * as a mail, who would learn when and from where it was read.
 */
export function linksIn(text: string): string[] {
  const links: string[] = []
  if (text.length < 2_000_000)
    try {
      JSON.parse(text, (_name, v) => {
        links.push(...fileLink(v))
        return v
      })
    } catch {
      /* it is no JSON */
    }
  return links.slice(0, MANY + 1)
}

/** More links than this are a list, such as search results, and not what the tool made. */
const MANY = 10
/** Gets files behind links. They come from outside: only public addresses are opened, and nothing of the user's goes along. */
export async function filesLinked(links: string[], signal: AbortSignal) {
  const all = [...new Set(links)]
  const media: string[] = [],
    notes: string[] = []
  for (const href of all.length > MANY ? [] : all.slice(0, FILES)) {
    const url = new URL(href)
    try {
      const r = await guardedGet(href, { signal, file: LARGEST })
      if (r.status !== 200) throw new Error(`status ${r.status}`)
      if (/^(text|application\/json)/.test(r.type)) throw new Error('it is a page, not a file')
      media.push(keep(r.body, TYPES[endOf(url)] ?? r.type))
    } catch (e) {
      signal.throwIfAborted()
      notes.push(`[${url.host}${url.pathname.slice(-60)} could not be fetched: ${(e as Error).message}]`)
    }
  }
  return { media, notes }
}
