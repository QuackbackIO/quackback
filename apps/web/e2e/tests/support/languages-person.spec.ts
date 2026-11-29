/**
 * Each person's own language end to end (area LANG-PER): the Language row
 * under Theme in Preferences, in several languages, right to left and with
 * region tags; that the choice wins over the browser and over "<main> for
 * everyone"; what "Automatic" names; that a teammate's choice reaches the
 * translated admin pages (document-locale.test.ts pins which admin pages are
 * translated); and that a stored tag the product does not have reads as the
 * language it maps to, or Automatic.
 *
 * Languages plan, phase 2 (P2.1). Existing coverage beside it:
 * person-language.spec.ts (CUS-LANG-P1..P3).
 *
 * Set E2E_GALLERY_DIR to also save screenshots of the key screens there.
 */
import type { Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { withSettings } from '../../support/isolated-settings'
import { callServerFn, mintCustomer } from '../../support/widget-portal'
import { catalogue, expectDocIn, hcLanguages, snap, words } from '../../support/languages'
import { waitForHydration } from '../../utils/helpers'
import {
  literal,
  personContext,
  setPersonLanguage,
  storedLanguage,
} from '../../support/languages-people'

test.describe.configure({ timeout: 90_000 })

const PERSON_FN = 'src/lib/server/functions/person-language.ts'

/** Each language's own name, as the picker lists it. */
const OWN: Record<string, string> = {
  en: 'English',
  de: 'Deutsch',
  es: 'Español',
  fr: 'Français',
  pl: 'Polski',
  'pt-br': 'Português (Brasil)',
  uk: 'Українська',
  ar: 'العربية',
  th: 'ภาษาไทย',
  'zh-cn': '简体中文',
  'zh-tw': '繁體中文',
}

const key = (name: string) => `portal.settings.preferences.${name}`

/** The Language row's button on a Preferences page in `locale`. */
function languageButton(page: Page, locale: string) {
  return page.getByRole('button', { name: words(locale, key('appearance.languageLabel')) })
}

/** Open Preferences and wait for it to read in `locale`. */
async function openPreferences(page: Page, locale: string): Promise<void> {
  await page.goto('/settings/preferences')
  await expect(page.getByRole('heading', { name: words(locale, key('title')) })).toBeVisible({
    timeout: 20_000,
  })
}

/**
 * Open the Language row's menu on a page in `locale` until `item` shows. The
 * row is server rendered, so a click before hydration opens nothing; the
 * click is retried until the menu answers.
 */
async function openLanguageMenu(page: Page, locale: string, item: RegExp): Promise<void> {
  const button = languageButton(page, locale)
  const option = page.getByRole('menuitemradio', { name: item })
  await waitForHydration(button)
  // A menu still closing (after Escape) is not open: its items are leaving.
  await expect(page.getByRole('menu')).toBeHidden()
  await expect(async () => {
    if (!(await option.isVisible())) await button.click()
    await expect(option).toBeVisible({ timeout: 1_000 })
  }).toPass({ timeout: 15_000 })
}

/**
 * Pick a language from the row (by its own name, or Automatic) on a page in
 * `from`, and wait until the page reads in `to` with the toast in `to`.
 */
async function choose(page: Page, from: string, item: RegExp, to: string): Promise<void> {
  await openLanguageMenu(page, from, item)
  await page.getByRole('menuitemradio', { name: item }).click()
  await expect(page.getByText(words(to, key('appearance.languageSaved')))).toBeVisible({
    timeout: 15_000,
  })
  await expect(page.getByRole('heading', { name: words(to, key('title')) })).toBeVisible()
  await expectDocIn(page, to)
}

test.describe('a person chooses their own language', () => {
  test(
    'LANG-PER-1 a French browser: Automatic names French from the browser; Arabic turns the page right to left; Automatic goes back',
    { tag: '@core' },
    async ({ browser, customerEmail }) => {
      const customer = await mintCustomer({ email: customerEmail })
      const context = await personContext(browser, customer, 'fr-FR')
      const page = await context.newPage()
      try {
        await openPreferences(page, 'fr')
        await expectDocIn(page, 'fr')
        await expect(page.getByText(words('fr', key('appearance.description')))).toBeVisible()
        const button = languageButton(page, 'fr')
        await expect(button).toHaveText(
          words('fr', key('appearance.languageAutomaticNamed'), { language: 'Français' })
        )
        await openLanguageMenu(
          page,
          'fr',
          new RegExp(words('fr', key('appearance.languageFromBrowser'), { language: 'Français' }))
        )
        // Every product language is offered in its own name.
        for (const own of Object.values(OWN)) {
          await expect(
            page.getByRole('menuitemradio', {
              name: new RegExp(`^${literal(own).source}`),
            })
          ).toBeVisible()
        }
        await snap(page, 'per-fr-browser-language-menu')
        await page.keyboard.press('Escape')

        await choose(page, 'fr', /^العربية/, 'ar')
        expect((await storedLanguage(customer.userUuid)).chosen).toBe('ar')
        await expect(languageButton(page, 'ar')).toHaveText('العربية')
        await snap(page, 'per-arabic-chosen-rtl')

        // Every page follows, whatever the browser asks for.
        await page.goto('/')
        await expectDocIn(page, 'ar')

        await openPreferences(page, 'ar')
        await choose(page, 'ar', new RegExp(words('ar', key('appearance.languageAutomatic'))), 'fr')
        expect((await storedLanguage(customer.userUuid)).chosen).toBeNull()
      } finally {
        await context.close()
      }
    }
  )

  test(
    'LANG-PER-2 Brazilian Portuguese, Simplified Chinese, Thai, Ukrainian and Spanish each turn the page and keep their region tag',
    { tag: '@nightly' },
    async ({ browser, customerEmail }) => {
      const customer = await mintCustomer({ email: customerEmail })
      const context = await personContext(browser, customer, 'en-US')
      const page = await context.newPage()
      try {
        await openPreferences(page, 'en')
        let from = 'en'
        for (const locale of ['pt-br', 'zh-cn', 'th', 'uk', 'es']) {
          await choose(page, from, new RegExp(`^${literal(OWN[locale]!).source}`), locale)
          expect((await storedLanguage(customer.userUuid)).chosen).toBe(locale)
          await expect(languageButton(page, locale)).toHaveText(OWN[locale]!)
          await snap(page, `per-${locale}-chosen`)
          from = locale
        }
        // Traditional Chinese keeps its region in the page's lang too.
        await choose(page, from, /^繁體中文/, 'zh-tw')
      } finally {
        await context.close()
      }
    }
  )

  test(
    'LANG-PER-3 a stored tag the picker does not list reads as the language it maps to, or as Automatic',
    { tag: '@nightly' },
    async ({ browser, customerEmail }) => {
      const customer = await mintCustomer({ email: customerEmail })
      const context = await personContext(browser, customer, 'en-US')
      const page = await context.newPage()
      try {
        // Inbox translation can store any tag: fr-CA maps to French.
        await setPersonLanguage(customer.userUuid, { chosen: 'fr-CA' })
        await openPreferences(page, 'fr')
        await expectDocIn(page, 'fr')
        await expect(languageButton(page, 'fr')).toHaveText('Français')

        // Japanese is no product language: the person follows their browser.
        await setPersonLanguage(customer.userUuid, { chosen: 'ja' })
        await openPreferences(page, 'en')
        await expectDocIn(page, 'en')
        await expect(languageButton(page, 'en')).toHaveText(
          words('en', key('appearance.languageAutomaticNamed'), { language: 'English' })
        )
      } finally {
        await context.close()
      }
    }
  )

  test(
    'LANG-PER-4 saving refuses a language outside the 13 and a caller who is not signed in, and changes nothing',
    { tag: '@nightly' },
    async ({ browser, customerEmail }) => {
      const customer = await mintCustomer({ email: customerEmail })
      await setPersonLanguage(customer.userUuid, { chosen: 'uk' })
      const context = await personContext(browser, customer, 'en-US')
      const signedOut = await browser.newContext()
      try {
        for (const language of ['ja', 'pt-PT', 'PT-BR', '', 'en-US']) {
          const res = await callServerFn(context.request, PERSON_FN, 'setMyLanguageFn', {
            data: { language },
          })
          expect(res.error, `language ${JSON.stringify(language)}`).toBeDefined()
        }
        const anonymous = await callServerFn(signedOut.request, PERSON_FN, 'setMyLanguageFn', {
          data: { language: 'de' },
        })
        expect(anonymous.error).toBeDefined()
        expect((await storedLanguage(customer.userUuid)).chosen).toBe('uk')

        // A real product language with a region saves as its product tag.
        const ok = await callServerFn(context.request, PERSON_FN, 'setMyLanguageFn', {
          data: { language: 'pt-br' },
        })
        expect(ok.error).toBeUndefined()
        expect(ok.value).toEqual({ chosen: 'pt-br' })
        expect((await storedLanguage(customer.userUuid)).chosen).toBe('pt-br')
      } finally {
        await context.close()
        await signedOut.close()
      }
    }
  )

  test(
    "LANG-PER-5 a teammate's choice reaches the translated admin pages, right to left; Automatic follows the browser",
    { tag: '@core' },
    async ({ browser, newTeammate }) => {
      const mate = await newTeammate({ roleKey: 'admin' })
      const context = await browser.newContext({
        storageState: mate.storageState,
        locale: 'en-US',
        extraHTTPHeaders: { 'Accept-Language': 'en-US,en;q=0.9' },
      })
      const page = await context.newPage()
      try {
        // Teammates choose on the same Preferences page.
        await openPreferences(page, 'en')
        await choose(page, 'en', /^العربية/, 'ar')

        await page.goto('/admin/notifications')
        await expectDocIn(page, 'ar')
        await expect(
          page.getByRole('heading', { name: catalogue('ar')['admin.shell.notifications.title'] })
        ).toBeVisible({ timeout: 20_000 })
        // A new teammate has no notifications: the list has loaded once its
        // empty state shows, in Arabic.
        await expect(
          page.getByText(catalogue('ar')['admin.shell.notifications.empty.title'])
        ).toBeVisible({ timeout: 20_000 })
        await snap(page, 'per-teammate-arabic-admin-notifications')

        await openPreferences(page, 'ar')
        await choose(page, 'ar', new RegExp(words('ar', key('appearance.languageAutomatic'))), 'en')
      } finally {
        await context.close()
      }
      // Automatic: a German browser now gives German on the translated page.
      const german = await browser.newContext({
        storageState: mate.storageState,
        locale: 'de-DE',
        extraHTTPHeaders: { 'Accept-Language': 'de-DE,de;q=0.9' },
      })
      try {
        const next = await german.newPage()
        await next.goto('/admin/notifications')
        await expectDocIn(next, 'de')
      } finally {
        await german.close()
      }
    }
  )
})

test.describe('a person under "<main> for everyone"', { tag: '@isolated' }, () => {
  test.beforeEach(() => {
    test.skip(!ISOLATED, ISOLATED_SKIP)
  })

  test(
    'LANG-PER-6 Automatic names the main language with no browser hint; a choice wins over it; a signed-out visitor gets the main language',
    { tag: '@core' },
    async ({ browser, customerEmail }) => {
      await withSettings(hcLanguages({ main: 'de', visitors: 'main' }), async () => {
        const customer = await mintCustomer({ email: customerEmail })
        const context = await personContext(browser, customer, 'en-US')
        const page = await context.newPage()
        try {
          await openPreferences(page, 'de')
          await expectDocIn(page, 'de')
          const button = languageButton(page, 'de')
          await expect(button).toHaveText(
            words('de', key('appearance.languageAutomaticNamed'), { language: 'Deutsch' })
          )
          const automaticName = new RegExp(words('de', key('appearance.languageAutomatic')))
          await openLanguageMenu(page, 'de', automaticName)
          const automatic = page.getByRole('menuitemradio', { name: automaticName })
          await expect(automatic).toContainText('Deutsch')
          // Not from the browser: the browser asked for English.
          await expect(automatic).not.toContainText(
            words('de', key('appearance.languageFromBrowser'), { language: 'Deutsch' })
          )
          await snap(page, 'per-german-for-everyone-automatic')
          await page.keyboard.press('Escape')

          await choose(page, 'de', /^Español/, 'es')
          await page.goto('/')
          await expectDocIn(page, 'es')
        } finally {
          await context.close()
        }
        const visitor = await browser.newContext({
          extraHTTPHeaders: { 'Accept-Language': 'es-ES,es;q=0.9' },
        })
        try {
          const page = await visitor.newPage()
          await page.goto('/')
          // The same Spanish browser, signed out: the main language for everyone.
          await expectDocIn(page, 'de')
        } finally {
          await visitor.close()
        }
      })
    }
  )

  test(
    'LANG-PER-7 "for everyone" never reaches admin: a teammate with no choice gets their browser there, and the main language on the portal',
    { tag: '@nightly' },
    async ({ browser, newTeammate }) => {
      const mate = await newTeammate({ roleKey: 'admin' })
      await withSettings(hcLanguages({ main: 'pt-br', visitors: 'main' }), async () => {
        const context = await browser.newContext({
          storageState: mate.storageState,
          locale: 'uk-UA',
          extraHTTPHeaders: { 'Accept-Language': 'uk-UA,uk;q=0.9' },
        })
        try {
          const page = await context.newPage()
          await page.goto('/admin/notifications')
          await expectDocIn(page, 'uk')
          await page.goto('/')
          await expectDocIn(page, 'pt-br')
        } finally {
          await context.close()
        }
      })
    }
  )
})
