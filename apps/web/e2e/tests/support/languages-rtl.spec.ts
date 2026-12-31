/**
 * Right to left on visitor pages (area LANG-RTL): in an Arabic help center
 * article, Previous sits at the start (the right) with its arrow pointing
 * right, and Next at the end (the left) pointing left; in French, the other
 * way round.
 *
 * LANG-RTL-6: on an English help center's home, an Arabic visitor's page is
 * right to left (its headings and collection cards start on the right), while
 * each collection name and popular article is marked English and reads left
 * to right.
 *
 * LANG-RTL-2: on an Arabic portal, an English sentence the workspace wrote
 * (a post's title, text and tag on its card, its title, text and a comment on
 * its page, a changelog entry's title, text and linked post on the list and
 * its own page) keeps its full stop at its end, and its lines stay aligned
 * with the page, on the right. The widget and the status page are
 * languages-rtl-widget.spec.ts.
 *
 * Languages plan, P4.2 (right to left): the portal and widget mirror like admin.
 * Admin's own check is admin-right-to-left.spec.ts.
 *
 * Each test runs once per right-to-left visitor language
 * (RTL_VISITOR_LANGUAGES in support/languages.ts): Arabic keeps the bare test
 * id, the others add their code (LANG-RTL-1-he).
 */
import type { Locator, Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { expectReadsInOrder, runWord, seedEnglishSentences } from '../../support/written-text'
import { withSettings } from '../../support/isolated-settings'
import { supportDb } from '../../support/db'
import {
  asVisitor,
  expectDocIn,
  hcLanguages,
  rtlTestId,
  RTL_LOCALES,
  RTL_VISITOR_LANGUAGES,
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

  for (const language of RTL_VISITOR_LANGUAGES) {
    test(
      `${rtlTestId('LANG-RTL-1', language)} an article in ${language.name} puts Previous on the right pointing right and Next on the left; French the other way`,
      { tag: '@core' },
      async ({ browser, marker }) => {
        await withSettings(hcLanguages({ main: 'en', extra: [language.code, 'fr'] }), async () => {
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
            [language.code, language.tag],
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
              const rtl = RTL_LOCALES.has(locale)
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
  }
})

test.describe('the help center home reads in the visitor language', { tag: '@isolated' }, () => {
  test.beforeEach(() => {
    test.skip(!ISOLATED, ISOLATED_SKIP)
  })

  for (const language of RTL_VISITOR_LANGUAGES) {
    test(
      `${rtlTestId('LANG-RTL-6', language)} on an English help center a visitor reading ${language.name} gets a right-to-left home, with each collection and article marked English`,
      { tag: '@core' },
      async ({ browser, marker }) => {
        await withSettings(hcLanguages({ main: 'en' }), async () => {
          const word = runWord(marker)
          const collection = await seedCollection({ name: `Guides ${word}.` })
          const description = `Payments and invoices ${word}.`
          await supportDb()`UPDATE kb_categories SET description = ${description} WHERE id = ${collection.uuid}`
          const article = await seedArticle(collection, {
            title: `Getting started ${word}.`,
            body: `Step one of the guide ${word}.`,
          })
          // First in the popular list.
          await supportDb()`UPDATE kb_articles SET view_count = 1000000 WHERE id = ${article.uuid}`
          try {
            for (const [locale, browserTag] of [
              [language.code, language.tag],
              ['en', 'en-US'],
            ] as const) {
              const rtl = RTL_LOCALES.has(locale)
              await asVisitor(browser, browserTag, async (page) => {
                await page.goto('/hc')
                await expectDocIn(page, locale)
                const width = page.viewportSize()!.width
                // The page's own headings sit at the start: the right in Arabic.
                for (const key of [
                  'portal.hc.home.browseByTopic',
                  'portal.hc.popularArticles.title',
                ]) {
                  const heading = page.getByRole('heading', { name: words(locale, key) })
                  await expect(heading).toBeVisible({ timeout: 20_000 })
                  // Where its words are drawn: a heading's own box can span the page.
                  const centre = await heading.evaluate((el) => {
                    const range = document.createRange()
                    range.selectNodeContents(el)
                    const box = range.getBoundingClientRect()
                    return box.x + box.width / 2
                  })
                  if (rtl) expect(centre, `${locale} ${key}`).toBeGreaterThan(width / 2)
                  else expect(centre, `${locale} ${key}`).toBeLessThan(width / 2)
                }
                const name = page.getByRole('heading', { name: collection.name })
                const title = page.getByText(article.title, { exact: true })
                if (rtl) {
                  // Marked English with its direction, read in its own order,
                  // aligned with the page.
                  for (const text of [name, title]) {
                    await expect(text).toHaveAttribute('lang', 'en')
                    await expect(text).toHaveAttribute('dir', 'ltr')
                  }
                  // The card follows the page: its icon at the start, right of the name.
                  const card = page.getByRole('link').filter({ has: name })
                  expect(await centreX(card.locator('svg').first())).toBeGreaterThan(
                    await centreX(name)
                  )
                } else {
                  // Its language is known, so it is marked on an English page too.
                  await expect(name).toHaveAttribute('lang', 'en')
                }
                await expectReadsInOrder(`${locale} collection name`, name, collection.name, {
                  rtl,
                  orderOnly: true,
                })
                // The title fills its row: flush with the page's side, so beside its icon.
                await expectReadsInOrder(`${locale} popular article`, title, article.title, { rtl })
                await expectReadsInOrder(
                  `${locale} collection description`,
                  page.getByText(description, { exact: true }),
                  description,
                  { rtl }
                )
                if (rtl) await snap(page, `rtl-${language.code}-help-center-home-english`)
              })
            }
          } finally {
            await supportDb()`UPDATE kb_articles SET view_count = 0 WHERE id = ${article.uuid}`
          }
        })
      }
    )
  }
})

test.describe('what people wrote reads in its own order on visitor pages', () => {
  for (const language of RTL_VISITOR_LANGUAGES) {
    test(
      `${rtlTestId('LANG-RTL-2', language)} on a portal in ${language.name} an English title or text keeps its end punctuation at its end, aligned right`,
      { tag: '@core' },
      async ({ browser, playwright, baseURL, marker }) => {
        const { post, comment, tag, entry } = await seedEnglishSentences(
          playwright,
          baseURL,
          marker
        )
        for (const [locale, browserTag] of [
          [language.code, language.tag],
          ['en', 'en-US'],
        ] as const) {
          const context = await visitorContext(browser, browserTag)
          try {
            const page = await context.newPage()
            const rtl = RTL_LOCALES.has(locale)
            const check = (where: string, locator: Locator, sentence: string, orderOnly = false) =>
              expectReadsInOrder(`${locale} ${where}`, locator, sentence, { rtl, orderOnly })

            await page.goto(`/?search=${encodeURIComponent(runWord(marker))}&sort=new`)
            await expectDocIn(page, locale)
            await check(
              'post card title',
              page.locator('h3').filter({ hasText: post.title }),
              post.title
            )
            await check(
              'post card text',
              page.locator('p').filter({ hasText: post.text }),
              post.text
            )
            // A tag is a pill: its padding keeps it off the edge, so only its order counts.
            await check('post card tag', page.getByText(tag.name, { exact: true }), tag.name, true)

            await page.goto(`/b/${post.boardSlug}/posts/${post.id}`)
            await check(
              'post page title',
              page.locator('h1').filter({ hasText: post.title }),
              post.title
            )
            await check(
              'post page text',
              page.locator('p').filter({ hasText: post.text }),
              post.text
            )
            await check('comment', page.getByText(comment, { exact: true }), comment)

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
            await check(
              'changelog linked post',
              page.locator('span').filter({ hasText: post.title }).last(),
              post.title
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
            await check(
              'changelog entry linked post',
              page.locator('span').filter({ hasText: post.title }).last(),
              post.title
            )
            if (rtl) await snap(page, `rtl-${language.code}-changelog-entry-english`)
          } finally {
            await context.close()
          }
        }
      }
    )
  }
})
