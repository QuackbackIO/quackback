/**
 * Feedback posts in the reader's language in the widget and on the portal's
 * roadmap (area LANG-POST): the widget's feedback list and post follow the
 * host page's language, not the browser's, including a language with a
 * region (pt-BR); and roadmap cards show the translated title.
 *
 * Translation is a workspace-wide setting, so these run in support-isolated.
 * The fake AI answers each translation with the same French words whatever
 * language was asked; the language the page marks them with is what the
 * request asked for.
 *
 * Set E2E_GALLERY_DIR to also save a screenshot of each screen there.
 */
import type { Browser, BrowserContext } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { ISOLATED } from '../../support/automation'
import { withSettings } from '../../support/isolated-settings'
import { catalogue, openWidgetAt, snap, words } from '../../support/languages'
import { runWord } from '../../support/written-text'
import {
  keptLocales,
  scriptFrench,
  seedGermanBoard,
  seedGermanRoadmap,
  translationCalls,
} from '../../support/post-translations'

const TRANSLATE_POSTS = {
  language_config: { mainLanguage: 'en', translatePosts: true },
  help_center_config: { 'locales.default': 'en', 'locales.additional': ['fr', 'de', 'pt-br'] },
}

/** A browser set to English: the host page alone asks for another language. */
async function englishBrowser(browser: Browser): Promise<BrowserContext> {
  return browser.newContext({
    locale: 'en-US',
    extraHTTPHeaders: { 'Accept-Language': 'en-US,en;q=0.9' },
  })
}

test.describe('feedback posts in the reader language, widget and roadmap', () => {
  test.skip(!ISOLATED, 'turns on post translation for the workspace; runs in support-isolated')

  test(
    'LANG-POST-2 the widget list and post follow the host page language, fr and pt-BR',
    { tag: ['@isolated', '@core'] },
    async ({ browser, playwright, baseURL, marker }) => {
      const board = await seedGermanBoard(playwright, baseURL, marker)
      const [first] = board.posts
      try {
        await scriptFrench(board, marker)
        await withSettings(TRANSLATE_POSTS, async () => {
          for (const [hostLocale, product, htmlLang] of [
            ['fr', 'fr', 'fr'],
            ['pt-BR', 'pt-br', 'pt-BR'],
          ] as const) {
            const context = await englishBrowser(browser)
            try {
              const page = await context.newPage()
              let widget = await openWidgetAt(page, { view: 'feedback' }, { locale: hostLocale })
              await widget
                .getByRole('button', { name: words(product, 'widget.home.popular.search.aria') })
                .click({ timeout: 20_000 })
              await widget
                .getByPlaceholder(words(product, 'widget.home.popular.search.placeholder'))
                .fill(runWord(marker))
              const listed = widget.locator('p').filter({ hasText: first.french.title })
              await expect(listed).toBeVisible({ timeout: 20_000 })
              await expect(listed).toHaveAttribute('lang', htmlLang)
              await snap(page, `lang-post-widget-list-${product}`)

              widget = await openWidgetAt(page, { postId: first.id }, { locale: hostLocale })
              const heading = widget.locator('h2').filter({ hasText: first.french.title })
              await expect(heading).toBeVisible({ timeout: 20_000 })
              await expect(heading).toHaveAttribute('lang', htmlLang)
              await expect(widget.getByText(first.french.body)).toBeVisible()
              const line = widget.getByTestId('post-translation-line')
              const name = new Intl.DisplayNames([htmlLang], { type: 'language' }).of('de') ?? 'de'
              await expect(line).toContainText(
                words(product, 'widget.postTranslation.translatedFrom', { language: name })
              )
              await snap(page, `lang-post-widget-post-${product}`)

              await line
                .getByRole('button', {
                  name: catalogue(product)['widget.postTranslation.showOriginal'],
                })
                .click()
              await expect(widget.locator('h2').filter({ hasText: first.title })).toBeVisible()
            } finally {
              await context.close()
            }
          }
          // One row per language the readers read in, never the browser's.
          expect(await keptLocales(first.id)).toEqual(['fr', 'pt-br'])
        })
      } finally {
        await board.remove()
      }
    }
  )

  test(
    'LANG-POST-3 roadmap cards show the translated title',
    { tag: ['@isolated'] },
    async ({ browser, playwright, baseURL, marker }) => {
      const board = await seedGermanBoard(playwright, baseURL, marker)
      const [first] = board.posts
      const roadmap = await seedGermanRoadmap(playwright, baseURL, board, runWord(marker))
      try {
        await scriptFrench(board, marker)
        await withSettings(TRANSLATE_POSTS, async () => {
          const context = await browser.newContext({
            locale: 'fr-FR',
            extraHTTPHeaders: { 'Accept-Language': 'fr-FR,fr;q=0.9' },
          })
          try {
            const page = await context.newPage()
            await page.goto(`/roadmap?roadmap=${roadmap.id}`)
            const card = page.locator('.roadmap-card').filter({ hasText: first.french.title })
            await expect(card).toBeVisible({ timeout: 20_000 })
            await expect(card.getByText(first.french.title)).toHaveAttribute('lang', 'fr')
            await expect(page.getByText(first.title)).toHaveCount(0)
            await snap(page, 'lang-post-roadmap-fr')
            expect((await translationCalls(marker)).titles).toBe(1)
          } finally {
            await context.close()
          }
        })
      } finally {
        await roadmap.remove()
        await board.remove()
      }
    }
  )
})
