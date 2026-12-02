/**
 * Right to left on visitor pages (area LANG-RTL): in an Arabic help center
 * article, Previous sits at the start (the right) with its arrow pointing
 * right, and Next at the end (the left) pointing left; in French, the other
 * way round.
 *
 * LANG-RTL-2: on an Arabic portal, an English sentence the workspace wrote
 * (a post's title and text on its card and its page, a changelog entry's title
 * and text) keeps its full stop at its end, and its lines stay aligned with
 * the page, on the right.
 *
 * Languages plan, P4.2 (right to left): the portal and widget mirror like admin.
 * Admin's own check is admin-right-to-left.spec.ts.
 */
import type { Locator, Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { ticketApi } from '../../support/tickets'
import { withSettings } from '../../support/isolated-settings'
import {
  expectDocIn,
  hcLanguages,
  seedArticle,
  seedCollection,
  snap,
  visitorContext,
  words,
} from '../../support/languages'

test.describe.configure({ timeout: 90_000 })

/** The Previous and Next links of an article page in `locale`. */
function prevNext(page: Page, locale: string): { prev: Locator; next: Locator } {
  return {
    prev: page.getByRole('link', {
      name: new RegExp(words(locale, 'portal.hc.prevNext.previous')),
    }),
    next: page.getByRole('link', { name: new RegExp(words(locale, 'portal.hc.prevNext.next')) }),
  }
}

async function centreX(locator: Locator): Promise<number> {
  const box = await locator.boundingBox()
  if (!box) throw new Error('not laid out')
  return box.x + box.width / 2
}

/** The computed `scale` of a link's arrow icon. */
async function arrowScale(link: Locator): Promise<string> {
  return link.locator('svg').evaluate((svg) => getComputedStyle(svg).scale)
}

test.describe('help center pages mirror right to left', { tag: '@isolated' }, () => {
  test.beforeEach(() => {
    test.skip(!ISOLATED, ISOLATED_SKIP)
  })

  test(
    'LANG-RTL-1 an Arabic article puts Previous on the right pointing right and Next on the left; French the other way',
    { tag: '@core' },
    async ({ browser, marker }) => {
      await withSettings(hcLanguages({ main: 'en', extra: ['ar', 'fr'] }), async () => {
        const collection = await seedCollection({ name: `Guides ${marker}` })
        const articles = []
        for (const n of [1, 2, 3]) {
          articles.push(
            await seedArticle(collection, {
              title: `Step ${n} ${marker}`,
              body: `Step ${n} of the guide ${marker}`,
            })
          )
        }
        for (const [locale, tag] of [
          ['ar', 'ar-SA'],
          ['fr', 'fr-FR'],
        ] as const) {
          const context = await visitorContext(browser, tag)
          try {
            const page = await context.newPage()
            // The article with both neighbours.
            let links: { prev: Locator; next: Locator } | null = null
            for (const article of articles) {
              await page.goto(article.path(locale))
              await expectDocIn(page, locale)
              const both = prevNext(page, locale)
              await expect(page.getByRole('heading', { name: article.title })).toBeVisible({
                timeout: 20_000,
              })
              if ((await both.prev.count()) === 1 && (await both.next.count()) === 1) {
                links = both
                break
              }
            }
            expect(links, `an article with both neighbours in ${locale}`).not.toBeNull()
            const { prev, next } = links!
            await prev.scrollIntoViewIfNeeded()
            const rtl = locale === 'ar'
            if (rtl) {
              expect(await centreX(prev)).toBeGreaterThan(await centreX(next))
              expect(await arrowScale(prev)).toBe('-1 1')
              expect(await arrowScale(next)).toBe('-1 1')
            } else {
              expect(await centreX(prev)).toBeLessThan(await centreX(next))
              expect(await arrowScale(prev)).toBe('none')
            }
            await expect(prev).toHaveCSS('text-align', 'start')
            await expect(next).toHaveCSS('text-align', 'end')
            await snap(page, `rtl-${locale}-article-prev-next`)
          } finally {
            await context.close()
          }
        }
      })
    }
  )
})

/**
 * Where a sentence's first and last characters are drawn, and how far its
 * text sits from each side of its box. An English sentence read in its own
 * order draws its last character (the full stop) right of its first.
 */
async function drawnSentence(
  locator: Locator,
  sentence: string
): Promise<{ firstX: number; lastX: number; fromRight: number; fromLeft: number }> {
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

/** A post and a published changelog entry whose title and text are English sentences. */
async function seedEnglishSentences(
  playwright: Parameters<typeof ticketApi>[0],
  baseURL: string | undefined,
  marker: string
): Promise<{
  post: { id: string; boardSlug: string; title: string; text: string }
  entry: { id: string; title: string; text: string }
}> {
  const api = await ticketApi(playwright, baseURL)
  try {
    const boards = (await (await api.get('/api/v1/boards')).json()) as {
      data: Array<{ id: string; slug: string }>
    }
    const post = {
      title: `Would you add dark mode ${marker}?`,
      text: `Would happily pay extra for it ${marker}.`,
    }
    // A seeded public board; other specs add boards visitors cannot see.
    const board = boards.data.find((b) => b.slug === 'features') ?? boards.data[0]
    const created = await api.post('/api/v1/posts', {
      data: { boardId: board.id, title: post.title, content: post.text },
    })
    expect(created.status(), await created.text()).toBe(201)
    const { data } = (await created.json()) as { data: { id: string } }
    const entry = {
      title: `Dark mode is here ${marker}.`,
      text: `Let the system preference decide ${marker}.`,
    }
    const published = await api.post('/api/v1/changelog', {
      data: { title: entry.title, content: entry.text, publishedAt: new Date().toISOString() },
    })
    expect(published.status(), await published.text()).toBe(201)
    const { data: entryData } = (await published.json()) as { data: { id: string } }
    return {
      post: { ...post, id: data.id, boardSlug: board.slug },
      entry: { ...entry, id: entryData.id },
    }
  } finally {
    await api.dispose()
  }
}

test.describe('what people wrote reads in its own order on visitor pages', () => {
  test(
    'LANG-RTL-2 on an Arabic portal an English title or text keeps its end punctuation at its end, aligned right',
    { tag: '@core' },
    async ({ browser, playwright, baseURL, marker }) => {
      const { post, entry } = await seedEnglishSentences(playwright, baseURL, marker)
      for (const [locale, tag] of [
        ['ar', 'ar-SA'],
        ['en', 'en-US'],
      ] as const) {
        const context = await visitorContext(browser, tag)
        try {
          const page = await context.newPage()
          const check = async (where: string, locator: Locator, sentence: string) => {
            await expect(locator, where).toBeVisible({ timeout: 20_000 })
            const drawn = await drawnSentence(locator, sentence)
            expect(drawn.lastX, `${locale} ${where}: the end mark after the words`).toBeGreaterThan(
              drawn.firstX
            )
            const edge = locale === 'ar' ? drawn.fromRight : drawn.fromLeft
            expect(edge, `${locale} ${where}: aligned with the page`).toBeLessThan(2)
          }

          // The marker's run id is one word the search finds.
          const runWord = marker.split('-').at(-2) ?? marker
          await page.goto(`/?search=${encodeURIComponent(runWord)}&sort=new`)
          await expectDocIn(page, locale)
          const card = page.locator('h3').filter({ hasText: post.title })
          await check('post card title', card, post.title)
          await check('post card text', page.locator('p').filter({ hasText: post.text }), post.text)

          await page.goto(`/b/${post.boardSlug}/posts/${post.id}`)
          await check(
            'post page title',
            page.locator('h1').filter({ hasText: post.title }),
            post.title
          )
          await check('post page text', page.locator('p').filter({ hasText: post.text }), post.text)

          await page.goto('/changelog')
          await check(
            'changelog title',
            page.locator('h2').filter({ hasText: entry.title }),
            entry.title
          )
          await check(
            'changelog text',
            page.locator('p').filter({ hasText: entry.text }),
            entry.text
          )

          await page.goto(`/changelog/${entry.id}`)
          await check(
            'changelog entry title',
            page.locator('h1').filter({ hasText: entry.title }),
            entry.title
          )
          await check(
            'changelog entry text',
            page.locator('p').filter({ hasText: entry.text }),
            entry.text
          )
          if (locale === 'ar') await snap(page, 'rtl-ar-changelog-entry-english')
        } finally {
          await context.close()
        }
      }
    }
  )
})
