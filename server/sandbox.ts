// Runs agent commands in a bubblewrap sandbox. Inside it there is a read-only system, one writable folder
// and a web proxy. The home folder, other programs and the local network are not there at all.
// Only with Full access, which the user turns on, do commands run outside of it: see runOutside.
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DATA } from './config.ts'
import { sweep } from './sweep.ts'
import { launcher, noSandbox, ownScope, sandboxState, userEnv, which } from './system.ts'

const FORWARDER = path.join(import.meta.dirname, 'sandbox-forwarder.mjs')
const PROXY = 'http://127.0.0.1:3128'

const defaultHome = () => {
  const h = path.join(DATA, 'sandbox-home', 'default')
  fs.mkdirSync(h, { recursive: true, mode: 0o700 })
  return h
}
type GitDir = { rel: string; id: string }
/** Finds every git folder, pointer file and bare repository below a folder, however it is named. */
export function findGit(ws: string): Promise<GitDir[]> {
  return new Promise((ok, no) =>
    execFile(
      'find',
      [ws, '-xdev', '(', '-name', '.git', '-o', '-name', 'HEAD', '-type', 'f', ')', '-printf', '%D:%i\\t%y\\t%P\\0'],
      { timeout: 20_000, maxBuffer: 1 << 26, encoding: 'utf8' },
      (e, out) => {
        if (e && (e.killed || !out))
          return no(new Error('The folder could not be checked for git repositories, so the command was not run.'))
        const found = new Map<string, string>()
        for (const row of out.split('\0')) {
          const [id, , rel] = row.split('\t')
          if (!rel) continue
          if (path.basename(rel) === '.git') found.set(rel, id)
          else {
            const d = path.dirname(rel),
              at = path.join(ws, d)
            if (['objects', 'refs'].every(n => fs.existsSync(path.join(at, n)))) {
              const st = fs.lstatSync(at, { throwIfNoEntry: false })
              if (st) found.set(d, `${st.dev}:${st.ino}`)
            }
          }
        }
        ok([...found].map(([rel, id]) => ({ rel, id })))
      },
    ),
  )
}
/** Existing repositories are read-only inside the sandbox. Commits go through git_commit. */
const gitGuards = (found: GitDir[], ws: string) =>
  found
    .filter(g => !fs.lstatSync(path.join(ws, g.rel), { throwIfNoEntry: false })?.isSymbolicLink())
    .flatMap(g => ['--ro-bind-try', path.join(ws, g.rel), `/workspace/${g.rel}`])
const TIDY = path.join(import.meta.dirname, 'git-tidy.mjs')
/** Makes repositories that appeared since `before` harmless. */
export async function tidyGit(ws: string, before: GitDir[], proxySocket: string): Promise<string> {
  const known = new Set(before.map(g => g.id)),
    fresh = (await findGit(ws)).filter(g => !known.has(g.id))
  if (!fresh.length) return ''
  const r = await spawnSandbox(
    ['/run/node', '/run/tidy.mjs', JSON.stringify(fresh.map(g => g.rel))],
    sandboxArgs(proxySocket, ws).concat('--ro-bind', TIDY, '/run/tidy.mjs'),
    { timeoutMs: 20_000 },
  )
  if (r.code) throw new Error(`A new git repository could not be made safe: ${r.output.slice(0, 300)}`)
  return '\n[New git repositories keep only basic settings here. Use git_commit to commit.]'
}

