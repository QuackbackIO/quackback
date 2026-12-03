/**
 * How text people wrote is drawn on a page in another direction
 * (tests/support/languages-rtl-walk.spec.ts).
 *
 * `scanWritten` finds every visible text that carries a run's marker word,
 * wherever it sits on the page, and measures each English sentence holding the
 * word: read in its own order, its last character (the end mark) is drawn
 * right of its first, on a right-to-left page too.
 */
import type { FrameLocator, Page } from '@playwright/test'

/** One drawn copy of a marked sentence. */
export interface WrittenCopy {
  /** The sentence measured, from its first Latin letter to its end mark. */
  text: string
  /** Its element and two parents. */
  where: string
  inOrder: boolean
}

/**
 * Every visible copy of every sentence holding `word` on `scope`. A sentence
 * runs from the start of the Latin text around the word (a letter in another
 * script, or the start of its text, ends it) to the end marks right after the
 * word. Screen-reader-only and hidden copies are left out: they are never
 * drawn.
 */
export async function scanWritten(
  scope: Page | FrameLocator,
  word: string
): Promise<WrittenCopy[]> {
  return scope.locator('body').evaluate((body, word) => {
    const out: { text: string; where: string; inOrder: boolean }[] = []
    const latin = /[A-Za-z0-9 .,?!'’:;()-]/
    const marks = /[.?!:;,)]/
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const node = walker.currentNode as Text
      if (!node.data.includes(word) || !node.parentElement) continue
      const parent = node.parentElement
      const style = getComputedStyle(parent)
      const box = parent.getBoundingClientRect()
      if (style.visibility === 'hidden' || box.width <= 2 || box.height <= 2) continue
      const range = document.createRange()
      const charX = (i: number) => {
        range.setStart(node, i)
        range.setEnd(node, i + 1)
        return range.getBoundingClientRect().x
      }
      const parts: string[] = []
      let el: Element | null = parent
      for (let i = 0; el && i < 3; i++, el = el.parentElement) parts.push(el.tagName.toLowerCase())
      for (let at = node.data.indexOf(word); at >= 0; at = node.data.indexOf(word, at + 1)) {
        let start = at
        while (start > 0 && latin.test(node.data[start - 1])) start--
        while (start < at && !/[A-Za-z0-9]/.test(node.data[start])) start++
        let end = at + word.length
        while (end < node.data.length && marks.test(node.data[end])) end++
        out.push({
          text: node.data.slice(start, end),
          where: parts.join(' < '),
          inOrder: charX(end - 1) > charX(start),
        })
      }
    }
    return out
  }, word)
}

/** How an article body lays out its first paragraph, table and list. */
export interface BodyLayout {
  /** The table's first header cell sits left of its second. */
  firstColumnLeft: boolean | null
  /** The list item's direction, which puts an English bullet on the left. */
  listDirection: string | null
  /** The paragraph's text starts at its box's left edge. */
  paragraphAtLeft: boolean | null
  /** The list item's text starts at its box's left edge, right after its bullet. */
  listTextAtLeft: boolean | null
}

/**
 * How an article body lays out `paragraph`, `table` (two header cells) and
 * `list` (its first item). An English body on an Arabic page keeps an English
 * layout: the first column on the left, and each line and list item starting
 * on the left, its bullet beside it.
 */
export async function bodyLayout(
  scope: Page | FrameLocator,
  paragraph: string,
  table: [string, string],
  list: string
): Promise<BodyLayout> {
  return scope.locator('body').evaluate(
    (body, { paragraph, table, list }) => {
      const find = (selector: string, text: string) =>
        [...body.querySelectorAll(selector)].find(
          (el) => (el.textContent ?? '').trim() === text && el.getClientRects().length > 0
        )
      // How far the element's drawn text sits from its box's left edge.
      const atLeft = (el: Element | undefined) => {
        if (!el) return null
        const range = document.createRange()
        range.selectNodeContents(el)
        return range.getBoundingClientRect().left - el.getBoundingClientRect().left < 16
      }
      const a = find('th', table[0])
      const b = find('th', table[1])
      const li = find('li', list)
      return {
        firstColumnLeft:
          a && b ? a.getBoundingClientRect().left < b.getBoundingClientRect().left : null,
        listDirection: li ? getComputedStyle(li).direction : null,
        paragraphAtLeft: atLeft(find('p', paragraph)),
        listTextAtLeft: atLeft(li),
      }
    },
    { paragraph, table, list }
  )
}
