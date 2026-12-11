/**
 * A main language that is one of the help center's extra languages swaps in
 * (area LANG-SW): each item with a published version in it takes that text,
 * its old text becomes a translation, publish states hold, collection names
 * and homepage words move with their languages, search placeholders and the
 * order of the extra languages are kept, and a trip there and back restores
 * every row. Also the plan's cap on help center languages.
 *
 * Set E2E_GALLERY_DIR to also save a screenshot of each result there.
 */
import { test, expect } from '../../support/fixtures'
import { ISOLATED } from '../../support/automation'
import { withSettings, withTierLimits } from '../../support/isolated-settings'
import { callServerFn, personApi } from '../../support/server-fns'
import {
  articleRow,
  articleVersions,
  asVisitor,
  catalogue,
  collectionRow,
  contentLanguageCounts,
  hcLanguages,
  seedArticle,
  seedCollection,
  snap,
  storedHelpCenterLanguages,
  translateArticle,
  translateCollection,
  words,
} from '../../support/languages'

const HOME = {
  en: { homepageTitle: 'How can we help, Acme?', searchPlaceholder: 'Search Acme help' },
  fr: { homepageTitle: 'Comment pouvons-nous aider ?', searchPlaceholder: 'Rechercher' },
  de: { homepageTitle: 'Wie können wir helfen?', searchPlaceholder: 'Artikel suchen' },
  es: { homepageTitle: '¿Cómo podemos ayudarte?', searchPlaceholder: 'Buscar artículos' },
}

