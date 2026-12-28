// Commands with the rights of the administrator. The system asks for the password in its own window, through pkexec, so
// this app never sees it. Whoever calls this has already asked the user about the exact command.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DATA, settings, writePrivate } from './config.ts'
import { desktopActive } from './desktop.ts'
import type { CommandResult } from './sandbox.ts'
import { which } from './system.ts'

/** How long the password counts after the last change, when the user chose to give it once. */
const KEEP = 15 * 60_000
/** How long the password window may stay open, and how long a change may take. */
const PATIENCE = 5 * 60_000
const LONGEST_CHANGE = 30 * 60_000
const OUTPUT = 200_000

/**
 * The system's own pkexec, which belongs to root. Another program of that name could show a false password window, so
 * then there is none. Tests name their stand-in.
 */
function pkexec(): string {
  const found = which('pkexec')
  if (!found) return ''
  const real = fs.realpathSync(found),
    st = fs.statSync(real)
  return (st.uid === 0 && st.mode & 0o4000) || found === process.env.ALCOVE_PKEXEC ? real : ''
}
/** Whether this desktop can ask for the password itself. */
export const canAsk = () => !!pkexec()

/** The user closed the password window, or the password was wrong. That is an answer and not a fault. */
export class NotGiven extends Error {
  constructor() {
    super('The password was not given, so nothing was changed.')
  }
}

/** The change was cut off on the way, by the user or by the time limit. */
export class HalfDone extends Error {
  constructor(late: boolean, output: string) {
    super(
      `This ${late ? 'took too long, so it ' : ''}was stopped while it changed the system. Something may be half done. A program that installs or removes packages still finishes its work first, which can take some minutes.\n${output.slice(-2000)}`.trim(),
    )
  }
}

/** Cut off in the middle, these leave a system that can't install anything any more, or does not start. */
const CAREFUL = 'apt|apt-get|aptitude|dpkg|dnf|dnf5|yum|rpm|pacman|zypper|dkms|dracut|mkinitcpio|update-initramf' // 15 letters
/**
 * What runs as the administrator: a few lines given to the system's own shell, because a file could be swapped. It
 * takes commands only from its stdin, a nameless socket whose other end this app holds. When that closes, because the
 * app quit, crashed or wants it gone, it ends what is still running and itself. The shell of the command goes first, so
 * that nothing new starts. Then the programs above may finish, the rest is asked to end, and only what has not done so
 * after two minutes is killed. An empty line ends what the last command left, but for those programs too. The first cat
 * passes the output on. The second takes over when this app is gone, because a program that can't write any more would
 * end at once. Every kind of sh has to understand all this: they differ above all in how they take a group to kill.
 * The system's window shows the first 38 and the last 37 characters of the whole command, so plain words stand there.
 */
const LOOP = String.raw`# Alcove changes the system
job=
careful() {
  n=0
  while [ $n -lt 1800 ] && pgrep -s "$job" -x '${CAREFUL}' >/dev/null; do
    sleep 1
    n=$((n + 1))
  done
}
echo ready
while IFS=' ' read -r id command; do
  [ -z "$job" ] || { careful; kill -KILL "-$job"; } 2>/dev/null
  job=
  [ -n "$id" ] || continue
  setsid /bin/sh -c '{ /bin/sh -c "$1" </dev/null 2>&1; printf "\n%s %s\n" "$0" "$?"; } |
    { trap "" TERM; cat || cat >/dev/null; } 2>/dev/null' "$id" "$command" &
  job=$!
done
[ -n "$job" ] || exit 0
exec >/dev/null 2>&1
for part in $(pgrep -P "$job"); do pkill -TERM -P "$part" -x 'sh|bash|dash'; done
careful
kill -TERM "-$job" "$job"
n=0
while [ $n -lt 120 ]; do
  kill -0 "-$job" || exit 0
  sleep 1
  n=$((n + 1))
done
kill -KILL "-$job"`
const LAST_WORDS = 'for the change you allowed in Alcove'

