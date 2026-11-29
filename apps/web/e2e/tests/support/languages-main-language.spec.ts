/**
 * The workspace main language on Settings > General (area LANG-ML): the
 * Language card and its two "what visitors see" tiles; a change of main
 * language waits for a confirmation that counts what it does, and a cancel
 * changes nothing; a language the help center does not offer relabels (text
 * is never rewritten), and items that already have a version in it swap; and
 * who may change any of it, in the app and through the REST API.
 *
 * Every change of main language here is undone through the app in `finally`,
 * and the test checks the help center's content is labelled as it found it.
 *
 * Set E2E_GALLERY_DIR to also save a screenshot of each result there.
 */
import type { Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { ISOLATED } from '../../support/automation'
import { supportDb } from '../../support/db'
import { supportEnv } from '../../support/env'
import { withSettings } from '../../support/isolated-settings'
import { callServerFn, personApi } from '../../support/server-fns'
import { mintSession } from '../../support/teammates'
import { apiFor, createKey, newTeammate } from '../../support/api-client'
import {
  articleRow,
  articleVersions,
  asVisitor,
  collectionRow,
  contentLanguageCounts,
  hcLanguages,
  seedArticle,
  seedCollection,
  snap,
  storedHelpCenterLanguages,
  translateArticle,
} from '../../support/languages'

interface Preview {
  swappedArticles: number
  swappedCollections: number
  relabelledArticles: number
  relabelledCollections: number
  keptArticles: number
  keptCollections: number
}

// The dialog's ICU plural `#` groups digits ("1,036"), as Intl does.
const plural = (n: number, one: string, other: string) =>
  `${new Intl.NumberFormat('en').format(n)} ${n === 1 ? one : other}`

/** Pick a main language on the card and wait for the confirmation's counts. */
async function chooseMainLanguage(admin: Page, option: RegExp) {
  await admin.goto('/admin/settings/general')
  // A click before the page hydrates opens nothing: open until the list shows.
  const listbox = admin.getByRole('listbox')
  await expect(async () => {
    if (!(await listbox.isVisible())) await admin.locator('#main-language').click()
    await expect(listbox).toBeVisible({ timeout: 2_000 })
  }).toPass({ timeout: 20_000 })
  await listbox.getByRole('option', { name: option }).click({ timeout: 10_000 })
  const dialog = admin.getByRole('alertdialog')
  await expect(dialog.getByTestId('main-language-confirm')).toBeVisible({ timeout: 20_000 })
  return dialog
}

test.describe('the main language on Settings > General', () => {
  test.skip(!ISOLATED, 'changes the workspace main language; runs in support-isolated')

  test(
    "LANG-ML-1 the Language card: English and each visitor's own language by default; the tiles save at once and decide what a French browser reads",
    { tag: ['@core', '@isolated'] },
    async ({ browser, asPerson }) => {
      await withSettings(hcLanguages({ main: 'en' }), async () => {
        const admin = await asPerson('admin')
        await admin.goto('/admin/settings/general')
        await expect(admin.locator('#main-language')).toHaveText('English', { timeout: 20_000 })
        const own = admin.getByRole('radio', { name: /Each visitor's own language/ })
        const everyone = admin.getByRole('radio', { name: /English for everyone/ })
        await expect(own).toBeChecked()
        await expect(everyone).not.toBeChecked()
        await snap(admin, 'ml-general-language-card-default')
        const frenchReads = () =>
          asVisitor(browser, 'fr-FR', async (page) => {
            await page.goto('/hc')
            await expect(page.locator('main').first()).toBeVisible({ timeout: 20_000 })
            return page.locator('html').getAttribute('lang')
          })
        expect(await frenchReads()).toBe('fr')

        // "English for everyone" saves without a confirmation.
        // A click before the page hydrates does nothing: click until it saves.
        await expect(async () => {
          await everyone.click()
          expect((await storedHelpCenterLanguages()).language.visitorLanguage).toBe('main')
        }).toPass({ timeout: 20_000 })
        await expect(admin.getByRole('alertdialog')).toHaveCount(0)
        await expect(everyone).toBeChecked()
        await snap(admin, 'ml-general-language-card-everyone')
        expect(await frenchReads()).toBe('en')

        // And back.
        await expect(async () => {
          await own.click()
          expect((await storedHelpCenterLanguages()).language.visitorLanguage).toBe('own')
        }).toPass({ timeout: 20_000 })
        expect(await frenchReads()).toBe('fr')
        // The main language itself never moved.
        expect((await storedHelpCenterLanguages()).language.mainLanguage).toBe('en')
      })
    }
  )

  test(
    'LANG-ML-2 Polish, a language the help center does not offer: the confirmation counts the workspace, Cancel changes nothing, Switch relabels and keeps the text, and back',
    { tag: ['@core', '@isolated'] },
    async ({ browser, asPerson, playwright, marker }) => {
      // Each move goes article by article over the whole help center.
      test.setTimeout(240_000)
      const collection = await seedCollection({ name: `Relabel ${marker}` })
      const article = await seedArticle(collection, {
        title: `Connect your calendar ${marker}`,
        body: 'Open Integrations, then Calendar.',
      })
      const before = await contentLanguageCounts()
      const api = await personApi(playwright, 'admin')
      await withSettings(hcLanguages({ main: 'en' }), async () => {
        const admin = await asPerson('admin')
        const preview = await callServerFn<Preview>(
          api,
          'previewMainLanguageChangeFn',
          { mainLanguage: 'pl' },
          { method: 'GET' }
        )
        expect(preview.ok, preview.error).toBe(true)
        // No Polish version anywhere: every visible item in English is relabelled.
        const [visible] = await supportDb()`SELECT
            (SELECT count(*)::int FROM kb_articles WHERE locale = 'en' AND deleted_at IS NULL) AS articles,
            (SELECT count(*)::int FROM kb_categories WHERE locale = 'en' AND deleted_at IS NULL) AS collections`
        expect(preview.data.swappedArticles).toBe(0)
        expect(preview.data.relabelledArticles).toBe(visible.articles)
        expect(preview.data.relabelledCollections).toBe(visible.collections)

        let dialog = await chooseMainLanguage(admin, /^Polish \(Polski\)$/)
        await expect(dialog).toContainText(`Switch your main language to Polish?`)
        await expect(dialog.getByTestId('main-language-confirm')).toContainText(
          `Your ${plural(preview.data.relabelledArticles, 'article', 'articles')} and ${plural(
            preview.data.relabelledCollections,
            'collection',
            'collections'
          )} will be marked as Polish. Nothing is rewritten or translated.`
        )
        await expect(dialog).toContainText('Help center search understands Polish words.')
        await snap(admin, 'ml-confirm-relabel-polish')

        // Cancel: nothing changed.
        await dialog.getByRole('button', { name: 'Cancel' }).click()
        await expect(dialog).toBeHidden()
        expect((await storedHelpCenterLanguages()).language.mainLanguage ?? 'en').toBe('en')
        expect((await articleRow(article.uuid)).locale).toBe('en')
        await expect(admin.locator('#main-language')).toHaveText('English')

        try {
          dialog = await chooseMainLanguage(admin, /^Polish \(Polski\)$/)
          await dialog.getByRole('button', { name: 'Switch to Polish' }).click()
          await expect(dialog).toBeHidden({ timeout: 60_000 })
          await expect(admin.locator('#main-language')).toHaveText('Polish (Polski)')
          await expect(admin.getByRole('radio', { name: /Polish for everyone/ })).toBeVisible()
          const stored = await storedHelpCenterLanguages()
          expect(stored.language.mainLanguage).toBe('pl')
          expect(stored.main).toBe('pl')
          expect(stored.extra).toEqual([])
          // Relabelled, never rewritten.
          expect(await articleRow(article.uuid)).toMatchObject({
            locale: 'pl',
            title: article.title,
            content: article.body,
            published: true,
          })
          expect((await collectionRow(collection.uuid)).locale).toBe('pl')
          await snap(admin, 'ml-general-language-card-polish')

          // An English visitor: English menus on the main home, around the
          // collection now in the main language (no label); the article's
          // own address is the Polish page.
          await asVisitor(browser, 'en-US', async (page) => {
            await page.goto('/hc')
            await expect(page.locator('html')).toHaveAttribute('lang', 'en', { timeout: 20_000 })
            const card = page.getByRole('link', { name: new RegExp(collection.name) })
            await expect(card).toBeVisible()
            await expect(card.getByTestId('hc-language-label')).toHaveCount(0)
            await page.goto(article.path('pl'))
            await expect(page.locator('html')).toHaveAttribute('lang', 'pl')
            await expect(page.getByRole('heading', { level: 1, name: article.title })).toBeVisible()
            await expect(page.getByTestId('hc-fallback-notice')).toHaveCount(0)
            await snap(page, 'ml-polish-main-article-page')
          })
        } finally {
          dialog = await chooseMainLanguage(admin, /^English$/)
          await dialog.getByRole('button', { name: 'Switch to English' }).click()
          await expect(dialog).toBeHidden({ timeout: 60_000 })
        }
        expect((await articleRow(article.uuid)).locale).toBe('en')
        expect(await contentLanguageCounts()).toEqual(before)
      })
      await api.dispose()
    }
  )

  test(
    'LANG-ML-3 Dutch with no Dutch extra language, but some items keep a Dutch version: those swap, the rest is relabelled, and the confirmation says both',
    { tag: ['@nightly', '@isolated'] },
    async ({ asPerson, marker }) => {
      // Each move goes article by article over the whole help center.
      test.setTimeout(240_000)
      const collection = await seedCollection({ name: `Mixed ${marker}` })
      const kept = await seedArticle(collection, {
        title: `Rename a board ${marker}`,
        body: 'Open the board settings.',
      })
      await translateArticle(kept, 'nl', {
        title: `Een bord hernoemen ${marker}`,
        body: 'Open de bordinstellingen.',
      })
      const relabelled = await seedArticle(collection, {
        title: `Archive a board ${marker}`,
        body: 'Open the board menu.',
      })
      const before = await contentLanguageCounts()
      await withSettings(hcLanguages({ main: 'en' }), async () => {
        const admin = await asPerson('admin')
        let dialog = await chooseMainLanguage(admin, /^Dutch \(Nederlands\)$/)
        const confirm = dialog.getByTestId('main-language-confirm')
        await expect(confirm).toContainText(
          /1 article has a Dutch version, which becomes its main text|articles have a Dutch version, which becomes their main text/
        )
        await expect(confirm).toContainText(/with no Dutch version will be marked as Dutch/)
        await snap(admin, 'ml-confirm-mixed-dutch')
        try {
          await dialog.getByRole('button', { name: 'Switch to Dutch' }).click()
          await expect(dialog).toBeHidden({ timeout: 60_000 })
          expect(await articleRow(kept.uuid)).toMatchObject({
            locale: 'nl',
            title: `Een bord hernoemen ${marker}`,
          })
          expect((await articleVersions(kept.uuid)).en).toEqual({
            title: kept.title,
            status: 'published',
          })
          expect(await articleRow(relabelled.uuid)).toMatchObject({
            locale: 'nl',
            title: relabelled.title,
          })
          // English was not an extra language, so it does not become one.
          expect((await storedHelpCenterLanguages()).extra).toEqual([])
        } finally {
          dialog = await chooseMainLanguage(admin, /^English$/)
          await dialog.getByRole('button', { name: 'Switch to English' }).click()
          await expect(dialog).toBeHidden({ timeout: 60_000 })
        }
        expect(await articleRow(kept.uuid)).toMatchObject({ locale: 'en', title: kept.title })
        expect((await articleVersions(kept.uuid)).nl?.title).toBe(`Een bord hernoemen ${marker}`)
        expect(await articleRow(relabelled.uuid)).toMatchObject({ locale: 'en' })
        expect(await contentLanguageCounts()).toEqual(before)
      })
    }
  )

  test(
    'LANG-ML-4 a teammate without the settings permission cannot read or change the main language; one without the help center permission cannot add or remove a help center language; nor can an API key',
    { tag: ['@core', '@isolated'] },
    async ({ playwright, marker }) => {
      const helpOnly = newTeammate(`${marker}-hc`, ['help_center.manage'])
      const settingsOnly = newTeammate(`${marker}-settings`, ['settings.manage'])
      const sessionFor = async (userId: string) =>
        playwright.request.newContext({
          baseURL: supportEnv().baseUrl,
          storageState: await mintSession(userId),
        })
      const rowText = async () =>
        (await supportDb()`SELECT language_config, help_center_config FROM settings LIMIT 1`)[0]

      await withSettings(hcLanguages({ main: 'en', extra: ['fr'] }), async () => {
        const start = await rowText()
        const hc = await sessionFor(helpOnly.userId)
        const st = await sessionFor(settingsOnly.userId)
        try {
          for (const [name, data, method] of [
            ['getLanguageSettingsFn', undefined, 'GET'],
            ['updateLanguageSettingsFn', { mainLanguage: 'de' }, 'POST'],
            ['updateLanguageSettingsFn', { visitorLanguage: 'main' }, 'POST'],
            ['previewMainLanguageChangeFn', { mainLanguage: 'fr' }, 'GET'],
          ] as const) {
            const res = await callServerFn(hc, name, data, { method })
            expect(res.ok, `${name} as a help center teammate`).toBe(false)
            expect(res.error).toContain("Requires permission 'settings.manage'")
          }
          for (const [name, data] of [
            [
              'enableHelpCenterLocaleFn',
              {
                locale: 'es',
                chrome: { homepageTitle: 'Ayuda', homepageDescription: '', searchPlaceholder: '' },
              },
            ],
            ['disableHelpCenterLocaleFn', { locale: 'fr' }],
          ] as const) {
            const res = await callServerFn(st, name, data)
            expect(res.ok, `${name} as a settings-only teammate`).toBe(false)
            expect(res.error).toContain("Requires permission 'help_center.manage'")
          }
          expect(await rowText()).toEqual(start)

          // The REST API: each key acts with its owner's permissions.
          const area = '/api/v1/settings/languages'
          const patch = async (key: string, body: Record<string, unknown>) => {
            const client = await apiFor(playwright, supportEnv().baseUrl, key)
            try {
              const read = await client.get(area)
              const etag = read.headers()['etag'] ?? '"0"'
              const res = await client.patch(area, { data: body, headers: { 'if-match': etag } })
              return { status: res.status(), body: await res.text() }
            } finally {
              await client.dispose()
            }
          }
          const scopes = ['read:settings', 'write:settings']
          const hcKey = createKey({ creatorEmail: helpOnly.email, scopes }).key
          const stKey = createKey({ creatorEmail: settingsOnly.email, scopes }).key
          const hcMain = await patch(hcKey, { mainLanguage: 'de' })
          expect(hcMain.status, hcMain.body).toBe(403)
          const stExtra = await patch(stKey, { extraLanguages: ['fr', 'es'] })
          expect(stExtra.status, stExtra.body).toBe(403)
          // A key without the write scope cannot change anything either.
          const readOnly = createKey({
            creatorEmail: settingsOnly.email,
            scopes: ['read:settings'],
          }).key
          const ro = await patch(readOnly, { visitorLanguage: 'main' })
          expect(ro.status, ro.body).toBe(403)
          expect(await rowText()).toEqual(start)
        } finally {
          await hc.dispose()
          await st.dispose()
        }
      })
    }
  )

  test(
    'LANG-ML-5 a main language or visitor choice outside the product refuses and changes nothing',
    { tag: ['@nightly', '@isolated'] },
    async ({ playwright }) => {
      const api = await personApi(playwright, 'admin')
      try {
        await withSettings(hcLanguages({ main: 'en' }), async () => {
          const start = await storedHelpCenterLanguages()
          for (const data of [
            { mainLanguage: 'xx' },
            { mainLanguage: 'pt-PT' },
            { mainLanguage: 'EN' },
            { visitorLanguage: 'everyone' },
            {},
          ]) {
            const res = await callServerFn(api, 'updateLanguageSettingsFn', data)
            expect(res.ok, JSON.stringify(data)).toBe(false)
          }
          expect(await storedHelpCenterLanguages()).toEqual(start)
        })
      } finally {
        await api.dispose()
      }
    }
  )
})
