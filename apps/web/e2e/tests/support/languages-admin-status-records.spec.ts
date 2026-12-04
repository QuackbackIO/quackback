/**
 * The status page admin in the teammate's language with real records (area
 * LANG-ADMIN-STATUS), Languages plan phase 4, area A5: with an open incident
 * and a scheduled maintenance, the overview, the incident and maintenance
 * lists, both editors, the new maintenance window page, the New template form
 * with its impact choices and the Add subscriber form read in German and
 * Arabic, with no English from the catalogue, no raw message ids, no unfilled
 * placeholders and, in Arabic, no stray Latin words. The update text the
 * workspace wrote shows in its own direction (dir="auto"), so the Arabic check
 * reads it only when it is not marked.
 *
 * Set E2E_GALLERY_DIR to save a screenshot of each page and dialog.
 */
import type { APIRequestContext, Page } from '@playwright/test'
import { toUuid } from '@quackback/ids'
import { test, expect } from '../../support/fixtures'
import { catalogue, snap, words as say, sampleLocales } from '../../support/languages'
import { workspaceName } from '../../support/languages-people'
import { ticketApi } from '../../support/tickets'
import { supportDb } from '../../support/db'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { isolatedSettingsBaseline, patchSettings } from '../../support/isolated-settings'
import {
  adminLeftovers,
  adminPage,
  expectNoSidewaysScroll,
  openAdminIn,
} from '../../support/languages-admin'

const LOCALES = sampleLocales('de', 'ar')

/** Teammates and the service and record titles this spec makes (names, not update text). */
const MADE_NAMES = /(Teammate|Customer) [0-9a-z]{6,12}|(Service|Incident|Maintenance) \S+/

async function expectReads(
  page: Page,
  locale: string,
  allow: (string | RegExp)[],
  where: string,
  scope?: string
): Promise<void> {
  await page.waitForLoadState('networkidle')
  const found = await adminLeftovers(page, locale, { allow, scope })
  expect(found, `${locale} ${where}`).toEqual([])
  await expectNoSidewaysScroll(page)
}

async function created(res: Awaited<ReturnType<APIRequestContext['post']>>): Promise<string> {
  const text = await res.text()
  expect(res.ok(), text).toBe(true)
  return (JSON.parse(text) as { data: { id: string } }).data.id
}

/** Incident editor labels typed in English in the code, outside the catalogue. */
const UNCATALOGUED_EDITOR_LABELS = ['Notify subscribers', 'Emailed subscribers']

