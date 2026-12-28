// Runs inside the sandbox after a command. Git runs programs named in a repository's config and hooks, outside the
// sandbox, whenever the user next uses git there. So repositories an agent just made keep only harmless settings.
import fs from 'node:fs'
import path from 'node:path'
const KEEP = {
  core: ['repositoryformatversion', 'filemode', 'bare', 'logallrefupdates', 'ignorecase', 'precomposeunicode'],
  extensions: ['objectformat', 'refstorage'],
  remote: ['url', 'fetch'],
  branch: ['remote', 'merge'],
  submodule: ['url', 'active'],
}
function cleanConfig(text) {
  let section = '',
    out = ''
  for (const line of text.split('\n')) {
    const h = /^\s*\[(\w+)(?:\s+"([\w./ @+-]*)")?\]\s*$/.exec(line)
    if (h) {
      section = h[1].toLowerCase() in KEEP ? h[1].toLowerCase() : ''
      if (section) out += h[2] === undefined ? `[${h[1]}]\n` : `[${h[1]} "${h[2]}"]\n`
      continue
    }
    if (/^\s*\[/.test(line)) {
      section = ''
      continue
    }
    const kv = /^\s*([\w-]+)\s*=\s*([^\\"#;]*)$/.exec(line)
    if (
      section &&
      kv &&
      KEEP[section].includes(kv[1].toLowerCase()) &&
      !(kv[1].toLowerCase() === 'url' && !/^(https?|git|ssh):\/\/|^[\w.-]+@[\w.-]+:/.test(kv[2].trim()))
    )
      out += `\t${kv[1]} = ${kv[2].trim()}\n`
  }
  return out
}
if (process.argv[2])
  for (const rel of JSON.parse(process.argv[2])) {
    const at = path.join('/workspace', rel)
    try {
      const st = fs.lstatSync(at)
      if (!st.isDirectory()) {
        // a link or a pointer file
        const to = st.isFile() ? /^gitdir: (.+)/.exec(fs.readFileSync(at, 'utf8'))?.[1] : null
        if (!to || !path.resolve(path.dirname(at), to).startsWith('/workspace/') || path.isAbsolute(to)) {
          fs.renameSync(at, `${at}.blocked-${Date.now()}`)
          console.log(`blocked ${rel}`)
        }
        continue
      }
      for (const n of ['hooks', 'commondir', 'config.worktree', 'gitdir'])
        fs.rmSync(path.join(at, n), { recursive: true, force: true })
      const cfg = path.join(at, 'config'),
        s = fs.lstatSync(cfg, { throwIfNoEntry: false })
      const text = s?.isFile() ? fs.readFileSync(cfg, 'utf8') : ''
      if (s) fs.rmSync(cfg, { recursive: true, force: true })
      fs.writeFileSync(cfg, cleanConfig(text) || '[core]\n\trepositoryformatversion = 0\n')
      console.log(`tidied ${rel}`)
    } catch (e) {
      if (e.code !== 'ENOENT') {
        console.log(`failed ${rel}: ${e.message}`)
        process.exitCode = 1
      }
    }
  }
