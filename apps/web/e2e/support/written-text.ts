/**
 * Text people wrote on a page in another direction (tests/support/
 * languages-rtl*.spec.ts): where a sentence is drawn, and English posts,
 * comments, tags and changelog entries to draw.
 *
 * An English sentence read in its own order draws its last character (the
 * full stop) right of its first, on a right-to-left page too.
 */
import type { Locator, Playwright } from '@playwright/test'
import { expect } from '@playwright/test'
import { ticketApi } from './tickets'

export interface DrawnSentence {
  firstX: number
  lastX: number
  /** How far the drawn text sits from each side of the box around it. */
  fromRight: number
  fromLeft: number
}

/** Where `sentence`, inside `locator`, is drawn. */
export async function drawnSentence(locator: Locator, sentence: string): Promise<DrawnSentence> {
  return locator.evaluate((el, text) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    let node: Text | null = null
    while (walker.nextNode()) {
      const candidate = walker.currentNode as Text
      if (candidate.data.includes(text)) {
        node = candidate
        break
      }
    }
    if (!node) throw new Error(`"${text}" is not in the element`)
    const start = node.data.indexOf(text)
    const range = document.createRange()
    const charX = (at: number) => {
      range.setStart(node!, at)
      range.setEnd(node!, at + 1)
      return range.getBoundingClientRect().x
    }
    const firstX = charX(start)
    const lastX = charX(start + text.length - 1)
    range.setStart(node, start)
    range.setEnd(node, start + text.length)
    const drawn = range.getBoundingClientRect()
    const block = (node.parentElement ?? el).getBoundingClientRect()
    return {
      firstX,
      lastX,
      fromRight: block.right - drawn.right,
      fromLeft: drawn.left - block.left,
    }
  }, sentence)
}

/**
 * Expect `sentence` in `locator` to keep its end mark at its end and, unless
 * `orderOnly`, to sit flush with the page's side (right in Arabic).
 */
export async function expectReadsInOrder(
  where: string,
  locator: Locator,
  sentence: string,
  opts: { rtl: boolean; orderOnly?: boolean }
): Promise<void> {
  await expect(locator, where).toBeVisible({ timeout: 20_000 })
  const drawn = await drawnSentence(locator, sentence)
  expect(drawn.lastX, `${where}: the end mark after the words`).toBeGreaterThan(drawn.firstX)
  if (opts.orderOnly) return
  const edge = opts.rtl ? drawn.fromRight : drawn.fromLeft
  expect(edge, `${where}: aligned with the page`).toBeLessThan(2)
}

/** The run's id word in a test marker: one word a search finds. */
export function runWord(marker: string): string {
  return marker.split('-').at(-2) ?? marker
}

export interface EnglishSentences {
  post: { id: string; boardSlug: string; title: string; text: string }
  comment: string
  tag: { id: string; name: string }
  entry: { id: string; title: string; text: string }
}

/**
 * A post on a public board with a public tag and a comment, and a published
 * changelog entry linked to it, all English sentences ending in a mark.
 * `short` keeps every sentence to one line of the widget.
 */
export async function seedEnglishSentences(
  playwright: Playwright,
  baseURL: string | undefined,
  marker: string,
  opts: { short?: boolean } = {}
): Promise<EnglishSentences> {
  const word = runWord(marker)
  const id = opts.short ? word : marker
  const api = await ticketApi(playwright, baseURL)
  try {
    const created = async (path: string, data: Record<string, unknown>) => {
      const res = await api.post(path, { data })
      expect(res.status(), await res.text()).toBe(201)
      return ((await res.json()) as { data: { id: string } }).data.id
    }
    const boards = (await (await api.get('/api/v1/boards')).json()) as {
      data: Array<{ id: string; slug: string }>
    }
    // A seeded public board; other specs add boards visitors cannot see.
    const board = boards.data.find((b) => b.slug === 'features') ?? boards.data[0]
    const tag = { name: `Ready ${word}!`, id: '' }
    tag.id = await created('/api/v1/tags', { name: tag.name, isPublic: true })
    const title = opts.short ? `Dark mode ${id}?` : `Would you add dark mode ${id}?`
    const text = opts.short ? `Would pay extra ${id}.` : `Would happily pay extra for it ${id}.`
    const postId = await created('/api/v1/posts', {
      boardId: board.id,
      title,
      content: text,
      tagIds: [tag.id],
    })
    const comment = `Same here, please ${id}.`
    await created(`/api/v1/posts/${postId}/comments`, { content: comment })
    const entry = {
      title: `Dark mode is here ${id}.`,
      text: opts.short ? `Let the system decide ${id}.` : `Let the system preference decide ${id}.`,
    }
    const entryId = await created('/api/v1/changelog', {
      title: entry.title,
      content: entry.text,
      publishedAt: new Date().toISOString(),
      linkedPostIds: [postId],
    })
    return {
      post: { id: postId, boardSlug: board.slug, title, text },
      comment,
      tag,
      entry: { ...entry, id: entryId },
    }
  } finally {
    await api.dispose()
  }
}
