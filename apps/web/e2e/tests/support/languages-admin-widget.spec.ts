/**
 * The widget settings in the teammate's language (area LANG-ADMIN-WIDGET),
 * Languages plan phase 4, area A8: the widget settings page (visibility,
 * tabs, layout, reply alerts, Home and the AI agent row) with a Home card's
 * edit dialog, and the install page with the hand install steps and the
 * signing secret, read in German and Arabic (right to left) with the
 * checks of the workspace settings specs: no English, no raw ids or
 * placeholders, no Latin leftovers in Arabic, no sideways scroll, labels
 * within two lines, and the teammate's lang and dir on the page.
 *
 * What the workspace wrote (the launcher label and greeting, the Home texts,
 * card titles and board names) stays as written, and so do the install
 * snippet and the package and function names, which are code.
 *
 * Set E2E_GALLERY_DIR to save a screenshot of each page and dialog.
 */
import { test, expect } from '../../support/fixtures'
import { catalogue, snap, sampleLocales } from '../../support/languages'
import { workspaceName } from '../../support/languages-people'
import { adminPage, openAdminIn } from '../../support/languages-admin'
import { MADE_NAMES, expectReads } from '../../support/languages-admin-workspace'
import { supportDb } from '../../support/db'

const LOCALES = sampleLocales('de', 'ar')

/** Code the install page shows as it is: the package, the call, the SDK and the {name} token. */
const CODE = /@quackback\/widget|Quackback\.init|\bnpm\b|\bSDK\b|localhost|\{name\}|https?:\/\/\S+/g

/** What the workspace wrote that the widget settings show. */
async function writtenTexts(): Promise<string[]> {
  const sql = supportDb()
  const boards = await sql<{ name: string }[]>`
    SELECT name FROM boards WHERE deleted_at IS NULL`
  const [settings] = await sql<{ config: string | null }[]>`
    SELECT widget_config AS config FROM settings LIMIT 1`
  const config = JSON.parse(settings?.config ?? '{}') as {
    launcherLabel?: string
    launcherGreeting?: string
    home?: {
      greeting?: string
      subtitle?: string
      cards?: { title?: string; subtitle?: string; url?: string }[]
    }
  }
  return [
    ...boards.map((board) => board.name),
    config.launcherLabel ?? '',
    config.launcherGreeting ?? '',
    config.home?.greeting ?? '',
    config.home?.subtitle ?? '',
    ...(config.home?.cards ?? []).flatMap((card) => [
      card.title ?? '',
      card.subtitle ?? '',
      card.url ?? '',
    ]),
  ].filter(Boolean)
}

