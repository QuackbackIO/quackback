/**
 * A provider's own settings page in the teammate's language (area
 * LANG-ADMIN-PROVIDERS), Languages plan phase 4, areas A9 and A10: a provider
 * before it is connected (setup steps, the header actions, a connect form),
 * and two connected providers with the parts only a connected page shows
 * (health, sync history, status mapping, the channel router and the
 * disconnect confirmation), read in German and Arabic (right to left) with the checks of the other admin area specs.
 *
 * Two providers are connected for the run (a tracker and a chat provider,
 * no tokens, so nothing calls a provider), which every page of the workspace
 * sees; the spec runs in the serial project and removes both rows after.
 *
 * Set E2E_GALLERY_DIR to save a screenshot of each page and dialog.
 */
import type { Locator } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { catalogue, snap, sampleLocales } from '../../support/languages'
import { workspaceName } from '../../support/languages-people'
import { adminPage, openAdminIn } from '../../support/languages-admin'
import { MADE_NAMES, expectReads } from '../../support/languages-admin-workspace'
import {
  removeIntegration,
  seedIntegration,
  type SeededIntegration,
} from '../../product/integrations'
import { PROVIDER_NAMES, PROVIDER_TERMS } from '../../support/languages-admin-integrations'

const LOCALES = sampleLocales('de', 'ar')

/**
 * A provider's panel can be sent to the browser after the rest of the
 * page, as a hidden copy that is then moved into place. On a slow load the
 * browser has already drawn the panel itself by then, so for a moment the
 * text is in the page twice, once hidden. Wait for the one that shows, then
 * for the hidden copy to go: a second copy that stays is a real duplicate.
 */
async function expectShownOnce(text: Locator): Promise<void> {
  await expect(text.filter({ visible: true })).toBeVisible({ timeout: 20_000 })
  await expect(text).toHaveCount(1, { timeout: 20_000 })
}

test.describe.configure({ mode: 'serial' })

let tracker: SeededIntegration
let chat: SeededIntegration

test.beforeAll(async () => {
  tracker = await seedIntegration('linear', { channelId: 'team-languages' })
  chat = await seedIntegration('discord', {})
})

test.afterAll(async () => {
  if (tracker) await removeIntegration(tracker)
  if (chat) await removeIntegration(chat)
})