test.describe(
  'the status page admin with records in the teammate language',
  { tag: '@isolated' },
  () => {
    const baseline = isolatedSettingsBaseline()
    test.beforeEach(async () => {
      test.skip(!ISOLATED, ISOLATED_SKIP)
      await baseline.apply()
      await patchSettings({ feature_flags: { statusPage: true } })
    })
    test.afterEach(() => baseline.restore())

    for (const locale of LOCALES) {
      test(
        `LANG-ADMIN-STATUS-3-${locale} an open incident and a scheduled maintenance, their editors, and the maintenance, template and subscriber forms read in ${locale}`,
        { tag: '@core' },
        async ({ browser, newTeammate, marker, playwright, baseURL }) => {
          test.setTimeout(240_000)
          const words = catalogue(locale)
          const api = await ticketApi(playwright, baseURL)
          const serviceId = await created(
            await api.post('/api/v1/status/services', { data: { name: `Service ${marker}` } })
          )
          const incidentId = await created(
            await api.post('/api/v1/status/incidents', {
              data: {
                kind: 'incident',
                title: `Incident ${marker}`,
                status: 'investigating',
                affectedComponents: [{ componentId: serviceId, componentStatus: 'partial_outage' }],
                body: `Checkout requests fail for some people ${marker}`,
                notifySubscribers: false,
              },
            })
          )
          const maintenanceId = await created(
            await api.post('/api/v1/status/incidents', {
              data: {
                kind: 'maintenance',
                title: `Maintenance ${marker}`,
                status: 'scheduled',
                affectedComponents: [
                  { componentId: serviceId, componentStatus: 'under_maintenance' },
                ],
                body: `Database upgrade window ${marker}`,
                scheduledStartAt: new Date(Date.now() + 86_400_000).toISOString(),
                scheduledEndAt: new Date(Date.now() + 90_000_000).toISOString(),
                notifySubscribers: false,
              },
            })
          )
          await api.dispose()

          const workspace = await workspaceName()
          const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
          const allow = [
            workspace,
            mate.name,
            mate.email,
            MADE_NAMES,
            // The incident's own update, as written, which the overview
            // shows without a written-text mark.
            `Checkout requests fail for some people ${marker}`,
            ...UNCATALOGUED_EDITOR_LABELS,
          ]
          try {
            for (const [view, title] of [
              ['overview', `Incident ${marker}`],
              ['open', `Incident ${marker}`],
              ['maintenance', `Maintenance ${marker}`],
            ] as const) {
              await openAdminIn(page, `/admin/status?view=${view}`, locale)
              await expect(page.getByText(title).first()).toBeVisible({ timeout: 20_000 })
              await expectReads(page, locale, allow, `status ${view} with records`)
              await snap(page, `status-${locale}-${view}-with-records`)
            }

            // Each editor, with its footer's keyboard hint worded.
            for (const [id, where] of [
              [incidentId, 'incident editor'],
              [maintenanceId, 'maintenance editor'],
            ] as const) {
              await page.goto(`/admin/status?view=overview&incident=${id}`)
              const editor = page.getByRole('dialog').first()
              await expect(
                editor.getByText(words['admin.status.incidentEditor.hintToPost']).first()
              ).toBeVisible({ timeout: 20_000 })
              await expectReads(page, locale, allow, where, '[role="dialog"]')
              await snap(page, `status-${locale}-${where.replace(' ', '-')}`)
              await page.keyboard.press('Escape')
              await expect(editor).toBeHidden()
            }

            // Schedule maintenance on the overview opens the new window's page.
            await openAdminIn(page, '/admin/status?view=overview', locale)
            await page
              .getByRole('link', { name: say(locale, 'admin.status.maintenance.scheduleButton') })
              .first()
              .click({ timeout: 15_000 })
            await expect(page).toHaveURL(/\/admin\/status\/maintenance\/new/, { timeout: 15_000 })
            await expect(
              page.getByText(say(locale, 'admin.status.maintenance.new')).first()
            ).toBeVisible({ timeout: 20_000 })
            await expectReads(page, locale, allow, 'schedule maintenance')
            await snap(page, `status-${locale}-schedule-maintenance`)

            // The New template form, then its impact choices.
            await openAdminIn(page, '/admin/status?view=templates', locale)
            await page
              .getByRole('button', { name: words['admin.status.templatesView.newTemplateButton'] })
              .first()
              .click({ timeout: 15_000 })
            const form = page.getByRole('dialog').first()
            await expect(
              form.getByText(words['admin.status.templatesView.impact']).first()
            ).toBeVisible({
              timeout: 10_000,
            })
            await expectReads(page, locale, allow, 'new template', '[role="dialog"]')
            await form.getByRole('combobox').first().click()
            const choices = page.getByRole('listbox').first()
            await expect(choices.getByRole('option')).toHaveCount(3)
            await expectReads(page, locale, allow, 'template impact choices', '[role="listbox"]')
            await snap(page, `status-${locale}-template-impact`)
            await page.keyboard.press('Escape')
            await page.keyboard.press('Escape')

            await openAdminIn(page, '/admin/status?view=subscribers', locale)
            await page
              .getByRole('button', {
                name: words['admin.status.subscribersView.newSubscriberButton'],
              })
              .first()
              .click({ timeout: 15_000 })
            await expect(page.getByRole('dialog').first()).toBeVisible({ timeout: 10_000 })
            await expectReads(page, locale, allow, 'add subscriber', '[role="dialog"]')
            await snap(page, `status-${locale}-add-subscriber`)
          } finally {
            // The REST API has no delete; later status specs expect no open records.
            const sql = supportDb()
            await sql`UPDATE status_incidents SET deleted_at = NOW()
            WHERE id IN (${toUuid(incidentId)}, ${toUuid(maintenanceId)})`
            await sql`UPDATE status_components SET deleted_at = NOW() WHERE id = ${toUuid(serviceId)}`
            await context.close()
          }
        }
      )
    }
  }
)
