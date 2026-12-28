// What a copied answer looks like: as it is read, for letters and documents, or as the Markdown the model wrote.
import type { Part } from './api.ts'
import { toHtml } from './components/Markdown.tsx'

/** The words of an answer, without its steps, its thoughts, and what helpers told it. A flow keeps the names of its steps. */
export const markdownOf = (parts: Part[]) =>
  parts
    .flatMap(p => {
      if (p.type === 'text' && !p.depth) return [p.text.trim()]
      return p.type === 'step' && /^Step \d+ of \d+: /.test(p.title) ? [`## ${p.title}`] : []
    })
    .filter(Boolean)
    .join('\n\n')

/** Copies formatted text, and plain text for programs that can't take that. */
export async function copyAsRead(markdown: string) {
  const box = document.createElement('div')
  box.className = 'only-read'
  box.innerHTML = toHtml(markdown)
  for (const e of box.querySelectorAll('figcaption')) e.remove() // the Copy buttons above code
  const html = box.innerHTML
  // The browser draws the signs of a list, so plain text would not have them.
  for (const item of box.querySelectorAll('li')) {
    const list = item.parentElement as HTMLOListElement
    const sign = list.tagName === 'OL' ? `${list.start + [...list.children].indexOf(item)}. ` : '• '
    const first = item.firstElementChild
    ;(first?.tagName === 'P' ? first : item).prepend(sign)
  }
  document.body.append(box) // line ends are only known for what is on the page
  const text = box.innerText.trim()
  box.remove()
  const as = (type: string, data: string) => ({ [type]: new Blob([data], { type }) })
  await navigator.clipboard.write([new ClipboardItem({ ...as('text/html', html), ...as('text/plain', text) })])
}