test.describe('widget settings in the teammate language', () => {
  for (const locale of LOCALES) {
    test(
      `LANG-ADMIN-WIDGET-1-${locale} the widget settings and install page read in ${locale}`,
      { tag: '@core' },
      async ({ browser, newTeammate }) => {
        test.setTimeout(150_000)
        const words = catalogue(locale)
        const workspace = await workspaceName()
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        const allow = [
          workspace,
          mate.name,
          mate.email,
          MADE_NAMES,
          CODE,
          ...(await writtenTexts()),
        ]
        // The greeting placeholder shows the {name} token the widget fills in (first,
        // before CODE cuts the token out of it).
        allow.unshift(
          words['admin.settings.widget.settingsPage.greetingPlaceholder']!.replace(
            '{token}',
            '{name}'
          )
        )
        try {
          await openAdminIn(page, '/admin/settings/widget', locale)
          await expect(
            page.getByText(words['admin.settings.widget.homeCardsList.homeCards']!, {
              exact: true,
            })
          ).toBeVisible({ timeout: 20_000 })
          await expect(page.locator('html')).toHaveAttribute('lang', locale)
          await expectReads(page, locale, allow, 'widget settings')
          await snap(page, `widget-settings-${locale}`)

          // A built-in Home card's menu and its edit dialog, opened and cancelled.
          const typeName = words['admin.settings.widget.homeCardsList.typeArticleSearch']!
          const menu = page.getByRole('button', {
            name: words['admin.shell.settingsList.actionsFor']!.replace('{name}', typeName),
          })
          if (await menu.count()) {
            await menu.first().click()
            await expectReads(page, locale, allow, 'home card menu')
            await page
              .getByRole('menuitem', { name: words['admin.settings.widget.homeCardsList.edit'] })
              .click()
            const dialog = page.getByRole('dialog')
            await expect(dialog).toBeVisible({ timeout: 20_000 })
            await expectReads(page, locale, allow, 'edit home card dialog')
            await snap(page, `widget-settings-${locale}-edit-card`)
            await dialog
              .getByRole('button', { name: words['admin.settings.widget.homeCardsList.cancel'] })
              .click()
            await expect(page.getByRole('dialog')).toHaveCount(0)
          }

          await openAdminIn(page, '/admin/settings/widget/install', locale)
          const handInstall = page.getByRole('button', {
            name: new RegExp(words['admin.settings.widget.installPage.installWithoutAnAgent']!),
          })
          await expect(handInstall).toBeVisible({ timeout: 20_000 })
          await expect(page.locator('html')).toHaveAttribute('lang', locale)
          await expectReads(page, locale, allow, 'widget install')
          await snap(page, `widget-install-${locale}`)

          // The hand install steps, and the signing secret revealed and hidden again.
          await handInstall.click()
          await expect(
            page.getByRole('button', {
              name: words['admin.settings.widget.installPage.copySnippet'],
              exact: true,
            })
          ).toBeVisible({ timeout: 20_000 })
          const snippet = (await page.locator('pre code').first().textContent()) ?? ''
          await expectReads(page, locale, [...allow, snippet], 'widget hand install')
          await snap(page, `widget-install-${locale}-hand`)

          // Before the widget is seen, the secret sits in a closed section of its own.
          const reveal = page.getByRole('button', {
            name: words['admin.settings.widget.signingSecret.revealLabel'],
          })
          if (!(await reveal.isVisible())) {
            await page
              .getByRole('button', {
                name: new RegExp(words['admin.settings.widget.installPage.skipThisUnlessYou']!),
              })
              .click()
          }
          await expect(reveal).toBeVisible({ timeout: 20_000 })
          await reveal.click()
          await expect(
            page.getByRole('button', {
              name: words['admin.settings.widget.signingSecret.hideLabel'],
            })
          ).toBeVisible()
          const secret = (
            await page
              .locator('code')
              .filter({ hasText: /\S{16,}/ })
              .allTextContents()
          )
            .map((text) => text.trim())
            .filter(Boolean)
          await expectReads(page, locale, [...allow, snippet, ...secret], 'signing secret')
          await snap(page, `widget-install-${locale}-secret`)

          // The regenerate confirmation, opened and closed without regenerating.
          await page
            .getByRole('button', {
              name: words['admin.settings.widget.signingSecret.regenerateSigningSecret'],
            })
            .click()
          await expect(page.getByRole('alertdialog')).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, [...allow, snippet, ...secret], 'regenerate confirm')
          await snap(page, `widget-install-${locale}-regenerate`)
          await page.keyboard.press('Escape')
          await expect(page.getByRole('alertdialog')).toHaveCount(0)
        } finally {
          await context.close()
        }
      }
    )
  }

  test(
    'LANG-ADMIN-WIDGET-2 an English teammate sees the widget settings as before',
    { tag: '@core' },
    async ({ browser, newTeammate }) => {
      const { context, page } = await adminPage(browser, newTeammate, { chosen: 'en' })
      try {
        await page.goto('/admin/settings/widget')
        await expect(page.getByText('Home cards', { exact: true })).toBeVisible({
          timeout: 20_000,
        })
        await expect(page.getByText('Visibility', { exact: true })).toBeVisible()
        await expect(page.locator('html')).toHaveAttribute('lang', 'en')
        await page.goto('/admin/settings/widget/install')
        await expect(page.getByRole('button', { name: /Install without an agent/ })).toBeVisible({
          timeout: 20_000,
        })
      } finally {
        await context.close()
      }
    }
  )
})
