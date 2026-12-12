/**
 * Feedback posts in the reader's language on the portal (area LANG-POST): a
 * German post read in French shows French titles on the board and a French
 * title and body on its page, with the original one click away and that
 * choice remembered; nothing is asked with the setting off; past the AI
 * allowance the original shows with Translate while kept translations still
 * show; the server-rendered page never carries a translation; and an
 * admin turns it on on Settings > Languages.
 *
 * Translation is a workspace-wide setting, so the specs that turn it on run
 * in support-isolated. The workspace's main language is English.
 *
 * Set E2E_GALLERY_DIR to also save a screenshot of each screen there.
 */
import type { Browser, Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { ISOLATED } from '../../support/automation'
import { bustSettingsCache, withSettings } from '../../support/isolated-settings'
import { catalogue, snap } from '../../support/languages'
import { supportDb } from '../../support/db'
import {
  boardSlug,
  frenchName,
  keepFrench,
  keptLocales,
  scriptFrench,
  seedGermanBoard,
  translationCalls,
} from '../../support/post-translations'

const TRANSLATE_POSTS = {
  language_config: { mainLanguage: 'en', translatePosts: true },
  help_center_config: { 'locales.default': 'en', 'locales.additional': ['fr', 'de'] },
}
const fr = catalogue('fr')

/**
 * Server function requests that name the post: the translation calls. LANG-POST-1
 * sees them, so LANG-POST-4's empty list means nothing was asked.
 */
function watchAsks(page: Page, postId: string): string[] {
  const asked: string[] = []
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/_serverFn/')) {
      if ((request.postData() ?? '').includes(postId)) asked.push(request.url())
    }
  })
  return asked
}

async function frenchVisitor(browser: Browser): Promise<Page> {
  const context = await browser.newContext({
    locale: 'fr-FR',
    extraHTTPHeaders: { 'Accept-Language': 'fr-FR,fr;q=0.9' },
  })
  return context.newPage()
}