/** Distros differ here: these are links into /usr on most, and real folders on some. */
const SYSTEM = ['/bin', '/sbin', '/lib', '/lib64', '/lib32'].flatMap(p => {
  const st = fs.lstatSync(p, { throwIfNoEntry: false })
  return !st ? [] : st.isSymbolicLink() ? ['--symlink', fs.readlinkSync(p), p] : ['--ro-bind', p, p]
})
function sandboxArgs(proxySocket: string, workspace: string, home = defaultHome(), git: GitDir[] = []): string[] {
  const ro = [
    '/etc/ssl',
    '/etc/ca-certificates',
    '/etc/passwd',
    '/etc/group',
    '/etc/ld.so.cache',
    '/etc/ld.so.conf',
    '/etc/ld.so.conf.d',
    '/etc/localtime',
    '/etc/alternatives',
    '/etc/fonts',
  ]
  const env: Record<string, string> = {
    HOME: '/home/agent',
    PATH: '/home/agent/.local/bin:/usr/local/bin:/usr/bin:/bin',
    LANG: 'C.UTF-8',
    TERM: 'dumb',
    USER: 'agent',
    http_proxy: PROXY,
    https_proxy: PROXY,
    HTTP_PROXY: PROXY,
    HTTPS_PROXY: PROXY,
    ALL_PROXY: PROXY,
    NODE_USE_ENV_PROXY: '1',
    GIT_TERMINAL_PROMPT: '0',
  }
  return [
    '--unshare-all',
    '--die-with-parent',
    '--new-session',
    '--cap-drop',
    'ALL',
    '--hostname',
    'sandbox',
    '--ro-bind',
    '/usr',
    '/usr',
    ...SYSTEM,
    ...ro.flatMap(p => ['--ro-bind-try', p, p]),
    '--proc',
    '/proc',
    '--dev',
    '/dev',
    '--tmpfs',
    '/tmp',
    '--dir',
    '/run',
    '--ro-bind',
    proxySocket,
    '/run/proxy.sock',
    '--ro-bind',
    process.execPath,
    '/run/node',
    '--ro-bind',
    FORWARDER,
    '/run/forwarder.mjs',
    '--bind',
    home,
    '/home/agent',
    '--bind',
    workspace,
    '/workspace',
    ...gitGuards(git, workspace),
    '--chdir',
    '/workspace',
    '--clearenv',
    ...Object.entries(env).flatMap(([k, v]) => ['--setenv', k, v]),
  ]
}

/** Starts a long-lived program in the same sandbox, talking over stdin and stdout. */
export function sandboxedProgram(
  command: string,
  proxySocket: string,
  o: { extra?: string[]; env?: Record<string, string>; workspace: string; home?: string; git?: GitDir[] },
): { command: string; args: string[] } {
  const [first, ...rest] = launcher()
  return {
    command: first,
    args: [
      ...rest,
      ...sandboxArgs(proxySocket, o.workspace, o.home, o.git),
      ...(o.extra ?? []),
      ...Object.entries(o.env ?? {}).flatMap(([k, v]) => ['--setenv', k, v]),
      '/run/node',
      '/run/forwarder.mjs',
      command,
    ],
  }
}

export type CommandResult = { code: number | null; output: string; timedOut: boolean }

type Limits = { signal?: AbortSignal; timeoutMs?: number }
export async function runCommand(
  command: string,
  proxySocket: string,
  o: Limits & { workspace: string; home?: string },
): Promise<CommandResult> {
  if (!sandboxState().ok) throw new Error(noSandbox())
  const ws = o.workspace,
    before = await findGit(ws)
  try {
    const r = await spawnSandbox(
      ['/run/node', '/run/forwarder.mjs', command],
      sandboxArgs(proxySocket, ws, o.home, before),
      o,
    )
    return { ...r, output: r.output + (await tidyGit(ws, before, proxySocket)) }
  } catch (e) {
    await tidyGit(ws, before, proxySocket)
    throw e
  }
}

/** A commit made by git itself with fixed arguments. It is the only thing that may write to an existing repository. */
export async function gitCommit(
  message: string,
  paths: string[],
  proxySocket: string,
  o: { workspace: string; signal?: AbortSignal; author: { name: string; email: string } },
): Promise<CommandResult> {
  if (!fs.lstatSync(path.join(o.workspace, '.git'), { throwIfNoEntry: false })?.isDirectory())
    throw new Error(
      'This folder is not the top of a git repository, or is a linked worktree. The user can commit it themselves.',
    )
  const others = (await findGit(o.workspace)).filter(g => g.rel !== '.git' && !g.rel.startsWith('.git/'))
  const safe = [
    '-c',
    'core.hooksPath=/dev/null',
    '-c',
    'core.fsmonitor=false',
    '-c',
    'commit.gpgsign=false',
    '-c',
    `user.name=${o.author.name || 'Local agent'}`,
    '-c',
    `user.email=${o.author.email || 'agent@localhost'}`,
  ]
  // An empty home: agents can write to the usual one, and git runs programs named in the settings it finds there.
  const go = (a: string[]) =>
    spawnSandbox(
      ['/usr/bin/git', ...safe, ...a],
      sandboxArgs(proxySocket, o.workspace, undefined, others).concat('--tmpfs', '/home/agent'),
      { signal: o.signal, timeoutMs: 60_000 },
    )
  const add = await go(['add', '--', ...(paths.length ? paths : ['.'])])
  return add.code ? add : go(['commit', '-m', message])
}