/** Opens the password window. What comes back takes one command at a time. */
function open() {
  const program = pkexec()
  if (!program)
    throw new Error('This system has no password window that Alcove can use, so it can not be changed here.')
  const child = spawn(program, ['--disable-internal-agent', '/bin/sh', '-c', LOOP, LAST_WORDS], {
    stdio: 'pipe',
    detached: true, // without a terminal, so nothing typed into one can reach it
    env: { ...process.env, SHELL: undefined }, // pkexec refuses to start for shells it does not know
  })
  let out = '',
    tail = '',
    dropped = 0,
    errors = '',
    up = false,
    ended = false,
    look = () => {},
    letGo = () => {}
  /** Nobody waits for what still finishes after it was told to end. */
  const left = new Promise<null>(ok => (letGo = () => ok(null)))
  child.stdin.on('error', () => {}) // it is gone, which its end tells
  child.stderr.setEncoding('utf8').on('data', s => (errors = (errors + s).slice(-2000)))
  child.stdout.setEncoding('utf8').on('data', s => {
    if (out.length < OUTPUT) out += s
    else dropped += s.length
    tail += s
    look()
    tail = tail.slice(-100)
  })
  const over = new Promise<number | null | Error>(ok => {
    child.on('error', ok)
    // Its last words can still be on their way. Nothing waits longer, because what got away could keep the line open.
    child.on('exit', code =>
      setTimeout(() => {
        child.stdout.destroy()
        ok(code)
      }, 100),
    )
  })
  const until = (mark: RegExp) =>
    Promise.race([
      new Promise<RegExpExecArray>(ok => {
        look = () => {
          const m = mark.exec(tail)
          if (m) ok(m)
        }
      }),
      over.then(() => null),
    ])
  const end = () => {
    ended = true
    child.stdin.end()
    if (up) letGo()
    else child.kill() // only the window is open
  }
  const ready = until(/^ready\n/).then(async m => {
    up = !!m
    if (m) return
    const code = await over
    if (code instanceof Error) throw code
    if (/No authentication agent/i.test(errors))
      throw new Error(
        'This desktop has no window that asks for the password, so nothing was changed. The user can run the command in a terminal, with sudo in front of it.',
      )
    if (code === 126 || code === null || /Not authorized/i.test(errors)) throw new NotGiven()
    throw new Error(`The system did not allow it, so nothing was changed. ${errors.trim().slice(-300)}`)
  })
  const run = async (command: string, ms: number): Promise<CommandResult> => {
    const id = randomUUID()
    let timedOut = false
    out = tail = ''
    dropped = 0
    const timer = setTimeout(() => {
      timedOut = true
      end()
    }, ms)
    const done = until(new RegExp(`\n${id} (\\d+)\n`))
    child.stdin.write(`${id} ${command}\n`)
    const m = await Promise.race([done, left])
    clearTimeout(timer)
    if (!m && !ended) throw new Error('The change to the system was cut short. Check what is done before you go on.')
    if (m && !ended) child.stdin.write('\n')
    const text = m ? out.replace(m[0], '') : out
    return {
      code: m ? Number(m[1]) : null,
      timedOut,
      output: text + (dropped ? `\n[${dropped} more characters not shown]` : ''),
    }
  }
  return { ready, over, run, end, ended: () => ended }
}

let kept: ReturnType<typeof open> | null = null,
  busy = false,
  used = 0,
  timer: NodeJS.Timeout | undefined
const LOOSE = path.join(DATA, 'loose')
/** Changes each time the computer starts. */
const boot = () => fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8')
let loose = (() => {
  try {
    return fs.readFileSync(LOOSE, 'utf8') === boot()
  } catch {
    return false
  }
})()
/**
 * To be called before an AI starts anything with the user's own rights, or uses something that has them. That could
 * press Allow by itself, and so could what it leaves behind, which can hide and can outlive this app. So until the
 * computer starts again, each change needs the password.
 */
export function loosen() {
  if (loose) return
  loose = true
  forget()
  writePrivate(LOOSE, boot())
}
/** Whether one password may count for more than one change. Otherwise it is the only guard that is left. */
const mayKeep = () => settings().systemAccess === 'once' && !settings().fullAccess && !desktopActive() && !loose
/** Whether the next change goes ahead without the password. */
export const remembered = () => !!kept && mayKeep() && (busy || Date.now() - used < KEEP)
/** Asks for the password again from now on. A command that is running is not cut off, but its rights end with it. */
export function forget() {
  clearTimeout(timer)
  if (!busy) kept?.end()
  kept = null
}

