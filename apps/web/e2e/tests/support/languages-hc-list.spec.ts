/**
 * The article list's languages and collection names per language (area
 * LANG-HCL): each row shows its language codes with their state, region
 * tags included (PT-BR, ZH-TW); the "Languages" filter finds articles with a
 * language behind and articles missing one, and is not offered when the help
 * center has one language; a collection is named in Arabic and Traditional
 * Chinese from its dialog, readers see those names at /hc/<locale>, and
 * clearing one gives the English name back.
 *
 * Set E2E_GALLERY_DIR to also save a screenshot of each screen there.
 */
import type { Page } from '@playwright/test'
import { fromUuid } from '@quackback/ids'
import { test, expect } from '../../support/fixtures'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { withSettings } from '../../support/isolated-settings'
import { waitForHydration } from '../../utils/helpers'
import {
  asVisitor,
  collectionRow,
  expectDocIn,
  hcLanguages,
  seedCollection,
  snap,
} from '../../support/languages'
import { seedRevisedArticle, seedVersion } from '../../support/hc-translations'

test.describe.configure({ timeout: 120_000 })

const EXTRA = ['ar', 'pt-br', 'zh-tw']

/** The list row of one article. */
const listRow = (page: Page, title: string) =>
  page.locator('div.group', { has: page.getByText(title, { exact: true }) })

