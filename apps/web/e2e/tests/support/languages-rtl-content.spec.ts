/**
 * Help center text in a known language reads in that language's direction
 * (area LANG-RTL, after languages-rtl-walk.spec.ts).
 *
 * LANG-RTL-10 (isolated): an Arabic article whose title and first paragraph
 * open with a Latin word ("API", "Slack") still reads right to left for an
 * Arabic visitor: the article's language decides its direction, not its
 * first letter. Checked on an Arabic help center (the article page, the
 * collection's article list, and the Arabic widget's collection list and
 * article view), then for an Arabic translation of an English help center's
 * article (its page in Arabic and the Arabic widget). A paragraph that opens
 * with Arabic reads right to left too.
 *
 * Text whose language is not known (what people wrote in posts, comments and
 * settings) still reads by its first letter: LANG-RTL-7 holds that.
 *
 * Languages plan, P4.2 (right to left): the portal and widget mirror like admin.
 *
 * Each test runs once per right-to-left visitor language
 * (RTL_VISITOR_LANGUAGES in support/languages.ts): Arabic keeps the bare test
 * id, the others add their code (LANG-RTL-1-he).
 */
import type { FrameLocator, Locator, Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { withSettings } from '../../support/isolated-settings'
import { supportDb } from '../../support/db'
import {
  expectDocIn,
  hcLanguages,
  openWidgetAt,
  rtlTestId,
  RTL_VISITOR_LANGUAGES,
  seedArticle,
  seedCollection,
  snap,
  translateArticle,
  visitorContext,
} from '../../support/languages'
import { drawnSentence, runWord } from '../../support/written-text'

/**
 * Expect `text`, inside `locator`, to be laid out right to left: its first
 * character right of its last. Soft, so a run names every place at once.
 */
async function expectRightToLeft(where: string, locator: Locator, text: string): Promise<void> {
  await expect(locator.first(), where).toBeVisible({ timeout: 20_000 })
  await expect.soft
    .poll(
      async () => {
        const drawn = await drawnSentence(locator.first(), text)
        return drawn.firstX > drawn.lastX
      },
      { message: `${where}: "${text}" reads right to left`, timeout: 5_000 }
    )
    .toBe(true)
}

/** The article view in the Arabic widget: its title and its Latin-led paragraph. */
async function widgetArticle(
  page: Page,
  slug: string,
  title: string,
  paragraph: string
): Promise<FrameLocator> {
  const widget = await openWidgetAt(page, { articleId: slug })
  await expect(widget.locator('html')).toHaveAttribute('dir', 'rtl', { timeout: 20_000 })
  await expectRightToLeft(
    'widget article title',
    widget.getByRole('heading', { name: title }),
    title
  )
  // Its open-in-portal icon follows it on the widget's side: left of the title.
  const heading = widget.getByRole('heading', { name: title })
  const icon = widget.getByRole('button').filter({ has: heading }).locator('svg').first()
  const [iconBox, titleBox] = [await icon.boundingBox(), await heading.boundingBox()]
  expect
    .soft(
      iconBox && titleBox ? iconBox.x + iconBox.width <= titleBox.x + 1 : null,
      'widget article title: the icon sits left of the title'
    )
    .toBe(true)
  await expectRightToLeft(
    'widget article paragraph opening with a Latin word',
    widget.locator('p', { hasText: paragraph }),
    paragraph
  )
  return widget
}

test.describe('help center text in a known language', { tag: '@isolated' }, () => {
  test.beforeEach(() => {
    test.skip(!ISOLATED, ISOLATED_SKIP)
  })

  for (const language of RTL_VISITOR_LANGUAGES) {
    test(`${rtlTestId('LANG-RTL-10', language)} an article in ${language.name} whose title and paragraph open with a Latin word reads right to left`, async ({
      browser,
      marker,
    }) => {
      test.setTimeout(240_000)
      const word = runWord(marker)
      const title = `API ${language.words.accessKeys} ${word}.`
      const latinLed = `${language.words.slackLed} ${word}.`
      const ownLed = `${language.words.ownLed} ${word}.`
      const sql = supportDb()
      const widgetHelp = { widget_config: { 'tabs.help': true } }

      // An Arabic help center.
      await withSettings({ ...hcLanguages({ main: language.code }), ...widgetHelp }, async () => {
        const collection = await seedCollection({
          name: `${language.words.billing} ${word}`,
          locale: language.code,
        })
        const article = await seedArticle(collection, {
          title,
          body: latinLed,
          locale: language.code,
        })
        await sql`UPDATE kb_articles SET content_json = ${sql.json({
          type: 'doc',
          content: [
            { type: 'paragraph', content: [{ type: 'text', text: latinLed }] },
            { type: 'paragraph', content: [{ type: 'text', text: ownLed }] },
          ],
        })} WHERE id = ${article.uuid}`
        const context = await visitorContext(browser, language.tag)
        try {
          const page = await context.newPage()

          // The article page: its title and both paragraphs.
          await page.goto(article.path(language.code))
          await expectDocIn(page, language.code)
          await expectRightToLeft(
            'article title',
            page.getByRole('heading', { level: 1, name: title }),
            title
          )
          await expectRightToLeft(
            'article paragraph opening with a Latin word',
            page.locator('p', { hasText: latinLed }),
            latinLed
          )
          await expectRightToLeft(
            'article paragraph opening with its own script',
            page.locator('p', { hasText: ownLed }),
            ownLed
          )
          await snap(page, `e2e-${language.code}-article-latin-led-title`)

          // The collection's list of articles.
          await page.goto(`/hc/${language.code}/collections/${collection.urlId}-${collection.slug}`)
          await expectRightToLeft(
            'article in the collection list',
            page.getByText(title, { exact: true }),
            title
          )

          // The Arabic widget: the collection's list, then the article.
          const widget = await openWidgetAt(page, { view: 'help' })
          await expect(widget.locator('html')).toHaveAttribute('dir', 'rtl', { timeout: 20_000 })
          await widget.getByRole('button', { name: collection.name }).first().click()
          await expectRightToLeft(
            'widget collection list',
            widget.getByRole('heading', { name: title }),
            title
          )
          await widgetArticle(page, article.slug, title, latinLed)
          await snap(page, `e2e-${language.code}-widget-article-latin-led-title`)
        } finally {
          await context.close()
          await sql`DELETE FROM kb_articles WHERE id = ${article.uuid}`
          await sql`DELETE FROM kb_categories WHERE id = ${collection.uuid}`
        }
      })

      // An English help center with an Arabic version of an article.
      await withSettings(
        { ...hcLanguages({ main: 'en', extra: [language.code] }), ...widgetHelp },
        async () => {
          const collection = await seedCollection({ name: `Billing ${word}` })
          const article = await seedArticle(collection, {
            title: `API keys ${word}.`,
            body: `Slack pings you on every reply ${word}.`,
          })
          await translateArticle(article, language.code, { title, body: latinLed })
          const context = await visitorContext(browser, language.tag)
          try {
            const page = await context.newPage()
            await page.goto(article.path(language.code))
            await expectDocIn(page, language.code)
            await expectRightToLeft(
              'translated article title',
              page.getByRole('heading', { level: 1, name: title }),
              title
            )
            await expectRightToLeft(
              'translated article paragraph opening with a Latin word',
              page.locator('p', { hasText: latinLed }),
              latinLed
            )
            await widgetArticle(page, article.slug, title, latinLed)
          } finally {
            await context.close()
            await sql`DELETE FROM kb_articles WHERE id = ${article.uuid}`
            await sql`DELETE FROM kb_categories WHERE id = ${collection.uuid}`
          }
        }
      )
    })
  }
})