type Options = { signal?: AbortSignal; ms?: number; say?: (what: string) => void }
/** Runs one command as the administrator, after the system has asked for the password unless it still counts. */
export async function asAdmin(command: string, o: Options = {}): Promise<CommandResult> {
  o.signal?.throwIfAborted()
  oneLine(command)
  if (busy) throw new Error('Another change to the system is still going on. Try again when it is done.')
  if (!remembered()) forget() // also after a night with the lid closed, when timers stand still
  const admin = kept ?? open()
  if (!kept) void admin.over.then(() => kept === admin && (kept = null))
  let cut = false
  busy = true
  clearTimeout(timer)
  const late = setTimeout(admin.end, PATIENCE)
  o.signal?.addEventListener('abort', admin.end, { once: true })
  try {
    if (!kept) o.say?.('Waiting for your password')
    await admin.ready
    clearTimeout(late)
    o.say?.('Running')
    if (mayKeep()) kept = admin
    const r = await admin.run(command, o.ms ?? LONGEST_CHANGE)
    cut = r.code === null
    if (cut) throw new HalfDone(r.timedOut, r.output)
    return r
  } finally {
    clearTimeout(late)
    o.signal?.removeEventListener('abort', admin.end)
    if (cut) void admin.over.then(() => (busy = false))
    else busy = false
    used = Date.now()
    if (kept === admin && !admin.ended() && mayKeep()) timer = setTimeout(forget, KEEP).unref()
    else {
      if (kept === admin) kept = null
      admin.end()
    }
  }
}

/** As much as fits on a small window, together with the buttons below it. */
const LONGEST = 700
function oneLine(command: string) {
  if (/[\x00-\x08\x0a-\x1f\x7f]/.test(command)) throw new Error('Give one command on one line.')
}
const attempt = <T>(look: () => T) => {
  try {
    return look()
  } catch {
    return null
  }
}
/** The first is always empty. The others are what the command itself was given. */
const OWN_LINES = /^\/dev\/(null|std(in|out|err))$/
/**
 * Whether a program of the user could put something else in this place. Only what is known to be safe is not: the file
 * and every folder on the way belong to the system, and the user may not write to them. This goes part by part as Linux
 * does, because after a link even /a/../b can be somewhere else. A drive or another device in /dev stays what it is, so
 * it only counts if something in it would run.
 */
function leadsAstray(file: string, runs: boolean): boolean {
  // The administrator starts in a folder of their own.
  if (!path.isAbsolute(file) || OWN_LINES.test(file)) return false
  const left = file.split('/').filter(Boolean)
  let at = '/',
    links = 0
  while (left.length) {
    const next = path.join(at, left.shift()!),
      st = attempt(() => fs.lstatSync(next)) // none: only the administrator can look there, or make it
    // Links right in /proc lead to whoever looks, which will not be this app.
    if (st?.isSymbolicLink() && at !== '/proc') {
      const to = attempt(() => fs.readlinkSync(next))
      if (!to || ++links > 40) return true
      left.unshift(...to.split('/').filter(Boolean))
      if (path.isAbsolute(to)) at = '/'
      continue
    }
    // Accounts of the system have numbers below 1000. An owner can always make a file writable again.
    if (st && (st.uid >= 1000 || st.uid === process.getuid!())) return true
    const device = st?.isCharacterDevice() || st?.isBlockDevice()
    if (st && (runs || !device) && attempt(() => (fs.accessSync(next, fs.constants.W_OK), true))) return true
    at = next
  }
  return false
}
/** The same, also for cd and others that take /a/../b by its letters. */
const swappable = (file: string, runs: boolean) =>
  [...new Set([file, path.normalize(file)])].some(f => leadsAstray(f, runs))
