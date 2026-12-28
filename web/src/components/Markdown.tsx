// Formatted text and code from a model, cleaned before it is shown.
import { useMemo, type MouseEvent } from 'react'
import DOMPurify from 'dompurify'
import hljs from 'highlight.js/lib/common'
import { Marked } from 'marked'
import { plainMath } from '../plain-math.ts'

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const marked = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    // Raw HTML in a reply is shown as text, so a reply can't imitate this app's own buttons and cards.
    html: ({ text }) => (/^<br\s*\/?>$/i.test(text.trim()) ? '<br>' : escape(text)),
    code({ text, lang }) {
      const name = (lang ?? '').split(/\s/)[0]
      const body = name && hljs.getLanguage(name) ? hljs.highlight(text, { language: name }).value : escape(text)
      const head = `<figcaption><span>${escape(name || 'text')}</span><button type="button" data-copy>Copy</button></figcaption>`
      return `<figure class="code-block">${head}<pre><code>${body}</code></pre></figure>`
    },
  },
})
DOMPurify.addHook('afterSanitizeAttributes', node => {
  if (node.tagName !== 'A') return
  node.setAttribute('target', '_blank')
  node.setAttribute('rel', 'noopener noreferrer')
})
const RULES = { FORBID_TAGS: ['style', 'form', 'input', 'textarea', 'select', 'iframe'], FORBID_ATTR: ['style', 'id'] }

async function copyCode(e: MouseEvent) {
  const button = (e.target as HTMLElement).closest<HTMLElement>('[data-copy]')
  if (!button) return
  await navigator.clipboard.writeText(button.closest('figure')?.querySelector('code')?.textContent ?? '')
  button.textContent = 'Copied'
  setTimeout(() => (button.textContent = 'Copy'), 1500)
}

export function Markdown({ text }: { text: string }) {
  const html = useMemo(() => DOMPurify.sanitize(marked.parse(plainMath(text), { async: false }), RULES), [text])
  return <div className="prose" onClick={copyCode} dangerouslySetInnerHTML={{ __html: html }} />
}

/** A file from the workspace, coloured by its type. */
export function SourceCode({ text, file }: { text: string; file: string }) {
  const type = file.split('.').pop() ?? ''
  const html = useMemo(
    () =>
      text.length < 200_000 && hljs.getLanguage(type) ? hljs.highlight(text, { language: type }).value : escape(text),
    [text, type],
  )
  return (
    <pre>
      <code dangerouslySetInnerHTML={{ __html: html }} />
    </pre>
  )
}