test.describe('feedback posts in the reader language', () => {
  test.skip(!ISOLATED, 'turns on post translation for the workspace; runs in support-isolated')

  test(
    'LANG-POST-1 a German post reads in French on the board and its page, and Show original is remembered',
    { tag: ['@isolated', '@core'] },
    async ({ browser, playwright, baseURL, marker }) => {
      const board = await seedGermanBoard(playwright, baseURL, marker)
      const [first, second] = board.posts
      try {
        await scriptFrench(board, marker)
        const slug = await boardSlug(board.id)
        await withSettings(TRANSLATE_POSTS, async () => {
          const page = await frenchVisitor(browser)
          const asked = watchAsks(page, first.id)
          await page.goto(`/?board=${slug}&sort=new`)
          const firstLink = page.getByRole('link', { name: first.french.title })
          await expect(firstLink).toBeVisible({ timeout: 20_000 })
          expect(asked.length).toBeGreaterThan(0)
          await expect(firstLink).toHaveAttribute('lang', 'fr')
          await expect(page.getByRole('link', { name: second.french.title })).toBeVisible()
          await snap(page, 'lang-post-board-fr')

          await firstLink.click()
          const heading = page.getByRole('heading', { level: 1 })
          await expect(heading).toHaveText(first.french.title, { timeout: 20_000 })
          await expect(heading).toHaveAttribute('lang', 'fr')
          await expect(page.getByText(first.french.body)).toBeVisible()
          const line = page.getByTestId('post-translation-line')
          await expect(line).toContainText(
            fr['widget.postTranslation.translatedFrom'].replace('{language}', frenchName('de'))
          )
          await snap(page, 'lang-post-page-fr')

          // The original, remembered across a reload and on the board.
          await line
            .getByRole('button', { name: fr['widget.postTranslation.showOriginal'] })
            .click()
          await expect(heading).toHaveText(first.title)
          await expect(page.getByText(first.body)).toBeVisible()
          await page.reload()
          await expect(
            page.getByRole('button', { name: fr['widget.postTranslation.showTranslation'] })
          ).toBeVisible({ timeout: 20_000 })
          await expect(page.getByRole('heading', { level: 1 })).toHaveText(first.title)
          await page.goto(`/?board=${slug}&sort=new`)
          await expect(page.getByRole('link', { name: second.title })).toBeVisible({
            timeout: 20_000,
          })
          await expect(page.getByRole('link', { name: second.french.title })).toHaveCount(0)

          // A post nobody has read in French yet: with originals chosen, its page
          // asks nothing, so no model call, and offers the translation instead.
          const askedForSecond = watchAsks(page, second.id)
          await page.goto(`/b/${slug}/posts/${second.id}`)
          await expect(page.getByRole('heading', { level: 1 })).toHaveText(second.title, {
            timeout: 20_000,
          })
          await page.waitForTimeout(1_500)
          expect(await translationCalls(marker)).toEqual({ titles: 1, bodies: 1 })
          expect(askedForSecond).toEqual([])
          await expect(
            page.getByRole('button', { name: fr['widget.postTranslation.showTranslation'] })
          ).toBeVisible()

          // And back to the translation.
          await page.goto(`/b/${slug}/posts/${first.id}`)
          await page
            .getByRole('button', { name: fr['widget.postTranslation.showTranslation'] })
            .click()
          await expect(page.getByRole('heading', { level: 1 })).toHaveText(first.french.title)

          // One model call for the titles and one for the page; the rest were kept.
          expect(await translationCalls(marker)).toEqual({ titles: 1, bodies: 1 })
          expect(await keptLocales(first.id)).toEqual(['fr'])
          await page.context().close()
        })
      } finally {
        await board.remove()
      }
    }
  )

  test(
    'LANG-POST-7 an admin turns post translation on on Settings > Languages, and a French reader then gets French titles',
    { tag: ['@isolated'] },
    async ({ browser, asPerson, playwright, baseURL, marker }) => {
      const board = await seedGermanBoard(playwright, baseURL, marker)
      const [first] = board.posts
      try {
        await scriptFrench(board, marker)
        const slug = await boardSlug(board.id)
        // withSettings puts the setting back however the test ends.
        // The switch works once there is a language to translate into.
        const off = {
          language_config: { translatePosts: false },
          help_center_config: { 'locales.additional': ['fr'] },
        }
        await withSettings(off, async () => {
          const admin = await asPerson('admin')
          await admin.goto('/admin/settings/languages')
          const toggle = admin.getByRole('switch', { name: 'Feedback posts' })
          await expect(toggle).toBeEnabled({ timeout: 20_000 })
          await expect(toggle).not.toBeChecked()
          // The page is server rendered: a click before hydration does nothing.
          await expect(async () => {
            await toggle.click()
            await expect(toggle).toBeChecked({ timeout: 2_000 })
          }).toPass({ timeout: 20_000 })
          await expect
            .poll(
              async () =>
                (await supportDb()`SELECT language_config FROM settings LIMIT 1`)[0]
                  .language_config as string,
              { timeout: 20_000 }
            )
            .toContain('"translatePosts":true')
          await snap(admin, 'lang-post-settings-on')

          const page = await frenchVisitor(browser)
          await page.goto(`/?board=${slug}&sort=new`)
          await expect(page.getByRole('link', { name: first.french.title })).toBeVisible({
            timeout: 20_000,
          })
          await page.context().close()
        })
      } finally {
        await board.remove()
      }
    }
  )

  test(
    'LANG-POST-5 past the AI allowance the original shows with Translate, and kept translations still show',
    { tag: ['@isolated'] },
    async ({ browser, playwright, baseURL, marker }) => {
      const board = await seedGermanBoard(playwright, baseURL, marker)
      const [kept, fresh] = board.posts
      const sql = supportDb()
      const [before] = await sql`SELECT tier_limits FROM settings LIMIT 1`
      try {
        await scriptFrench(board, marker)
        await keepFrench(kept)
        const slug = await boardSlug(board.id)
        // A one-token monthly allowance, already spent.
        await sql`UPDATE settings SET tier_limits = ${JSON.stringify({ aiTokensPerMonth: 1 })}`
        await sql`INSERT INTO ai_usage_log (id, pipeline_step, call_type, model, input_tokens,
            total_tokens, duration_ms, metadata)
          VALUES (gen_random_uuid(), 'post_translation', 'chat', 'fake-chat', 50, 50, 1,
            ${sql.json({ marker })})`
        await bustSettingsCache()
        await withSettings(TRANSLATE_POSTS, async () => {
          const page = await frenchVisitor(browser)
          await page.goto(`/?board=${slug}&sort=new`)
          await expect(page.getByRole('link', { name: kept.french.title })).toBeVisible({
            timeout: 20_000,
          })
          await expect(page.getByRole('link', { name: fresh.title })).toBeVisible()

          await page.goto(`/b/${slug}/posts/${fresh.id}`)
          const translate = page.getByRole('button', {
            name: fr['widget.postTranslation.translate'],
          })
          await expect(translate).toBeVisible({ timeout: 20_000 })
          await expect(page.getByRole('heading', { level: 1 })).toHaveText(fresh.title)
          await translate.click()
          await expect(page.getByRole('status')).toHaveText(
            fr['widget.postTranslation.unavailable']
          )
          await expect(page.getByRole('heading', { level: 1 })).toHaveText(fresh.title)
          await snap(page, 'lang-post-allowance-used')

          await page.goto(`/b/${slug}/posts/${kept.id}`)
          await expect(page.getByRole('heading', { level: 1 })).toHaveText(kept.french.title, {
            timeout: 20_000,
          })
          expect(await translationCalls(marker)).toEqual({ titles: 0, bodies: 0 })
          await page.context().close()
        })
      } finally {
        await sql`UPDATE settings SET tier_limits = ${before.tier_limits}`
        await sql`DELETE FROM ai_usage_log WHERE metadata->>'marker' = ${marker}`
        await bustSettingsCache()
        await board.remove()
      }
    }
  )

  test(
    'LANG-POST-6 the server-rendered board and post page carry the original only',
    { tag: ['@isolated'] },
    async ({ playwright, baseURL, marker }) => {
      const board = await seedGermanBoard(playwright, baseURL, marker)
      const [first] = board.posts
      try {
        await keepFrench(first)
        const slug = await boardSlug(board.id)
        await withSettings(TRANSLATE_POSTS, async () => {
          const http = await playwright.request.newContext({
            baseURL,
            extraHTTPHeaders: { 'Accept-Language': 'fr-FR,fr;q=0.9' },
          })
          try {
            for (const path of [`/?board=${slug}&sort=new`, `/b/${slug}/posts/${first.id}`]) {
              const res = await http.get(path)
              expect(res.status()).toBe(200)
              const html = await res.text()
              expect(html).toContain(first.title)
              expect(html).not.toContain(first.french.title)
              expect(html).not.toContain(first.french.body)
            }
          } finally {
            await http.dispose()
          }
        })
      } finally {
        await board.remove()
      }
    }
  )
})

test(
  'LANG-POST-4 with post translation off, a French reader gets the original and nothing is asked',
  { tag: ['@core'] },
  async ({ browser, playwright, baseURL, marker }) => {
    const board = await seedGermanBoard(playwright, baseURL, marker)
    const [first] = board.posts
    try {
      await scriptFrench(board, marker)
      const slug = await boardSlug(board.id)
      const page = await frenchVisitor(browser)
      const asked = watchAsks(page, first.id)
      await page.goto(`/?board=${slug}&sort=new`)
      await expect(page.getByRole('link', { name: first.title })).toBeVisible({ timeout: 20_000 })
      await page.goto(`/b/${slug}/posts/${first.id}`)
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(first.title, {
        timeout: 20_000,
      })
      await page.waitForTimeout(1_000)
      await expect(page.getByTestId('post-translation-line')).toHaveCount(0)
      expect(asked).toEqual([])
      expect(await translationCalls(marker)).toEqual({ titles: 0, bodies: 0 })
      expect(await keptLocales(first.id)).toEqual([])
      await page.context().close()
    } finally {
      await board.remove()
    }
  }
)
