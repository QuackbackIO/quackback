/**
 * The help center and the status page admin in the teammate's language (areas
 * LANG-ADMIN-HELPCENTER and LANG-ADMIN-STATUS), Languages plan phase 4, area
 * A5: the article list, its filters, an article in the editor, the category
 * form, the status overview, incidents, services, templates and subscribers
 * read in German, Arabic (right to left) and Traditional Chinese, with no
 * English from the catalogue, no raw message ids, no unfilled placeholders
 * and, in Arabic and Chinese, no stray Latin words; the page carries the
 * teammate's lang and dir, never scrolls sideways, and its labels stay within
 * two lines. The key actions still work in another language: opening an
 * article, the New category and Report incident dialogs, an incident link
 * that leads nowhere, and creating a service. An English teammate sees the
 * pages as before.
 *
 * Article, collection, service and incident names, and language names (each
 * named in itself), are workspace data or names: the admin marks the data
 * dir="auto", and the language names are allowed by name.
 *
 * Set E2E_GALLERY_DIR to save a screenshot of each page and dialog.
 */
import { randomUUID } from 'node:crypto'
import type { Page } from '@playwright/test'
import { fromUuid } from '@quackback/ids'
import { test, expect } from '../../support/fixtures'
import { catalogue, seedArticle, seedCollection, snap } from '../../support/languages'
import { workspaceName } from '../../support/languages-people'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { isolatedSettingsBaseline, patchSettings } from '../../support/isolated-settings'
import {
  adminLeftovers,
  adminPage,
  expectAdminIn,
  expectNoSidewaysScroll,
  lineCounts,
  openAdminIn,
} from '../../support/languages-admin'

const LOCALES = ['de', 'ar', 'zh-tw'] as const

/**
 * The help center and the status page are modules a workspace turns on; the
 * suite's workspace starts with them off, so these tests turn them on (and
 * put the settings back after each test).
 */
function modulesOn() {
  const baseline = isolatedSettingsBaseline()
  test.beforeEach(async () => {
    test.skip(!ISOLATED, ISOLATED_SKIP)
    await baseline.apply()
    await patchSettings({ feature_flags: { helpCenter: true, statusPage: true } })
  })
  test.afterEach(() => baseline.restore())
}

/** Teammates, customers, collections and articles the suites make. */
const MADE_NAMES =
  /(Teammate|Customer) [0-9a-z]{6,12}|(Collection|Article|Service|Segment|Company) \S+/

/** Each product language named in itself, as the editor's language bar shows it. */
const LANGUAGE_NAMES = [
  'English',
  'Deutsch',
  'Français',
  'Español',
  'Русский',
  'Português (Brasil)',
  'Nederlands',
  'Polski',
  'Українська',
]

const LABELS =
  '[data-side-pane] button, [data-side-pane] a, [role="menuitem"], [role="tab"], th, [role="columnheader"]'

/**
 * The help center's side pane lists every collection, and the shared suite
 * leaves thousands: measure its fixed rows (the status filters) rather than
 * each collection, which only repeats one row layout.
 */
const HC_LABELS =
  '[data-side-pane] > div > div:first-child button, [role="menuitem"], [role="tab"], th, [role="columnheader"]'

async function expectReads(
  page: Page,
  locale: string,
  allow: (string | RegExp)[],
  where: string,
  scope?: string,
  labels = LABELS
): Promise<void> {
  await page.waitForLoadState('networkidle')
  const found = await adminLeftovers(page, locale, { allow, scope })
  expect(found, `${locale} ${where}`).toEqual([])
  await expectNoSidewaysScroll(page)
  // One check over every label: the help center can hold thousands of rows,
  // and an expect per row costs more than the page itself.
  const wrapped = (await lineCounts(page, labels)).filter(({ lines }) => lines > 2)
  expect(wrapped, `${locale} ${where}: labels past two lines`).toEqual([])
}