test.describe('the article list and collections in each language', { tag: '@isolated' }, () => {
  test.beforeEach(() => {
    test.skip(!ISOLATED, ISOLATED_SKIP)
  })

  test(
    'LANG-HCL-1 the list shows AR, PT-BR and ZH-TW per article and filters To review and Missing a language',
    { tag: '@nightly' },
    async ({ asPerson, marker }) => {
      const collection = await seedCollection({ name: `Languages list ${marker}` })
      const seed = async (name: string, versions: Record<string, number | 'draft'>) => {
        const article = await seedRevisedArticle(collection, {
          title: `${name} ${marker}`,
          body: `${name} body.`,
          revision: 2,
        })
        for (const [locale, from] of Object.entries(versions)) {
          await seedVersion(article, locale, {
            title: `${name} ${locale} ${marker}`,
            body: `${name} ${locale}.`,
            status: from === 'draft' ? 'draft' : 'published',
            sourceRevision: from === 'draft' ? 2 : from,
          })
        }
        return article
      }
      const complete = await seed('Complete', { ar: 2, 'pt-br': 2, 'zh-tw': 'draft' })
      const behind = await seed('Behind', { ar: 2, 'pt-br': 2, 'zh-tw': 1 })
      const missing = await seed('Missing', { ar: 2, 'zh-tw': 2 })
      const categoryId = fromUuid('kb_category', collection.uuid)

      await withSettings(hcLanguages({ extra: EXTRA }), async () => {
        const page = await asPerson('admin')
        await page.goto(`/admin/help-center?category=${categoryId}`)
        await expect(page.getByText(complete.title, { exact: true })).toBeVisible({
          timeout: 20_000,
        })
        const codes = (title: string) => listRow(page, title).getByLabel('Languages')
        await expect(codes(complete.title)).toHaveText('ARPT-BRZH-TW')
        await expect(codes(complete.title).locator('[data-state="published"]')).toHaveCount(2)
        await expect(codes(complete.title).locator('[data-state="draft"]')).toHaveCount(1)
        await expect(codes(behind.title).locator('[data-state="needs_update"]')).toHaveCount(1)
        await expect(codes(missing.title).locator('[data-state="missing"]')).toHaveCount(1)
        await expect(
          codes(missing.title).locator('[title="Português (Brasil): not translated"]')
        ).toHaveCount(1)
        await snap(page, 'hcl-list-language-codes')

        const toReview = page.getByText('To review', { exact: true }).first()
        await waitForHydration(toReview)
        await toReview.click()
        await expect(page).toHaveURL(/languages=to_review/)
        await expect(page.getByText(behind.title, { exact: true })).toBeVisible()
        // Its Chinese version is a draft.
        await expect(page.getByText(complete.title, { exact: true })).toBeVisible()
        await expect(page.getByText(missing.title, { exact: true })).toHaveCount(0)
        await snap(page, 'hcl-filter-to-review')

        await page.getByText('Missing a language', { exact: true }).click()
        await expect(page).toHaveURL(/languages=missing/)
        await expect(page.getByText(missing.title, { exact: true })).toBeVisible()
        await expect(page.getByText(complete.title, { exact: true })).toHaveCount(0)
        await expect(page.getByText(behind.title, { exact: true })).toHaveCount(0)
        await snap(page, 'hcl-filter-missing')
      })

      // One language only: no codes, and no Languages filter.
      await withSettings(hcLanguages({ extra: [] }), async () => {
        const page = await asPerson('admin')
        await page.goto(`/admin/help-center?category=${categoryId}`)
        await expect(page.getByText(complete.title, { exact: true })).toBeVisible({
          timeout: 20_000,
        })
        await expect(page.getByText('Missing a language', { exact: true })).toHaveCount(0)
        await expect(listRow(page, complete.title).getByLabel('Languages')).toHaveCount(0)
      })
    }
  )

  test(
    'LANG-HCL-2 a collection named in Arabic and Traditional Chinese from its dialog reads so at /hc/ar and /hc/zh-tw; Clear gives the English name back',
    { tag: '@core' },
    async ({ asPerson, browser, marker }) => {
      const collection = await seedCollection({ name: `Getting started ${marker}` })
      await seedRevisedArticle(collection, { title: `Welcome ${marker}`, body: 'Hello.' })
      const arabic = `البدء ${marker}`
      const chinese = `開始使用 ${marker}`
      await withSettings(hcLanguages({ extra: EXTRA }), async () => {
        const page = await asPerson('admin')
        await page.goto(`/admin/help-center?category=${fromUuid('kb_category', collection.uuid)}`)
        const row = page.getByRole('treeitem').filter({ hasText: collection.name })
        await waitForHydration(row.getByRole('button').first())
        await row.hover()
        await row.getByRole('button', { name: 'Edit category' }).click()
        const dialog = page.getByRole('dialog', { name: 'Edit category' })
        const bar = dialog.getByRole('tablist', { name: 'Collection languages' })
        await expect(bar.getByRole('tab')).toHaveText(['العربية', 'Português (Brasil)', '繁體中文'])
        await expect(bar.locator('[data-state="missing"]')).toHaveCount(3)

        await expect(dialog.getByLabel('Name in العربية')).toHaveCSS('direction', 'rtl')
        await expect(dialog.getByLabel('Description in العربية')).toHaveAttribute('lang', 'ar')
        await dialog.getByLabel('Name in العربية').fill(arabic)
        await dialog.getByRole('button', { name: 'Save العربية name' }).click()
        await expect(
          bar.getByRole('tab', { name: 'العربية' }).locator('[data-state="published"]')
        ).toHaveCount(1)
        await bar.getByRole('tab', { name: '繁體中文' }).click()
        await expect(dialog.getByLabel('Name in 繁體中文')).toHaveValue('')
        await expect(dialog.getByLabel('Name in 繁體中文')).toHaveCSS('direction', 'ltr')
        await dialog.getByLabel('Name in 繁體中文').fill(chinese)
        await dialog.getByRole('button', { name: 'Save 繁體中文 name' }).click()
        await expect(bar.locator('[data-state="published"]')).toHaveCount(2)
        await snap(page, 'hcl-collection-dialog-languages')
        await expect
          .poll(async () => (await collectionRow(collection.uuid)).versions)
          .toEqual({
            ar: arabic,
            'zh-tw': chinese,
          })

        await asVisitor(browser, 'en-US', async (reader) => {
          await reader.goto('/hc/ar')
          await expectDocIn(reader, 'ar')
          await expect(reader.getByRole('link', { name: new RegExp(arabic) })).toBeVisible()
          await snap(reader, 'hcl-reader-arabic-collection')
          await reader.goto('/hc/zh-tw')
          await expectDocIn(reader, 'zh-tw')
          await expect(reader.getByRole('link', { name: new RegExp(chinese) })).toBeVisible()
          // Brazilian Portuguese has no name: the English one.
          await reader.goto('/hc/pt-br')
          await expect(
            reader.getByRole('link', { name: new RegExp(collection.name) })
          ).toBeVisible()
        })

        await bar.getByRole('tab', { name: 'العربية' }).click()
        await expect(dialog.getByLabel('Name in العربية')).toHaveValue(arabic)
        await dialog.getByRole('button', { name: 'Clear' }).click()
        await expect(dialog.getByLabel('Name in العربية')).toHaveValue('')
        await expect
          .poll(async () => (await collectionRow(collection.uuid)).versions)
          .toEqual({
            'zh-tw': chinese,
          })
        await asVisitor(browser, 'en-US', async (reader) => {
          await reader.goto('/hc/ar')
          await expect(
            reader.getByRole('link', { name: new RegExp(collection.name) })
          ).toBeVisible()
          await expect(reader.getByText(arabic)).toHaveCount(0)
        })
      })
    }
  )
})
