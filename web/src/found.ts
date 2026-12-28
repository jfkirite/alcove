// Goes to a place that the search found, and marks the words there.
import { useEffect, type RefObject } from 'react'
import { marks } from '../../server/match.ts'

export type Goal = { message: string; words: string[] }

/** Marks words without changing the page, so what is written and its buttons stay as they are. */
function rangesIn(place: Element, words: string[]): Range[] {
  const out: Range[] = []
  const texts = document.createTreeWalker(place, NodeFilter.SHOW_TEXT)
  while (texts.nextNode()) {
    const node = texts.currentNode as Text
    if (node.parentElement?.closest('button')) continue
    for (const [from, to] of marks(node.data, words)) {
      const range = document.createRange()
      range.setStart(node, from)
      range.setEnd(node, to)
      out.push(range)
    }
  }
  return out
}
export function useGoal(scroller: RefObject<HTMLElement | null>, goal: Goal | null, stay: () => void) {
  useEffect(() => {
    const all = scroller.current
    const place = goal && all?.querySelector(`[data-message="${CSS.escape(goal.message)}"]`)
    if (!all || !place) return
    stay()
    const ranges = rangesIn(place, goal.words)
    CSS.highlights?.set('found', new Highlight(...ranges))
    // To the word itself, because one paragraph can be longer than the window.
    const top = (ranges[0] ?? place).getBoundingClientRect().top - all.getBoundingClientRect().top
    all.scrollTop += top - (ranges.length ? all.clientHeight / 3 : 20)
    return () => void CSS.highlights?.delete('found')
    // Only when there is a new goal: the chat may change below it.
  }, [goal])
}