test.describe('the help center admin in the teammate language', { tag: '@isolated' }, () => {
  modulesOn()
  for (const locale of LOCALES) {
    test(
      `LANG-ADMIN-HELPCENTER-1-${locale} the article list, its filters, an article in the editor and the category form read in ${locale}`,
      { tag: '@core' },
      async ({ browser, newTeammate, marker }) => {
        // The shared suite's deleted items list is long; scanning it takes time.
        test.setTimeout(300_000)
        const words = catalogue(locale)
        const collection = await seedCollection({ name: `Collection ${marker}` })
        const article = await seedArticle(collection, {
          title: `Article ${marker}`,
          body: `Body for ${marker}`,
        })
        const workspace = await workspaceName()
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        const allow = [workspace, mate.name, mate.email, MADE_NAMES, ...LANGUAGE_NAMES]
        try {
          await openAdminIn(page, '/admin/help-center', locale)
          await expect(
            page.getByRole('button', { name: words['admin.helpCenter.finder.newArticle'] }).first()
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'article list', undefined, HC_LABELS)
          await snap(page, `hc-${locale}-articles`)

          // The article in the editor: title field, sidebar and language bar. A
          // workspace with thousands of collections (a long-lived e2e database)
          // renders the list for many seconds before the editor's chunk loads.
          await page.goto(`/admin/help-center?article=${fromUuid('article', article.uuid)}`)
          await expect(
            page
              .getByRole('dialog')
              .getByLabel(words['admin.helpCenter.formFields.articleTitle'])
              .first()
          ).toHaveValue(article.title, { timeout: 90_000 })
          await expectReads(page, locale, allow, 'article editor', '[role=\"dialog\"]', HC_LABELS)
          await snap(page, `hc-${locale}-article-editor`)
          await page.keyboard.press('Escape')

          // Article performance and deleted items.
          await openAdminIn(page, '/admin/help-center?performance=true', locale)
          await expect(
            page.getByText(words['admin.helpCenter.articlePerformanceTable.rankedByViews'])
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'article performance', undefined, HC_LABELS)
          await snap(page, `hc-${locale}-performance`)

          await openAdminIn(page, '/admin/help-center?deleted=true', locale)
          await expect(
            page.getByText(words['admin.helpCenter.finder.deletedCategories']).first()
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'deleted items', undefined, HC_LABELS)
          await snap(page, `hc-${locale}-deleted`)

          // The New category form opens and closes.
          await openAdminIn(page, '/admin/help-center', locale)
          await page
            .getByRole('button', { name: words['admin.helpCenter.filters.newCategory'] })
            .first()
            .click()
          const dialog = page.getByRole('dialog').first()
          await expect(
            dialog.getByText(words['admin.helpCenter.categoryFormDialog.newCategory']).first()
          ).toBeVisible({ timeout: 10_000 })
          await expectReads(page, locale, allow, 'new category', '[role=\"dialog\"]', HC_LABELS)
          await snap(page, `hc-${locale}-new-category`)
          await dialog
            .getByRole('button', { name: words['admin.helpCenter.categoryFormDialog.cancel'] })
            .click()
          await expect(dialog).toBeHidden()
        } finally {
          await context.close()
        }
      }
    )
  }
})

