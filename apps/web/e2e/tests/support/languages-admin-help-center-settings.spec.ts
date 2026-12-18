/**
 * The help center settings in the teammate's language (area
 * LANG-ADMIN-HC-SETTINGS), Languages plan phase 4, area A8: the General tab
 * (the homepage's texts in each language and header links, with a new link
 * row and its URL check) and the Domain tab (indexing) read in German and Arabic (right to left), with the checks of the workspace settings specs.
 *
 * What the workspace wrote (the homepage texts, link labels,
 * article and collection names) and each language's own name stay as
 * written.
 *
 * The help center is a module a workspace turns on and the suite's workspace
 * starts with it off and with one language, so the test turns it on, adds two
 * languages, and puts the settings back after (support-isolated job).
 *
 * Set E2E_GALLERY_DIR to save a screenshot of each page and state.
 */
import { test, expect } from '../../support/fixtures'
import { catalogue, snap, sampleLocales } from '../../support/languages'
import { workspaceName } from '../../support/languages-people'
import { adminPage, openAdminIn } from '../../support/languages-admin'
import { MADE_NAMES, expectReads } from '../../support/languages-admin-workspace'
import { supportDb } from '../../support/db'
import { clickUntilVisible } from '../../support/tickets'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import {
  isolatedSettingsBaseline,
  patchSettings,
  withTierLimits,
} from '../../support/isolated-settings'

const LOCALES = sampleLocales('de', 'ar')

/** Every language's own name, as the language rows show them. */
const LANGUAGE_NAMES =
  /\b(English|Deutsch|Français|Español|Português|Nederlands|Polski)\b|العربية|Русский|中文|简体中文|繁體中文|ไทย|Українська|\((Brasil|Simplified|Traditional)\)/g

/** Web terms the sentences keep as written: the scheme, the /hc path and the crawler files. */
const WEB_TERMS = /http\(s\)|https?:\/\/\S+|\/hc\b|noindex|sitemap|robots\.txt|SDK|Quackback/g

/** What the workspace wrote that the help center settings show. */
async function writtenTexts(): Promise<string[]> {
  const sql = supportDb()
  const rows = await sql<{ text: string | null }[]>`
    SELECT name AS text FROM kb_categories
    UNION SELECT title FROM kb_articles`
  const [settings] = await sql<{ config: string | null }[]>`
    SELECT help_center_config AS config FROM settings LIMIT 1`
  const config = JSON.parse(settings?.config ?? '{}') as {
    homepageTitle?: string
    homepageDescription?: string
    headerLinks?: { label: string; url: string }[]
    locales?: { chrome?: Record<string, Record<string, string>> }
  }
  const english = catalogue('en')
  const chrome = Object.values(config.locales?.chrome ?? {}).flatMap((c) => Object.values(c))
  return [
    ...rows.map((row) => row.text ?? ''),
    // What a workspace that has saved no text of its own has.
    config.homepageTitle ?? english['admin.settings.channels.helpCenterPage.titlePlaceholder']!,
    config.homepageDescription ??
      english['admin.settings.channels.helpCenterPage.descriptionPlaceholder']!,
    ...(config.headerLinks ?? []).flatMap((link) => [link.label, link.url]),
    ...chrome,
  ].filter(Boolean)
}

