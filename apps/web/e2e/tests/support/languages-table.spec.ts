/**
 * The language table end to end (area LANG-TOOL): the lists a person sees
 * come from the one table in src/lib/shared/languages.ts, so a language
 * added there reaches them with no other list to edit.
 */
import { test, expect } from '../../support/fixtures'
import { mintCustomer } from '../../support/widget-portal'
import { words } from '../../support/languages'
import { personContext } from '../../support/languages-people'
import { waitForHydration } from '../../utils/helpers'
import { LANGUAGES } from '../../../src/lib/shared/languages'
import type { SupportedLocale } from '../../../src/lib/shared/i18n'

/**
 * The picker's order, written out rather than computed so a wrong order
 * fails: English, the Latin-script languages by code, then the others by
 * code. A new language is added here by hand.
 */
const PICKER_ORDER: readonly SupportedLocale[] = [
  'en',
  'bs',
  'ca',
  'cs',
  'da',
  'de',
  'es',
  'et',
  'fi',
  'fil',
  'fr',
  'hr',
  'hu',
  'id',
  'it',
  'lt',
  'lv',
  'ms',
  'nb',
  'nl',
  'pl',
  'pt-br',
  'pt-pt',
  'ro',
  'sk',
  'sl',
  'sv',
  'sw',
  'tr',
  'uz',
  'vi',
  'ar',
  'bg',
  'bn',
  'el',
  'fa',
  'he',
  'hi',
  'ja',
  'ko',
  'mn',
  'ru',
  'sr',
  'th',
  'uk',
  'ur',
  'zh-cn',
  'zh-tw',
]

test.describe('the language table', () => {
  test(
    'LANG-TOOL-1 Preferences offers every language in the table, English first, then Latin-script languages, then the others, each in its own name with its English name beside it',
    { tag: '@core' },
    async ({ browser, customerEmail }) => {
      const customer = await mintCustomer({ email: customerEmail })
      const context = await personContext(browser, customer, 'en-US')
      const page = await context.newPage()
      try {
        await page.goto('/settings/preferences')
        const button = page.getByRole('button', {
          name: words('en', 'portal.settings.preferences.appearance.languageLabel'),
        })
        await waitForHydration(button)
        const items = page.getByRole('menuitemradio')
        await expect(async () => {
          if (!(await items.first().isVisible())) await button.click()
          await expect(items.first()).toBeVisible({ timeout: 1_000 })
        }).toPass({ timeout: 15_000 })

        // The first item is Automatic; each language follows in table order.
        expect([...PICKER_ORDER].sort()).toEqual(Object.keys(LANGUAGES).sort())
        const languages = PICKER_ORDER.map((code) => LANGUAGES[code])
        const expected = languages.map((language) =>
          language.code === 'en' ? language.own : `${language.own}${language.english}`
        )
        await expect(items).toHaveCount(expected.length + 1)
        await expect(items.locator('xpath=.').nth(1)).toBeVisible()
        const texts = (await items.allTextContents()).slice(1)
        expect(texts).toEqual(expected)
        // Each own name is marked with its language, for screen readers.
        for (const [i, language] of languages.entries()) {
          await expect(
            items
              .nth(i + 1)
              .locator(`span[lang="${language.code}"]`)
              .first()
          ).toHaveText(language.own)
        }
      } finally {
        await context.close()
      }
    }
  )
})