test.describe('the status page admin in the teammate language', { tag: '@isolated' }, () => {
  modulesOn()
  for (const locale of LOCALES) {
    test(
      `LANG-ADMIN-STATUS-1-${locale} the overview, incidents, services, templates and subscribers read in ${locale}; a service is created`,
      { tag: '@core' },
      async ({ browser, newTeammate, marker }) => {
        test.setTimeout(120_000)
        const words = catalogue(locale)
        const workspace = await workspaceName()
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        const allow = [workspace, mate.name, mate.email, MADE_NAMES]
        const service = `Service ${marker}`
        try {
          for (const [view, ready] of [
            ['overview', 'admin.status.admin.overview'],
            ['all', 'admin.status.admin.allIncidents'],
            ['templates', 'admin.status.admin.templates'],
            ['subscribers', 'admin.status.admin.subscribers'],
            ['components', 'admin.status.admin.services'],
          ] as const) {
            await openAdminIn(page, `/admin/status?view=${view}`, locale)
            await expect(page.getByText(words[ready]).first()).toBeVisible({ timeout: 20_000 })
            await expectReads(page, locale, allow, `status ${view}`)
            await snap(page, `status-${locale}-${view}`)
          }

          // A new service, created through the worded form.
          await page
            .getByRole('button', { name: words['admin.status.componentsView.newServiceButton'] })
            .first()
            .click()
          const dialog = page.getByRole('dialog').first()
          await expect(
            dialog.getByText(words['admin.status.componentsView.newService']).first()
          ).toBeVisible({ timeout: 10_000 })
          await expectReads(page, locale, allow, 'new service', '[role="dialog"]')
          await snap(page, `status-${locale}-new-service`)
          await dialog.getByRole('textbox').first().fill(service)
          await dialog
            .getByRole('button', { name: words['admin.status.componentsView.createService'] })
            .click()
          await expect(dialog).toBeHidden({ timeout: 15_000 })
          await expect(page.getByText(service, { exact: true }).first()).toBeVisible({
            timeout: 15_000,
          })
          await expectReads(page, locale, [...allow, service], 'services with a new one')

          // The Report incident dialog opens and closes.
          await openAdminIn(page, '/admin/status?view=overview', locale)
          await page
            .getByRole('button', {
              name: words['admin.status.reportIncidentDialog.reportIncident'],
            })
            .first()
            .click()
          const report = page.getByRole('dialog').first()
          await expect(report).toBeVisible({ timeout: 10_000 })
          await expectReads(page, locale, [...allow, service], 'report incident', '[role="dialog"]')
          await snap(page, `status-${locale}-report-incident`)
          await report
            .getByRole('button', { name: words['admin.status.reportIncidentDialog.cancel'] })
            .click()
          await expect(report).toBeHidden()

          // An incident link that leads nowhere: the editor's not-found shell.
          // The open dialog hides the rail from the accessibility tree, so the
          // page is not waited on through the rail.
          await page.goto(
            `/admin/status?view=overview&incident=${fromUuid('status_incident', randomUUID())}`
          )
          const missing = page.getByRole('dialog').first()
          await expect(
            missing.getByText(words['admin.status.incidentEditor.incidentNotFound']).first()
          ).toBeVisible({ timeout: 15_000 })
          await expect(
            missing.getByText(words['admin.status.incidentEditor.sectionIncidents']).first()
          ).toBeVisible()
          await expect(missing).toHaveAccessibleName(words['admin.status.incidentEditor.srTitle'])
          await expectReads(page, locale, allow, 'incident not found', '[role="dialog"]')
          await snap(page, `status-${locale}-incident-not-found`)
        } finally {
          await context.close()
        }
      }
    )
  }

  test(
    'LANG-ADMIN-STATUS-2 an English teammate sees the help center and status admin as before',
    { tag: '@core' },
    async ({ browser, newTeammate }) => {
      test.setTimeout(90_000)
      const { context, page } = await adminPage(browser, newTeammate, { chosen: 'en' })
      try {
        await openAdminIn(page, '/admin/help-center', 'en')
        await expectAdminIn(page, 'en', true)
        await expect(page.getByRole('button', { name: 'New article' }).first()).toBeVisible({
          timeout: 20_000,
        })
        await openAdminIn(page, '/admin/status?view=components', 'en')
        await expect(page.getByRole('button', { name: 'New service' }).first()).toBeVisible({
          timeout: 20_000,
        })
        await openAdminIn(page, '/admin/status?view=templates', 'en')
        await expect(page.getByText('Templates').first()).toBeVisible()
      } finally {
        await context.close()
      }
    }
  )
})