test.describe('help center settings in the teammate language', () => {
  const baseline = isolatedSettingsBaseline()
  test.beforeEach(async () => {
    test.skip(!ISOLATED, ISOLATED_SKIP)
    await baseline.apply()
    // Two extra languages, so the languages list has rows and a language's
    // texts editor to read.
    await patchSettings({
      feature_flags: { helpCenter: true },
      help_center_config: { 'locales.additional': ['fr', 'ar'] },
    })
  })
  test.afterEach(() => baseline.restore())

  for (const locale of LOCALES) {
    test(
      `LANG-ADMIN-HC-SETTINGS-1-${locale} the help center settings read in ${locale}`,
      { tag: ['@core', '@isolated'] },
      async ({ browser, newTeammate }) => {
        test.setTimeout(120_000)
        const words = catalogue(locale)
        const workspace = await workspaceName()
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        const allow = [
          workspace,
          mate.name,
          mate.email,
          MADE_NAMES,
          LANGUAGE_NAMES,
          WEB_TERMS,
          ...(await writtenTexts()),
        ]
        try {
          await openAdminIn(page, '/admin/settings/help-center', locale)
          await expect(
            page.getByRole('heading', {
              name: words['admin.settings.channels.helpCenterPage.homepage'],
            })
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'help center general')
          await snap(page, `hc-settings-${locale}-general`)

          // A new header link row, and the check on a URL the server would refuse.
          const addLink = page.getByRole('button', {
            name: words['admin.settings.channels.helpCenterLinks.addLink'],
          })
          if (await addLink.isEnabled()) {
            await addLink.click()
            const url = page
              .getByRole('textbox', {
                name: new RegExp(
                  words['admin.settings.channels.helpCenterLinks.linkUrl']!.replace(
                    /\{number, number\}/,
                    '\\d+'
                  )
                ),
              })
              .last()
            await url.fill('not a url')
            await url.blur()
            await expect(
              page.getByText(words['admin.settings.channels.helpCenterLinks.urlInvalid'])
            ).toBeVisible()
            await expectReads(page, locale, [...allow, 'not a url'], 'header link check')
            await snap(page, `hc-settings-${locale}-header-link-check`)
          }

          await openAdminIn(page, '/admin/settings/help-center?tab=domain', locale)
          await expect(
            page.getByRole('heading', {
              name: words['admin.settings.channels.helpCenterDomains.indexingTitle'],
            })
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'help center domain')
          await snap(page, `hc-settings-${locale}-domain`)

          // A language with no version of the homepage's texts yet, then its fields.
          await openAdminIn(page, '/admin/settings/help-center', locale)
          const french = page.getByRole('tab', { name: 'Français' })
          const write = page.getByRole('button', {
            name: words['admin.settings.language.texts.write'],
          })
          await clickUntilVisible(french, write)
          await write.click()
          await expect(
            page.getByRole('textbox', {
              name: words['admin.settings.channels.helpCenterDomains.searchPlaceholder'],
            })
          ).toBeVisible()
          await expectReads(page, locale, allow, 'language texts')
          await snap(page, `hc-settings-${locale}-language-texts`)
        } finally {
          await context.close()
        }
      }
    )
  }

  test(
    'LANG-ADMIN-HC-SETTINGS-2-de at the plan cap the languages page says so in German, in place of Add language',
    { tag: ['@core', '@isolated'] },
    async ({ browser, newTeammate }) => {
      test.setTimeout(90_000)
      const words = catalogue('de')
      const [settings] = await supportDb()<{ config: string | null }[]>`
        SELECT help_center_config AS config FROM settings LIMIT 1`
      const config = JSON.parse(settings?.config ?? '{}') as {
        locales?: { additional?: string[] }
      }
      // The main language counts toward the cap, so the plan is full as it stands.
      const cap = 1 + (config.locales?.additional?.length ?? 0)
      await withTierLimits({ maxHelpCenterLocales: cap }, async () => {
        const { context, page } = await adminPage(browser, newTeammate, { chosen: 'de' })
        try {
          await openAdminIn(page, '/admin/settings/languages', 'de')
          // No room for another: the count stands where Add language would.
          await expect(
            page.getByRole('heading', {
              name: words['admin.settings.language.supported.title'],
            })
          ).toBeVisible({ timeout: 20_000 })
          await expect(page.getByText(new RegExp(`\\b${cap}\\b.*\\b${cap}\\b`))).toBeVisible()
          await expect(
            page.getByRole('button', { name: words['admin.settings.language.add'] })
          ).toHaveCount(0)
          await snap(page, 'hc-settings-de-language-cap')
        } finally {
          await context.close()
        }
      })
    }
  )
})
