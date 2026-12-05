/**
 * The changelog in more than one language (area LANG-CL): an entry has a
 * version per language with its own draft or published state, and a reader
 * gets the published version in their language, else the entry's own text,
 * named, with a notice when the changelog offers their language.
 *
 * Each test turns on the changelog's languages for the whole workspace, so
 * they run in the support-isolated job.
 *
 * Set E2E_GALLERY_DIR to also save a screenshot of each result there.
 */
import { generateId, toUuid } from '@quackback/ids'
import type { Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { ISOLATED } from '../../support/automation'
import { supportDb } from '../../support/db'
import { withSettings, type SettingsPatch } from '../../support/isolated-settings'
import { asVisitor, openWidgetAt, snap, words } from '../../support/languages'

/** English main language; the changelog offers German and French. */
const CHANGELOG_LANGUAGES: SettingsPatch = {
  feature_flags: { changelog: true },
  language_config: { mainLanguage: 'en', changelogLanguages: ['de', 'fr'] },
  widget_config: { 'tabs.changelog': true },
}

/** A published English entry, and its id. */
async function seedEntry(title: string, body: string): Promise<string> {
  const id = generateId('changelog')
  await supportDb()`INSERT INTO changelog_entries (id, title, content, published_at, locale)
    VALUES (${toUuid(id)}, ${title}, ${body}, NOW() - interval '1 minute', 'en')`
  return id
}

/** A version of an entry in one language. */
async function seedVersion(
  entryId: string,
  locale: string,
  text: { title: string; body: string; status: 'draft' | 'published' }
): Promise<void> {
  await supportDb()`INSERT INTO changelog_entry_translations
      (id, changelog_entry_id, locale, title, content, status)
    VALUES (${toUuid(generateId('changelog_translation'))}, ${toUuid(entryId)}, ${locale},
            ${text.title}, ${text.body}, ${text.status})`
}

const notice = (page: Page) => page.getByTestId('changelog-fallback-notice')

test.describe('the changelog in more than one language', () => {
  test.skip(!ISOLATED, "turns on the workspace's changelog languages; runs in support-isolated")

  test(
    'LANG-CL-1 a published German version shows to a German reader on the portal and in the widget; a French reader sees English with the notice',
    { tag: ['@core', '@isolated'] },
    async ({ browser, marker }) => {
      await withSettings(CHANGELOG_LANGUAGES, async () => {
        const english = `Dark mode ${marker}`
        const german = `Dunkelmodus ${marker}`
        const entryId = await seedEntry(english, 'Dark mode is here.')
        await seedVersion(entryId, 'de', {
          title: german,
          body: 'Der Dunkelmodus ist da.',
          status: 'published',
        })
        // A French draft never reaches readers.
        await seedVersion(entryId, 'fr', {
          title: `Brouillon ${marker}`,
          body: 'Brouillon.',
          status: 'draft',
        })

        await asVisitor(browser, 'de-DE', async (page) => {
          await page.goto('/changelog')
          await expect(page.getByRole('heading', { name: german })).toBeVisible()
          await expect(page.getByText(english)).toHaveCount(0)

          await page.goto(`/changelog/${entryId}`)
          await expect(page.getByRole('heading', { level: 1, name: german })).toBeVisible()
          await expect(page.getByText('Der Dunkelmodus ist da.')).toBeVisible()
          await expect(notice(page)).toHaveCount(0)
          await snap(page, 'lang-cl-1-portal-de')

          const widget = await openWidgetAt(page, { view: 'changelog', entryId }, { locale: 'de' })
          await expect(widget.getByText(german)).toBeVisible({ timeout: 20_000 })
          await expect(widget.getByText('Der Dunkelmodus ist da.')).toBeVisible()
          await expect(widget.getByTestId('changelog-fallback-notice')).toHaveCount(0)
          await snap(page, 'lang-cl-1-widget-de')
        })

        await asVisitor(browser, 'fr-FR', async (page) => {
          const fallback = words('fr', 'portal.changelog.entry.fallback', { language: 'English' })

          await page.goto('/changelog')
          const card = page.locator('article').filter({ hasText: english })
          await expect(card).toBeVisible()
          await expect(card.getByTestId('changelog-language-label')).toHaveText('English')
          await expect(page.getByText(`Brouillon ${marker}`)).toHaveCount(0)

          await page.goto(`/changelog/${entryId}`)
          await expect(page.getByRole('heading', { level: 1, name: english })).toBeVisible()
          await expect(notice(page)).toHaveText(fallback)
          await expect(page.locator('div[lang="en"] > h1')).toHaveText(english)
          await snap(page, 'lang-cl-1-portal-fr')

          const widget = await openWidgetAt(page, { view: 'changelog', entryId }, { locale: 'fr' })
          await expect(widget.getByText(english)).toBeVisible({ timeout: 20_000 })
          await expect(widget.getByTestId('changelog-fallback-notice')).toHaveText(
            words('fr', 'widget.changelogDetail.fallback', { language: 'English' })
          )
          await snap(page, 'lang-cl-1-widget-fr')
        })
      })
    }
  )
})