test.describe("a provider's page in the teammate language", () => {
  for (const locale of LOCALES) {
    test(
      `LANG-ADMIN-PROVIDERS-1-${locale} a provider's page reads in ${locale}, before and after connecting`,
      { tag: '@core' },
      async ({ browser, newTeammate }) => {
        test.setTimeout(180_000)
        const words = catalogue(locale)
        const w = (key: string) => {
          const value = words[key]
          if (!value) throw new Error(`no ${locale} message ${key}`)
          return value
        }
        const workspace = await workspaceName()
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        const allow = [
          workspace,
          mate.name,
          mate.email,
          MADE_NAMES,
          PROVIDER_NAMES,
          ...PROVIDER_TERMS,
        ]
        try {
          // Before connecting: the setup card with its steps.
          await openAdminIn(page, '/admin/settings/integrations/asana', locale)
          await expect(
            page.getByText(w('admin.integrationProviders.asana.setup.title'), { exact: true })
          ).toBeVisible({ timeout: 20_000 })
          await expect(
            page.getByText(w('admin.integrationProviders.asana.setup.summary'), { exact: true })
          ).toBeVisible()
          await expectReads(page, locale, allow, 'provider setup')
          await snap(page, `providers-${locale}-setup`)

          // A connect that needs typed input sits in the setup card.
          await openAdminIn(page, '/admin/settings/integrations/zapier', locale)
          await expectShownOnce(
            page.getByText(w('admin.integrationProviders.zapier.urlLabel'), { exact: true })
          )
          await expectReads(page, locale, allow, 'provider connect form')
          await snap(page, `providers-${locale}-connect-form`)

          // A connected tracker: health, its panel, status mapping, and the
          // sync history dialog.
          await openAdminIn(page, '/admin/settings/integrations/linear', locale)
          await page
            .getByRole('button', {
              name: w('admin.settings.integrations.area.connection'),
              exact: true,
            })
            .click()
          await expectShownOnce(
            page.getByText(w('admin.integrationProviders.common.integrationEnabled'), {
              exact: true,
            })
          )
          await expect(
            page.getByText(w('admin.integrationProviders.common.teamsFailed'), { exact: true })
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'connected tracker')
          await snap(page, `providers-${locale}-tracker`)

          await page
            .getByRole('button', {
              name: w('admin.settings.integrations.integrationHealthPanel.viewSyncHistory'),
            })
            .click()
          const history = page.getByRole('dialog')
          await expect(
            history.getByText(w('admin.settings.integrations.integrationDetail.syncHistory'), {
              exact: true,
            })
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'sync history')
          await snap(page, `providers-${locale}-sync-history`)
          await page.keyboard.press('Escape')
          await expect(page.getByRole('dialog')).toHaveCount(0)

          // A connected chat provider: the channel router, then the disconnect
          // confirmation, cancelled.
          await openAdminIn(page, '/admin/settings/integrations/discord', locale)
          await page
            .getByRole('button', {
              name: w('admin.settings.integrations.area.connection'),
              exact: true,
            })
            .click()
          await expectShownOnce(
            page.getByText(w('admin.settings.integrations.area.destination'), {
              exact: true,
            })
          )
          await expectReads(page, locale, allow, 'connected chat provider')
          await snap(page, `providers-${locale}-router`)

          // A save that never reaches the server reads in the language, not as
          // the browser's own English.
          await page.route('**/_serverFn/**', (route) =>
            route.request().method() === 'POST' ? route.abort('failed') : route.continue()
          )
          await page
            .getByRole('switch', {
              name: w('admin.integrationProviders.common.notificationsEnabled'),
            })
            .click()
          const unreachable = (await page.evaluate(() => navigator.onLine))
            ? w('admin.shell.errorNotice.unreachable')
            : w('admin.shell.errorNotice.offline')
          await expect(
            page.getByText(
              `${/[.!?]$/.test(unreachable) ? unreachable : `${unreachable}.`} ${w(
                'admin.shell.errorNotice.connectionDescription'
              )}`,
              { exact: true }
            )
          ).toBeVisible({ timeout: 20_000 })
          await expect(page.getByText(/failed to fetch|networkerror/i)).toHaveCount(0)
          await snap(page, `providers-${locale}-save-failed`)
          await page.unroute('**/_serverFn/**')

          await page
            .getByRole('button', {
              name: w('admin.settings.integrations.oauthConnectionActions.disconnect'),
            })
            .first()
            .click()
          const confirm = page.getByRole('alertdialog').or(page.getByRole('dialog'))
          await expect(
            confirm.getByText(
              w('admin.settings.integrations.oauthConnectionActions.stops.notifications').replace(
                '{name}',
                'Discord'
              ),
              { exact: true }
            )
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'disconnect confirmation')
          await snap(page, `providers-${locale}-disconnect`)
          await page.keyboard.press('Escape')
          await expect(confirm).toHaveCount(0)
        } finally {
          await context.close()
        }
      }
    )
  }

  for (const locale of ['de', 'ar'] as const) {
    test(
      `LANG-ADMIN-PROVIDERS-3-${locale} a refused connect reads in ${locale}`,
      { tag: '@core' },
      async ({ browser, newTeammate }) => {
        // Two page loads and a refused save: more than the 30 s default on a busy machine.
        test.setTimeout(90_000)
        const words = catalogue(locale)
        const w = (key: string) => {
          const value = words[key]
          if (!value) throw new Error(`no ${locale} message ${key}`)
          return value
        }
        const { context, page } = await adminPage(browser, newTeammate, { chosen: locale })
        try {
          await openAdminIn(page, '/admin/settings/integrations/zapier', locale)
          // A URL that is not the provider's own: the server refuses it before any request.
          const save = page.getByRole('button', {
            name: w('admin.settings.integrations.webhookConnectionActions.save'),
            exact: true,
          })
          // The form is server rendered and Save stays disabled until the
          // field's state holds a URL: what is typed before hydration is lost,
          // so type again until Save can be pressed.
          await expect(async () => {
            await page.locator('#webhook-url').fill('')
            await page.locator('#webhook-url').fill('https://example.com/hook')
            await expect(save).toBeEnabled({ timeout: 2_000 })
          }).toPass({ timeout: 30_000 })
          await save.click()
          await expect(
            page.getByText(
              w('admin.shell.errorNotice.code.invalidWebhookUrl').replace(
                '{host}',
                'hooks.zapier.com'
              ),
              { exact: true }
            )
          ).toBeVisible({ timeout: 20_000 })
          await expect(page.getByText('Webhook URL must be a hooks.zapier.com URL')).toHaveCount(0)
          await snap(page, `providers-${locale}-connect-refused`)
        } finally {
          await context.close()
        }
      }
    )
  }
})
