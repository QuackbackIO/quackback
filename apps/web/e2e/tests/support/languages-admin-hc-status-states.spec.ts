/**
 * The help center and status page admin's less travelled states in the
 * teammate's language (areas LANG-ADMIN-HELPCENTER and LANG-ADMIN-STATUS),
 * Languages plan phase 4, area A5: the New article dialog's footer buttons,
 * the badge on a subscriber who follows only some services, and the
 * no-access state a role without a status permission sees. Each reads in
 * German and Arabic, with no English from the catalogue and, in Arabic, no
 * stray Latin words.
 *
 * Set E2E_GALLERY_DIR to save a screenshot of each state.
 */
import { randomUUID } from 'node:crypto'
import type { APIRequestContext } from '@playwright/test'
import { toUuid } from '@quackback/ids'
import { test, expect } from '../../support/fixtures'
import { catalogue, snap, sampleLocales } from '../../support/languages'
import { workspaceName } from '../../support/languages-people'
import { ticketApi } from '../../support/tickets'
import { supportDb } from '../../support/db'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { isolatedSettingsBaseline, patchSettings } from '../../support/isolated-settings'
import { adminLeftovers, adminPage, openAdminIn } from '../../support/languages-admin'

const LOCALES = sampleLocales('de', 'ar')

/** A subscriber following one service, as its badge reads in each language. */
const ONE_SERVICE: Record<(typeof LOCALES)[number], string> = { de: '1 Dienst', ar: 'خدمة واحدة' }

/** Teammates, customers and services the suites make. */
const MADE_NAMES = /(Teammate|Customer) [0-9a-z]{6,12}|(Service|Segment|Company) \S+/

const PERMISSIONS = ['status_page.publish', 'status_page.manage']

async function created(res: Awaited<ReturnType<APIRequestContext['post']>>): Promise<string> {
  const text = await res.text()
  expect(res.ok(), text).toBe(true)
  return (JSON.parse(text) as { data: { id: string } }).data.id
}

test.describe(
  'the help center and status admin states in the teammate language',
  { tag: '@isolated' },
  () => {
    const baseline = isolatedSettingsBaseline()
    test.beforeEach(async () => {
      test.skip(!ISOLATED, ISOLATED_SKIP)
      await baseline.apply()
      await patchSettings({ feature_flags: { helpCenter: true, statusPage: true } })
    })
    test.afterEach(() => baseline.restore())

    for (const locale of LOCALES) {
      test(
        `LANG-ADMIN-HELPCENTER-2-${locale} the New article dialog's footer buttons read in ${locale}`,
        { tag: '@core' },
        async ({ browser, newTeammate }) => {
          test.setTimeout(180_000)
          const words = catalogue(locale)
          const workspace = await workspaceName()
          const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
          try {
            await openAdminIn(page, '/admin/help-center', locale)
            await page
              .getByRole('button', { name: words['admin.helpCenter.finder.newArticle'] })
              .first()
              .click({ timeout: 30_000 })
            // A workspace with thousands of collections (a long-lived e2e
            // database) renders the list for many seconds before the dialog.
            const dialog = page.getByRole('dialog').first()
            await expect(
              dialog.getByRole('button', {
                name: words['admin.helpCenter.createArticleDialog.publish'],
                exact: true,
              })
            ).toBeVisible({ timeout: 90_000 })
            await expect(
              dialog.getByRole('button', {
                name: words['admin.helpCenter.createArticleDialog.saveDraft'],
                exact: true,
              })
            ).toBeVisible()
            await page.waitForLoadState('networkidle')
            const found = await adminLeftovers(page, locale, {
              allow: [workspace, mate.name, mate.email, MADE_NAMES],
              scope: '[role="dialog"]',
            })
            expect(found, `${locale} new article dialog`).toEqual([])
            await snap(page, `hc-${locale}-new-article`)
          } finally {
            await context.close()
          }
        }
      )

      test(
        `LANG-ADMIN-STATUS-4-${locale} a subscriber who follows one service is badged in ${locale}`,
        { tag: '@core' },
        async ({ browser, newTeammate, marker, playwright, baseURL }) => {
          test.setTimeout(180_000)
          const api = await ticketApi(playwright, baseURL)
          const serviceId = await created(
            await api.post('/api/v1/status/services', { data: { name: `Service ${marker}` } })
          )
          await api.dispose()
          const workspace = await workspaceName()
          const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
          const sql = supportDb()
          const subscriptionId = randomUUID()
          await sql`INSERT INTO status_subscriptions (id, principal_id, scope, component_ids, source)
            VALUES (${subscriptionId}, ${toUuid(mate.principalId)}, 'components',
              ${sql.json([serviceId])}, 'self_serve')`
          try {
            await openAdminIn(page, '/admin/status?view=subscribers', locale)
            const row = page.locator('div.group', { hasText: mate.email }).first()
            await expect(row).toBeVisible({ timeout: 20_000 })
            await expect(row.locator('[data-slot="badge"]').first()).toHaveText(ONE_SERVICE[locale])
            await page.waitForLoadState('networkidle')
            const found = await adminLeftovers(page, locale, {
              // The subscribers view's tab labels are typed in English, outside the catalogue.
              allow: [
                workspace,
                mate.name,
                mate.email,
                MADE_NAMES,
                'Subscribers',
                'Following an incident',
                'Awaiting confirmation',
              ],
            })
            expect(found, `${locale} subscribers with a service badge`).toEqual([])
            await snap(page, `status-${locale}-subscriber-service-badge`)
          } finally {
            await sql`DELETE FROM status_subscriptions WHERE id = ${subscriptionId}`
            await sql`UPDATE status_components SET deleted_at = NOW() WHERE id = ${toUuid(serviceId)}`
            await context.close()
          }
        }
      )

      for (const [role, path, titleKey, descriptionKey] of [
        [
          'e2e_scoped_agent',
          '/admin/status',
          'admin.status.access.youDontHaveAccess2',
          'admin.status.access.needsEither',
        ],
        [
          'contributor',
          '/admin/status?view=components',
          'admin.status.access.youDontHaveAccess',
          'admin.status.access.needsManage',
        ],
      ] as const) {
        test(
          `LANG-ADMIN-STATUS-5-${locale}-${role} the no-access state reads in ${locale}`,
          { tag: '@core' },
          async ({ browser, newTeammate }) => {
            test.setTimeout(120_000)
            const words = catalogue(locale)
            const workspace = await workspaceName()
            const { context, page, mate } = await adminPage(browser, newTeammate, {
              chosen: locale,
              roleKey: role,
            })
            try {
              await openAdminIn(page, path, locale)
              await expect(page.getByText(words[titleKey], { exact: true })).toBeVisible({
                timeout: 20_000,
              })
              const description = words[descriptionKey]!.replace(
                '{permission}',
                'status_page.manage'
              )
                .replace('{publish}', 'status_page.publish')
                .replace('{manage}', 'status_page.manage')
              await expect(page.getByText(description, { exact: true })).toBeVisible()
              await page.waitForLoadState('networkidle')
              const found = await adminLeftovers(page, locale, {
                allow: [workspace, mate.name, mate.email, ...PERMISSIONS],
              })
              expect(found, `${locale} status no-access for ${role}`).toEqual([])
              await snap(page, `status-${locale}-no-access-${role}`)
            } finally {
              await context.close()
            }
          }
        )
      }
    }
  }
)