/** Whether it depends on the folder, or the shell fills it in, so that nobody can tell from here which file it is. */
const vague = (w: string) => /^~|[$*?{]|\[[^[]/.test(w) || (w.includes('/') && !w.startsWith('/'))
/** A word, and what its first part with an open sign stands for now. In /home/* that is the folder of each user. */
const places = (w: string) => {
  const open = w.replace(/\$\w*/g, '*')
  return /^\/.*[*?[{]/.test(open) ? [w, ...fs.globSync(/^[^*?[{]*[^/]*/.exec(open)![0])] : [w]
}
/** The places a word names, also right behind an option or a sign: if=/a, -C/a, file:///a, /a:/b. No web addresses. */
const inside = (word: string) => {
  const w = word.replace(/\bfile:(\/\/[^/]*)?(?=\/)/i, '').replace(/\w+:\/\/.*/, '')
  return [w, ...w.split(/[:,]|=(?=[/~$])/)]
    .map(p => p.replace(/^(-\w+|[^\w.~$/-])(?=[/~]|\$\w+\/)/, '').replace(/^\/+/, '/'))
    .filter(p => /^(\/|~[^/]|\$[A-Za-z_]\w*\/)/.test(p))
}
const BEFORE =
  /^(\w+=.*|-.*|\d+[smhd]?|[!{}]|if|then|elif|else|while|until|do|env|exec|eval|nohup|nice|ionice|setsid|time|timeout|command|xargs|sudo|doas|pkexec|systemd-run)$/
const SHELL = /^(.*\/)?((ba|da|z|k|fi|c|tc)?sh|su|source|\.)$/
const READER = /^(.*\/)?(python[\d.]*|perl|ruby|node|php|lua|make)$/
/** What decides which programs and libraries are found. */
const SEARCH = /^(\w*PATH|LD_\w+|ENV|BASH_ENV|PERL5LIB|PERL5OPT|RUBYLIB|NODE_OPTIONS)=(.*)/
/** The files a simple command starts, reads as a script or goes to. `fed` are the words of the command before it. */
function started(words: string[], fed: string[] = []): string[] {
  const at = words.findIndex(w => !BEFORE.test(w))
  if (at < 0) return []
  const first = words[at],
    rest = words.slice(at + 1),
    next = rest.find(w => !/^(-|\w+=)/.test(w) && w !== '/dev/stdin'),
    options = next ? rest.slice(0, rest.indexOf(next)) : rest,
    // As in env -C/x or make --directory=/x. Where output goes is no option.
    given = (list: string[]) => list.filter(w => !w.startsWith('-to=')).flatMap(inside),
    runs = [first, ...given(words.slice(0, at).filter(w => w.startsWith('-')))]
  if (SHELL.test(first)) {
    if (options.some(w => /^-\w*c$/.test(w))) return [...runs, ...started(rest)]
    return [...runs, ...given(options), ...(next ? [next] : fed.flatMap(inside))] // as in cat file | sh
  }
  // With -c or -e these get their code in the command itself.
  if (READER.test(first))
    return [...runs, ...given(options), ...(options.some(w => /^-\w*[ce]$/.test(w)) || !next ? [] : [next])]
  if (first === 'cd' || first === 'pushd') return !next ? [] : [next.startsWith('/') ? next : `./${next}`]
  return runs
}
/** The simple commands in a line: all words of each, and what it runs. */
function steps(command: string) {
  const parts = command
    .replace(/\$\{(\w+)[^{}]*\}/g, '$$$1')
    .replace(/`/g, ' $(')
    // Where output goes is a file the command writes, not a program it starts.
    .replace(/\d*>+&?\s*/g, ' -to=')
    .replace(/</g, ' ')
    .split(/[;&|()]/)
    .map(part =>
      part
        .replace(/["'\\]/g, '')
        .split(/\s+/)
        .filter(Boolean)
        .map(w => w.replaceAll('\0', ' ')),
    )
  return parts.map((words, i) => {
    const search = words.flatMap(w => SEARCH.exec(w)?.[2].split(':') ?? []).filter(w => w && !/^\$\w+$/.test(w))
    return { words, runs: [...started(words, parts[i - 1]), ...search] }
  })
}
/** Takes each $(...) out, as a command of its own, so that what stands around it stays one command. */
function apart(command: string): string[] {
  const calls: string[] = []
  let line = command.replace(/`([^`]*)`/g, '$($1)'),
    before: string
  do {
    before = line
    line = line
      .replace(/\$\(\([^()]*\)\)/g, '$') // a sum
      .replace(/\$\(([^()]*)\)/g, (_, call: string) => (calls.push(call), '$'))
  } while (line !== before)
  return [line, ...calls]
}
const QUOTED = /'[^']*'|"(?:\\.|[^"\\])*"/g
/** Signs in quotes mean nothing to the shell, unless another shell is told to run them or they call a command. */
const withoutQuoted = (command: string, kinds = `'"`) =>
  command.replace(QUOTED, (q, at: number) =>
    !kinds.includes(q[0]) ||
    /\b(sh|bash|dash|zsh|ksh|fish|eval|su)\b[^;&|]*$/.test(command.slice(0, at)) ||
    /^".*(\$\(|`)/.test(q)
      ? q
      : q.slice(1, -1).replace(q[0] === "'" ? /[^\w./]/g : /\\.|[^\w./${}]/g, '_'),
  )
/** Blanks in quotes belong to the word, as in "/a b/c". They become a sign that no command has. */
const together = (command: string) => command.replace(/\\\s/g, '\0').replace(QUOTED, q => q.replace(/\s/g, '\0'))
/** In a terminal these mean the user, even before sudo. Here they are filled in by the shell of the administrator. */
const OWN = /\$\{?(SUDO_)?(USER|LOGNAME|HOME|E?UID|GID)\b|(^|[\s:;&|()<>]|\w=)~(?=[\s/:;&|()<>]|$)/
const WHO = /^\s*(whoami|id(\s+-[\w-]+)*)\s*$/
/**
 * Checks a command before the user is asked about it, and names the files in it that other programs can change. One
 * that would run such a file is refused: the question could not show what it really does. This reads the command only
 * roughly. What counts is that the user sees all of it.
 */
/** Text from the internet that goes straight into something that runs it. Real guides do this, but nobody has seen it. */
const FROM_WEB =
  /\b(https?|ftp):\/\/[^|;&]*(\|[^|;&]*)*\|\s*((sudo|env|exec|nice)\s+)*(\S*\/)?((ba|da|z|k)?sh|python[\d.]*|perl|ruby|node|php)\b|\b((ba|da|z|k)?sh|source|\.|eval)\b[^|;&]*[<$]\([^)]*(https?|ftp):\/\//i
export const runsFromWeb = (command: string) => FROM_WEB.test(command)
export function checkAdmin(command: string): string[] {
  if (!command.trim()) throw new Error('"command" is missing.')
  oneLine(command)
  if (command.length > LONGEST) throw new Error('That command is too long for the user to check. Split it up.')
  const parts = apart(withoutQuoted(command, "'")).map(p => withoutQuoted(p))
  if (parts.some(p => OWN.test(p)) || parts.slice(1).some(p => WHO.test(p)))
    throw new Error(
      `Here $USER, $HOME, ~ and whoami mean the administrator and not the user. Write ${os.userInfo().username} or ${os.homedir()} instead.`,
    )
  const all = [together(apart(command).join(' ; ')), command].flatMap(steps),
    bad = all.flatMap(s => s.runs).find(f => swappable(f, true)),
    unclear = parts
      .flatMap(steps)
      .flatMap(s => s.runs)
      .find(vague)
  if (bad)
    throw new Error(
      `"${bad}" can be changed by any program of the user, so nothing in it may run as administrator. Put what it does in the command itself, where the user can read it.`,
    )
  if (unclear)
    throw new Error(
      `Nobody can tell which file or folder "${unclear}" is, so it may not be used to run something as administrator. Write its full path, from / on and without signs like ~, $ or *.`,
    )
  const files = new Set(all.flatMap(s => s.words).flatMap(inside))
  return (
    [...files]
      .filter(w => !w.startsWith('/') || places(w).some(f => swappable(f, false)))
      // Without "/a", if that is only the beginning of a longer name in the command, such as "/a b" or "/a:/b".
      .filter((w, _, named) => !named.some(n => n.startsWith(w) && /[ :,]/.test(n[w.length] ?? '')))
  )
}