test.describe('a main language that is an extra language swaps in', () => {
  test.skip(!ISOLATED, 'changes the workspace main language; runs in support-isolated')

  test(
    'LANG-SW-1 German swaps in and back: text, publish state, collection names, homepage words, search placeholder and language order',
    { tag: ['@core', '@isolated'] },
    async ({ browser, playwright, request, marker }) => {
      // Each move goes article by article over the whole help center.
      test.setTimeout(240_000)
      const named = await seedCollection({ name: `Account ${marker}` })
      await translateCollection(named, 'de', `Konto ${marker}`)
      const unnamed = await seedCollection({ name: `Billing ${marker}` })
      // Published, with a published German version: swaps.
      const swaps = await seedArticle(named, {
        title: `Change your password ${marker}`,
        body: 'Open Security, then Password.',
      })
      await translateArticle(swaps, 'de', {
        title: `Passwort ändern ${marker}`,
        body: 'Öffne Sicherheit, dann Passwort.',
      })
      // Published, with only a German draft: stays as it is.
      const draftOnly = await seedArticle(named, {
        title: `Turn on two-factor ${marker}`,
        body: 'Open Security, then Two-factor.',
      })
      await translateArticle(draftOnly, 'de', {
        title: `Zwei-Faktor einschalten ${marker}`,
        body: 'Entwurf.',
        status: 'draft',
      })
      // Unpublished, with a German draft: swaps and stays unpublished.
      const unpublished = await seedArticle(named, {
        title: `Delete your account ${marker}`,
        body: 'Contact us.',
        published: false,
      })
      await translateArticle(unpublished, 'de', {
        title: `Konto löschen ${marker}`,
        body: 'Schreib uns.',
        status: 'draft',
      })
      // No German version: stays English, and reads with a notice.
      const english = await seedArticle(unnamed, {
        title: `Download an invoice ${marker}`,
        body: 'Open Billing, then Invoices.',
      })

      const before = await contentLanguageCounts()
      const api = await personApi(playwright, 'admin')
      const setMain = async (mainLanguage: string) => {
        const res = await callServerFn(api, 'updateLanguageSettingsFn', {
          defaultLanguage: mainLanguage,
        })
        expect(res.ok, res.error.slice(0, 400)).toBe(true)
      }
      const search = async (locale: string) => {
        const params = new URLSearchParams({ q: marker, locale })
        const res = await request.get(`/api/widget/kb-search?${params}`)
        const { data } = (await res.json()) as { data: { articles: { title: string }[] } }
        return data.articles.map((a) => a.title)
      }

      await withSettings(
        hcLanguages({
          main: 'en',
          extra: ['fr', 'de', 'es'],
          helpCenter: {
            homepageTitle: HOME.en.homepageTitle,
            'locales.chrome': {
              fr: { ...HOME.fr, homepageDescription: '' },
              de: { ...HOME.de, homepageDescription: '' },
              es: { ...HOME.es, homepageDescription: '' },
              en: { ...HOME.en, homepageDescription: '' },
            },
          },
        }),
        async () => {
          const start = await storedHelpCenterLanguages()
          try {
            await setMain('de')

            // The settings: German is main; English takes German's slot.
            const swapped = await storedHelpCenterLanguages()
            expect(swapped.main).toBe('de')
            expect(swapped.language.mainLanguage).toBe('de')
            expect(swapped.extra).toEqual(['fr', 'en', 'es'])
            expect(swapped.homepageTitle).toBe(HOME.de.homepageTitle)
            expect(swapped.chrome.en?.homepageTitle).toBe(HOME.en.homepageTitle)
            expect(swapped.chrome.de?.searchPlaceholder).toBe(HOME.de.searchPlaceholder)

            // The rows.
            expect(await articleRow(swaps.uuid)).toMatchObject({
              locale: 'de',
              title: `Passwort ändern ${marker}`,
              published: true,
            })
            expect((await articleVersions(swaps.uuid)).en).toEqual({
              title: swaps.title,
              status: 'published',
            })
            expect(await articleRow(draftOnly.uuid)).toMatchObject({
              locale: 'en',
              title: draftOnly.title,
              published: true,
            })
            expect((await articleVersions(draftOnly.uuid)).de?.status).toBe('draft')
            expect(await articleRow(unpublished.uuid)).toMatchObject({
              locale: 'de',
              title: `Konto löschen ${marker}`,
              published: false,
            })
            expect((await articleVersions(unpublished.uuid)).en?.status).toBe('draft')
            expect((await articleRow(english.uuid)).locale).toBe('en')
            expect(await collectionRow(named.uuid)).toMatchObject({
              locale: 'de',
              name: `Konto ${marker}`,
              versions: { en: `Account ${marker}` },
            })
            expect((await collectionRow(unnamed.uuid)).locale).toBe('en')

            // What a visitor reads.
            await asVisitor(browser, 'en-US', async (page) => {
              await page.goto('/hc/de')
              await expect(page.getByRole('heading', { level: 1 })).toHaveText(
                HOME.de.homepageTitle,
                { timeout: 20_000 }
              )
              // The main language has no search placeholder setting: the
              // product's own words; German's own is kept for a later swap.
              await expect(page.getByRole('searchbox').first()).toHaveAttribute(
                'placeholder',
                catalogue('de')['portal.hc.search.placeholder']
              )
              const card = page.getByRole('link', { name: new RegExp(`Konto ${marker}`) })
              await expect(card.getByTestId('hc-language-label')).toHaveCount(0)
              const billing = page.getByRole('link', { name: new RegExp(`Billing ${marker}`) })
              await expect(billing.getByTestId('hc-language-label')).toHaveText(
                catalogue('de')['portal.hc.language.en']
              )
              // Every label on the page settles in German, other runs' cards too.
              await expect(
                page.getByTestId('hc-language-label').filter({ hasText: /^English$/ })
              ).toHaveCount(0, { timeout: 15_000 })
              await snap(page, 'sw-german-main-home')

              await page.goto('/hc/en')
              await expect(page.getByRole('heading', { level: 1 })).toHaveText(
                HOME.en.homepageTitle
              )

              await page.goto(swaps.path('de'))
              await expect(
                page.getByRole('heading', { level: 1, name: `Passwort ändern ${marker}` })
              ).toBeVisible()
              await expect(page.getByTestId('hc-fallback-notice')).toHaveCount(0)
              await page.goto(swaps.path('en'))
              await expect(page.getByRole('heading', { level: 1, name: swaps.title })).toBeVisible()

              await page.goto(english.path('de'))
              await expect(page.getByTestId('hc-fallback-notice')).toHaveText(
                words('de', 'portal.hc.fallback.article', {
                  language: catalogue('de')['portal.hc.language.en'],
                })
              )
              await snap(page, 'sw-german-main-english-article')
              // Unpublished stays unpublished in both languages.
              expect((await page.goto(unpublished.path('de')))?.status()).toBe(404)
            })
            expect(await search('de')).toContain(`Passwort ändern ${marker}`)
            expect(await search('en')).toContain(swaps.title)
          } finally {
            await setMain('en')
          }

          // Back: every row and setting as it started.
          const back = await storedHelpCenterLanguages()
          expect(back.extra).toEqual(start.extra)
          expect(back.main).toBe('en')
          expect(back.homepageTitle).toBe(HOME.en.homepageTitle)
          expect(back.chrome.de).toMatchObject(HOME.de)
          expect(back.chrome.fr).toMatchObject(HOME.fr)
          expect(await articleRow(swaps.uuid)).toMatchObject({
            locale: 'en',
            title: swaps.title,
            published: true,
          })
          expect(await articleVersions(swaps.uuid)).toEqual({
            de: { title: `Passwort ändern ${marker}`, status: 'published' },
          })
          expect(await articleVersions(draftOnly.uuid)).toEqual({
            de: { title: `Zwei-Faktor einschalten ${marker}`, status: 'draft' },
          })
          expect(await articleRow(unpublished.uuid)).toMatchObject({
            locale: 'en',
            title: unpublished.title,
            published: false,
          })
          expect(await collectionRow(named.uuid)).toEqual({
            locale: 'en',
            name: `Account ${marker}`,
            versions: { de: `Konto ${marker}` },
          })
          expect(await contentLanguageCounts()).toEqual(before)
        }
      )
      await api.dispose()
    }
  )

  test(
    'LANG-SW-2 the plan caps help center languages: adding one past the cap is refused on the Languages card; a swap at the cap still works and keeps the order',
    { tag: ['@nightly', '@isolated'] },
    async ({ asPerson, playwright }) => {
      // Each move goes article by article over the whole help center.
      test.setTimeout(240_000)
      const before = await contentLanguageCounts()
      const api = await personApi(playwright, 'admin')
      const setMain = async (mainLanguage: string) => {
        const res = await callServerFn(api, 'updateLanguageSettingsFn', {
          defaultLanguage: mainLanguage,
        })
        expect(res.ok, res.error.slice(0, 400)).toBe(true)
      }
      await withSettings(hcLanguages({ main: 'en', extra: ['de', 'fr'] }), () =>
        withTierLimits({ maxHelpCenterLocales: 3 }, async () => {
          const admin = await asPerson('admin')
          await admin.goto('/admin/settings/help-center?tab=domains-languages')
          await expect(admin.getByTestId('hc-main-language')).toContainText('English', {
            timeout: 20_000,
          })
          // A click before the page hydrates opens nothing: open until the list shows.
          const listbox = admin.getByRole('listbox')
          await expect(async () => {
            if (!(await listbox.isVisible()))
              await admin.getByRole('combobox').filter({ hasText: 'Add a language' }).click()
            await expect(listbox).toBeVisible({ timeout: 2_000 })
          }).toPass({ timeout: 20_000 })
          await listbox.getByRole('option', { name: /Español|Spanish/ }).click({ timeout: 10_000 })
          await admin.getByRole('button', { name: 'Add', exact: true }).click()
          await expect(
            admin.getByText(/reached your plan's help center languages limit \(3\)/)
          ).toBeVisible({ timeout: 15_000 })
          await snap(admin, 'sw-plan-cap-refused')
          expect((await storedHelpCenterLanguages()).extra).toEqual(['de', 'fr'])

          // A swap at the cap: still three languages, English in German's slot
          // (first), not appended after French.
          try {
            await setMain('de')
            expect((await storedHelpCenterLanguages()).extra).toEqual(['en', 'fr'])
            await admin.reload()
            await expect(admin.getByTestId('hc-main-language')).toContainText('German', {
              timeout: 20_000,
            })
            await snap(admin, 'sw-plan-cap-german-main')
          } finally {
            await setMain('en')
          }
          expect((await storedHelpCenterLanguages()).extra).toEqual(['de', 'fr'])
        })
      )
      expect(await contentLanguageCounts()).toEqual(before)
      await api.dispose()
    }
  )
})