const spawnSandbox = (program: string[], args: string[], o: Limits) => capture([...launcher(), ...args, ...program], o)

/** Marks all commands with Full access of this Alcove, and never those of another one with its own data. */
const OURS = `alcove-${createHash('sha256').update(DATA).digest('hex').slice(0, 12)}`
let outside = new AbortController()
/** Ends every command that runs outside the sandbox, before it returns: the app may be about to quit. */
export function endOutside() {
  outside.abort()
  outside = new AbortController()
  sweep(OURS)
}
let watcher: ChildProcess | undefined
/** Keeps a program beside this app that ends such commands when the app is gone, also after a crash. */
function watch() {
  if (watcher && watcher.exitCode === null && watcher.signalCode === null) return
  const [program, ...args] = [...ownScope(), process.execPath, path.join(import.meta.dirname, 'sweep.ts'), OURS]
  watcher = spawn(program, args, { stdio: ['pipe', 'ignore', 'ignore'], env: userEnv(), detached: true })
  watcher.on('error', () => {})
  watcher.unref()
}
/**
 * With Full access: a command with the user's own rights, on the real computer. sudo does not work in it, even where it
 * asks for no password, because changes to the system have a question of their own. That is no wall: a command can have
 * another program of the system start something, which then has none of these limits and does not end with it.
 */
export async function runOutside(command: string, o: Limits & { cwd: string }): Promise<CommandResult> {
  const limit = which('setpriv'),
    mark = `${OURS}-${randomUUID()}`,
    scope = ownScope(mark),
    off = outside.signal
  if (!limit) throw new Error('This system has no setpriv, which commands with Full access need.')
  watch()
  const r = await capture(
    [...scope, limit, '--no-new-privs', '--pdeathsig', 'KILL', '--', which('bash'), '-c', command],
    {
      ...o,
      signal: AbortSignal.any([off, ...(o.signal ? [o.signal] : [])]),
      env: {
        ...userEnv(),
        TERM: 'dumb',
        GIT_TERMINAL_PROMPT: '0',
        // Only where no scope has the mark: a command can hand its variables on to programs that the user opens later.
        ...(scope.length ? {} : { ALCOVE_COMMAND: mark }),
      },
      mark,
    },
  )
  if (off.aborted) throw new Error('Full access was turned off, so this command was stopped.')
  return r
}
const end = (pid: number) => {
  try {
    process.kill(pid, 'SIGKILL')
  } catch {
    /* already gone */
  }
}

type Outside = { cwd?: string; env?: NodeJS.ProcessEnv; mark?: string }
function capture([program, ...args]: string[], o: Limits & Outside): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { cwd: o.cwd, env: o.env, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
    let out = '',
      dropped = 0,
      timedOut = false
    const add = (b: Buffer) => {
      const s = b.toString()
      if (out.length < 200_000) out += s
      else dropped += s.length
    }
    child.stdout.on('data', add)
    child.stderr.on('data', add)
    const kill = () => end(-child.pid!)
    const timer = setTimeout(() => {
      timedOut = true
      kill()
    }, o.timeoutMs ?? 120_000)
    o.signal?.addEventListener('abort', kill, { once: true })
    if (o.signal?.aborted) kill()
    child.on('error', e => {
      clearTimeout(timer)
      reject(e)
    })
    child.on('exit', () => {
      if (!o.mark) return // the sandbox ends with its first program
      sweep(o.mark)
      // Something that got away all the same could keep the output open for ever.
      setTimeout(() => [child.stdout, child.stderr].forEach(s => s.destroy()), 1000).unref()
    })
    child.on('close', code => {
      clearTimeout(timer)
      o.signal?.removeEventListener('abort', kill)
      resolve({ code, timedOut, output: out + (dropped ? `\n[${dropped} more characters not shown]` : '') })
    })
  })
}
