// Projects tie chats, files, commands and previews to one folder the user picked.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BASE, DATA, ROOT, settings, WORKSPACE } from './config.ts'
import { getProject, listProjects } from './db.ts'

const HOME = fs.realpathSync(os.homedir())
const PLACES = [HOME, '/mnt', '/media', '/run/media', '/srv']
export const under = (p: string, dir: string) => p === dir || p.startsWith(dir + path.sep)

/** Accepts a normal folder and refuses anything that would expose keys, sign-ins, settings or this app itself. */
export function checkFolder(input: string): string {
  if (!path.isAbsolute(input)) throw new Error('Choose a folder by its full path.')
  let p: string
  try {
    p = fs.realpathSync(input)
  } catch {
    throw new Error('That folder does not exist.')
  }
  if (!fs.statSync(p).isDirectory()) throw new Error('That is a file, not a folder.')
  if (PLACES.includes(p) || under(HOME, p) || !PLACES.some(d => under(p, d)))
    throw new Error(
      'Choose a folder inside your home folder or on another drive, not the whole home folder, a whole system or a system folder.',
    )
  if (under(p, HOME) && path.relative(HOME, p).split(path.sep)[0].startsWith('.'))
    throw new Error("Hidden folders in your home hold settings, keys and sign-ins, so they can't be projects.")
  if (under(p, ROOT) || under(p, BASE)) throw new Error("This app's own folder can't be a project.")
  if (under(ROOT, p) || under(BASE, p) || under(DATA, p))
    throw new Error('This folder contains the app itself. Choose a folder inside it, or make a new one.')
  try {
    fs.accessSync(p, fs.constants.R_OK | fs.constants.W_OK)
  } catch {
    throw new Error("You don't have permission to change that folder.")
  }
  return p
}
export function listFolders(input: string) {
  const p = fs.realpathSync(input || HOME)
  if (!PLACES.some(d => under(p, d))) throw new Error('Only your home folder and other drives can be browsed.')
  const folders = fs
    .readdirSync(p, { withFileTypes: true })
    .filter(e => e.isDirectory() && !e.name.startsWith('.'))
    .map(e => e.name)
    .sort((a, b) => a.localeCompare(b))
  let problem = ''
  try {
    checkFolder(p)
  } catch (e) {
    problem = (e as Error).message
  }
  return {
    path: p,
    parent: PLACES.includes(p) ? '' : path.dirname(p),
    folders,
    problem,
    places: PLACES.filter(d => fs.existsSync(d)),
  }
}
/** Programs that run outside the sandbox live in the place picked during setup, so agents may never get to it. */
function apart(p: string) {
  const files = settings().filesDir
  if (files && (under(p, files) || under(files, p)))
    throw new Error('This folder holds the engines and models of this app. Choose another one.')
}
/** Projects inside each other would let one agent swap out the other's folder. */
export function checkNew(input: string): string {
  const p = checkFolder(input)
  apart(p)
  const clash = listProjects().find(x => x.folder !== p && (under(p, x.folder) || under(x.folder, p)))
  if (clash)
    throw new Error(`This folder overlaps with the project "${clash.name}". Projects can't be inside each other.`)
  return p
}
const stamp = (f: string) => {
  const s = fs.statSync(f)
  return `${s.dev}:${s.ino}`
}
/** `full`: with Full access, where the folder is only where work starts and not where it ends. */
export type Place = { id: string; folder: string; home: string; name: string; stamp: string; full?: boolean }
export function samePlace(p: Place) {
  if (placeFor(p.id).stamp !== p.stamp)
    throw new Error('The project folder was replaced while the agent was working, so it stopped.')
}
/** Checked again on every use, in case the folder was moved or replaced by a link. */
export function placeFor(projectId: string): Place {
  const home = path.join(DATA, 'sandbox-home', /^[\w-]+$/.test(projectId) ? projectId : 'default')
  fs.mkdirSync(home, { recursive: true, mode: 0o700 })
  if (!projectId) return { id: '', folder: WORKSPACE, home, name: '', stamp: stamp(WORKSPACE) }
  const p = getProject(projectId)
  if (!p) throw new Error('That project no longer exists.')
  if (checkFolder(p.folder) !== p.folder)
    throw new Error('The project folder has moved. Remove the project and add it again.')
  apart(p.folder)
  return { id: p.id, folder: p.folder, home, name: p.name, stamp: stamp(p.folder) }
}
