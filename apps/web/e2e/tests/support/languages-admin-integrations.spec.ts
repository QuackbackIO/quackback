/**
 * The integrations list in the teammate's language (area
 * LANG-ADMIN-INTEGRATIONS), Languages plan phase 4, areas A9 and A10: the
 * integrations list with its category chips (one picked, then All again) and
 * an unconfigured provider's credentials dialog, read in German, Arabic (right
 * to left) and French with the checks of the other admin area specs: no
 * English, no raw ids or placeholders, no Latin leftovers in Arabic, no
 * sideways scroll, labels within two lines, and the teammate's lang and dir.
 *
 * Provider names are product names and stay as written.
 *
 * Set E2E_GALLERY_DIR to save a screenshot of each page and dialog.
 */
import { test, expect } from '../../support/fixtures'
import { catalogue, snap } from '../../support/languages'
import { workspaceName } from '../../support/languages-people'
import { adminPage, expectAdminIn } from '../../support/languages-admin'
import { MADE_NAMES, expectReads } from '../../support/languages-admin-workspace'

const LOCALES = ['de', 'ar', 'fr'] as const

/** Provider and protocol names, kept as written. */
const PRODUCTS =
  /\b(Asana|Azure DevOps|ClickUp|Discord|Freshdesk|GitHub|GitLab|HubSpot|Intercom|Jira|Linear|Make|[Mm]onday\.com|Monday|n8n|Notion|ntfy|Salesforce|Segment|Shortcut|Slack|Microsoft Teams|Teams|Stripe|Trello|Zapier|Zendesk|OAuth|CRM|API|URL|ID)\b/g

test.describe('the integrations list in the teammate language', () => {
  for (const locale of LOCALES) {
    test(
      `LANG-ADMIN-INTEGRATIONS-1-${locale} the integrations list reads in ${locale}`,
      { tag: '@core' },
      async ({ browser, newTeammate }) => {
        test.setTimeout(120_000)
        const words = catalogue(locale)
        const w = (key: string) => {
          const value = words[key]
          if (!value) throw new Error(`no ${locale} message ${key}`)
          return value
        }
        const workspace = await workspaceName()
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        const allow = [workspace, mate.name, mate.email, MADE_NAMES, PRODUCTS]
        try {
          await page.goto('/admin/settings/integrations')
          await expectAdminIn(page, locale, true)
          const chips = page.getByRole('group', {
            name: w('admin.settings.integrations.integrationList.categories'),
          })
          const all = chips.getByRole('button', {
            name: new RegExp(`^${w('admin.settings.integrations.integrationList.all')}`),
          })
          await expect(all).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'integrations list')
          await snap(page, `integrations-${locale}-list`)

          // Pick a category chip, then go back to All.
          const notifications = chips.getByRole('button', {
            name: new RegExp(`^${w('admin.integrationCatalog.category.notifications')}`),
          })
          await notifications.click()
          await expect(notifications).toHaveAttribute('aria-pressed', 'true')
          await expectReads(page, locale, allow, 'integrations category')
          await snap(page, `integrations-${locale}-category`)
          await all.click()
          await expect(all).toHaveAttribute('aria-pressed', 'true')

          // An unconfigured provider opens its credentials dialog.
          const unconfigured = page.locator('button[data-settings-tile]').first()
          if (await unconfigured.count()) {
            await unconfigured.click()
            const dialog = page.getByRole('dialog')
            await expect(dialog).toBeVisible({ timeout: 20_000 })
            // The form loads with the dialog; read it once its fields are in.
            await expect(
              dialog.getByRole('button', {
                name: w('admin.settings.integrations.credentialsForm.save'),
                exact: true,
              })
            ).toBeVisible({ timeout: 20_000 })
            await expectReads(page, locale, allow, 'credentials dialog')
            await snap(page, `integrations-${locale}-credentials`)
            await page.keyboard.press('Escape')
            await expect(page.getByRole('dialog')).toHaveCount(0)
          }

          // A provider's own page is not translated yet: English document, translated rail.
          await page.goto('/admin/settings/integrations/slack')
          await expectAdminIn(page, locale, false)
        } finally {
          await context.close()
        }
      }
    )
  }

  test(
    'LANG-ADMIN-INTEGRATIONS-2 an English teammate sees the integrations list as before',
    { tag: '@core' },
    async ({ browser, newTeammate }) => {
      const { context, page } = await adminPage(browser, newTeammate, { chosen: 'en' })
      try {
        await page.goto('/admin/settings/integrations')
        await expect(
          page
            .getByRole('group', { name: 'Categories' })
            .getByRole('button', { name: /^Notifications/ })
        ).toBeVisible({
          timeout: 20_000,
        })
        await expect(page.locator('html')).toHaveAttribute('lang', 'en')
      } finally {
        await context.close()
      }
    }
  )
})
