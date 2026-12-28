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
  // A link can't hold another, so of a picture that leads to a page only its words stay.
  walkTokens(t) {
    if (t.type === 'link')
      t.tokens = t.tokens?.map(k => (k.type === 'image' ? { type: 'text', raw: k.raw, text: k.text || 'Picture' } : k))
  },
  renderer: {
    // Raw HTML in a reply is shown as text, so a reply can't imitate this app's own buttons and cards.
    html: ({ text }) => (/^<br\s*\/?>$/i.test(text.trim()) ? '<br>' : escape(text)),
    // What the AI made is shown with its step, and pictures from elsewhere are not loaded. Those stay as a link.
    image({ href, title, text }) {
      const words = text || 'Picture'
      return /^https?:/i.test(href)
        ? this.link({
            type: 'link',
            raw: '',
            href,
            title,
            text: words,
            tokens: [{ type: 'text', raw: words, text: words }],
          })
        : ''
    },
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
  const say = (words: string, copied: boolean) => {
    button.textContent = words
    button.classList.toggle('copied', copied)
  }
  say('Copied', true)
  setTimeout(say, 1600, 'Copy', false)
}

export const toHtml = (text: string) => DOMPurify.sanitize(marked.parse(plainMath(text), { async: false }), RULES)

export function Markdown({ text }: { text: string }) {
  const html = useMemo(() => toHtml(text), [text])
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
