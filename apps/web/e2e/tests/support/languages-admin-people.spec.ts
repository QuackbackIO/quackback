/**
 * People and segments in the teammate's language (area LANG-ADMIN-PEOPLE),
 * Languages plan phase 4, area A4: the users list, a person's profile, the
 * segment form, leads, companies and invitations read in German and Arabic
 * (right to left) and Simplified Chinese, with no English from the
 * catalogue, no raw message ids, no unfilled placeholders and, in Arabic and
 * Chinese, no stray Latin words; the page carries the teammate's lang and
 * dir, never scrolls sideways, and its menu, tab and column labels stay
 * within two lines. The key actions still work in another language:
 * filtering, sorting, opening a profile and its menu, creating and deleting
 * a segment, creating a company and opening it, and the invitation form's
 * check. An English teammate sees the pages as before.
 *
 * People's and companies' names, emails, segment and tag names and attribute
 * keys are workspace data: the admin marks them dir="auto", and the scan
 * skips them. The workspace and teammate names are listed as data too.
 *
 * Set E2E_GALLERY_DIR to save a screenshot of each page and dialog.
 */
import type { Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { catalogue, snap, sampleLocales } from '../../support/languages'
import { workspaceName } from '../../support/languages-people'
import { createCustomer, ticketApi, type ApiCustomer } from '../../support/tickets'
import {
  adminLeftovers,
  adminPage,
  expectAdminIn,
  expectNoSidewaysScroll,
  lineCounts,
  openAdminIn,
} from '../../support/languages-admin'

const LOCALES = sampleLocales('de', 'ar', 'zh-cn')

/** Other teammates and customers the suite makes, named in lists. */
const MADE_NAMES = /(Teammate|Customer) [0-9a-z]{6,12}/

/** Labels that must not wrap past two lines (filter rows, menu items, tabs, headers). */
const LABELS =
  '[data-side-pane] button, [data-side-pane] a, [role="menuitem"], [role="menuitemcheckbox"], [role="tab"], th, [role="columnheader"]'

async function expectReads(
  page: Page,
  locale: string,
  allow: (string | RegExp)[],
  where: string,
  scope?: string
): Promise<void> {
  // Lists and counts fill in after the first paint.
  await page.waitForLoadState('networkidle')
  const found = await adminLeftovers(page, locale, { allow, scope })
  expect(found, `${locale} ${where}`).toEqual([])
  await expectNoSidewaysScroll(page)
  for (const { text, lines } of await lineCounts(page, LABELS)) {
    expect(lines, `${locale} ${where}: "${text}" wraps`).toBeLessThanOrEqual(2)
  }
}

/** A verified customer of this run's own, so the list and a profile have someone to show. */
async function seedCustomer(
  playwright: Parameters<typeof ticketApi>[0],
  baseURL: string | undefined,
  marker: string
): Promise<ApiCustomer> {
  const api = await ticketApi(playwright, baseURL)
  try {
    return await createCustomer(api, `people-lang-${marker}@example.com`)
  } finally {
    await api.dispose()
  }
}

test.describe('people and segments in the teammate language', () => {
  for (const locale of LOCALES) {
    test(
      `LANG-ADMIN-PEOPLE-1-${locale} the users list, its filters, sort and columns, and a profile with its menu read in ${locale}`,
      { tag: '@core' },
      async ({ browser, newTeammate, playwright, baseURL, marker }) => {
        test.setTimeout(120_000)
        const words = catalogue(locale)
        const customer = await seedCustomer(playwright, baseURL, marker)
        const workspace = await workspaceName()
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        const allow = [workspace, mate.name, mate.email, MADE_NAMES, customer.name, customer.email]
        try {
          await openAdminIn(page, '/admin/users', locale)
          await expectAdminIn(page, locale, true)
          await expect(
            page.getByPlaceholder(words['admin.people.list.search']).first()
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'users list')
          // Long column labels (German "Kommentare") stay inside their column.
          const spilled = await page
            .locator('[data-users-header] span')
            .evaluateAll((spans) =>
              spans
                .filter((span) => span.scrollWidth > span.clientWidth + 1)
                .map((span) => span.textContent)
            )
          expect(spilled, `${locale} column labels`).toEqual([])
          await snap(page, `people-${locale}-users`)

          // The Filter control's categories, then one of them.
          await page
            .getByRole('button', { name: words['admin.shell.filterAdd.filter'], exact: true })
            .first()
            .click()
          const verified = page.getByText(words['admin.people.filters.emailStatus'], {
            exact: true,
          })
          await expect(verified).toBeVisible({ timeout: 10_000 })
          await expectReads(page, locale, allow, 'filter menu')
          await snap(page, `people-${locale}-filter-menu`)
          await verified.click()
          await page.getByText(words['admin.people.filters.verifiedOnly'], { exact: true }).click()
          // The chip reads "Email: Verified" in the page language.
          await expect(
            page.getByText(words['admin.people.filters.chipEmail'], { exact: true }).first()
          ).toBeVisible({ timeout: 10_000 })
          await expectReads(page, locale, allow, 'filter chip')
          await snap(page, `people-${locale}-filter-chip`)

          // The Columns menu adds the Country column.
          await page
            .getByRole('button', { name: words['admin.people.list.columns'], exact: true })
            .click()
          await page
            .getByRole('menuitemcheckbox', { name: words['admin.people.list.country'] })
            .click()
          await page.keyboard.press('Escape')
          await expect(
            page.getByText(words['admin.people.list.country'], { exact: true }).first()
          ).toBeVisible()

          // A profile: facts, tabs and the rail cards.
          await page.goto(`/admin/users?selected=${customer.principalId}`)
          await expect(
            page.getByRole('button', { name: words['admin.people.detail.back'] })
          ).toBeVisible({ timeout: 20_000 })
          await expect(page.getByText(customer.name).first()).toBeVisible()
          await expect(
            page.getByText(words['admin.people.detail.attributes'], { exact: true })
          ).toBeVisible()
          await expectReads(page, locale, allow, 'profile')
          await snap(page, `people-${locale}-profile`)

          // Its overflow menu and the Block confirmation, closed without blocking.
          await page.getByRole('button', { name: words['admin.people.detail.moreActions'] }).click()
          await expect(
            page.getByRole('menuitem', { name: words['admin.people.detail.removeFromPortal'] })
          ).toBeVisible()
          await expectReads(page, locale, allow, 'profile menu')
          await snap(page, `people-${locale}-profile-menu`)
          await page.getByRole('menuitem', { name: words['admin.people.detail.block'] }).click()
          const confirm = page.getByRole('alertdialog').or(page.getByRole('dialog')).first()
          await expect(
            confirm.getByText(words['admin.people.blockPerson.description'])
          ).toBeVisible({ timeout: 10_000 })
          await expectReads(
            page,
            locale,
            allow,
            'block confirmation',
            '[role="alertdialog"], [role="dialog"]'
          )
          await snap(page, `people-${locale}-block-confirm`)
          await page.keyboard.press('Escape')
          await expect(confirm).toBeHidden()
        } finally {
          await context.close()
        }
      }
    )

    test(
      `LANG-ADMIN-PEOPLE-2-${locale} the segment form and its rules read in ${locale}; a segment is created and deleted`,
      { tag: '@core' },
      async ({ browser, newTeammate, marker }) => {
        test.setTimeout(90_000)
        const words = catalogue(locale)
        const workspace = await workspaceName()
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        const segment = `Segment ${marker}`
        const allow = [workspace, mate.name, mate.email, MADE_NAMES, /Segment \S+/]
        try {
          await openAdminIn(page, '/admin/users', locale)
          await page.getByRole('button', { name: words['admin.people.nav.newSegment'] }).click()
          const dialog = page.getByRole('dialog').first()
          await expect(
            dialog.getByText(words['admin.people.segmentForm.createTitle']).first()
          ).toBeVisible({ timeout: 10_000 })

          // The dynamic type shows the rule builder; a condition reads in the language.
          await dialog.getByText(words['admin.people.segmentForm.dynamic'], { exact: true }).click()
          await dialog
            .getByRole('button', { name: words['admin.people.segmentForm.addCondition'] })
            .click()
          await expect(
            dialog.getByText(words['admin.people.segmentForm.mustMatch'], { exact: true })
          ).toBeVisible()
          await expect(
            dialog.getByText(words['admin.people.segmentRules.field.name'], { exact: true }).first()
          ).toBeVisible()
          await expectReads(page, locale, allow, 'segment rules', '[role="dialog"]')
          await snap(page, `people-${locale}-segment-rules`)

          // A manual segment saves and shows in the list.
          await dialog.getByText(words['admin.people.segmentForm.manual'], { exact: true }).click()
          await dialog.locator('#seg-name').fill(segment)
          await dialog
            .getByRole('button', { name: words['admin.people.segmentForm.createTitle'] })
            .click()
          await expect(dialog).toBeHidden({ timeout: 15_000 })
          const row = page.locator('[data-side-pane]').getByText(segment, { exact: true })
          await expect(row).toBeVisible({ timeout: 15_000 })
          await expectReads(page, locale, allow, 'segment list')
          await snap(page, `people-${locale}-segment-list`)

          // Delete it through the row's hover action and the worded confirmation.
          await row.hover()
          await page
            .locator('[data-side-pane] .group', { hasText: segment })
            .getByTitle(words['admin.people.nav.delete'])
            .click()
          const confirm = page.getByRole('alertdialog').or(page.getByRole('dialog')).first()
          await expect(
            confirm.getByText(words['admin.people.container.deleteDescription'])
          ).toBeVisible({ timeout: 10_000 })
          await expectReads(
            page,
            locale,
            allow,
            'delete segment',
            '[role="alertdialog"], [role="dialog"]'
          )
          await confirm
            .getByRole('button', { name: words['admin.people.container.delete'], exact: true })
            .click()
          await expect(row).toBeHidden({ timeout: 15_000 })
        } finally {
          await context.close()
        }
      }
    )

    test(
      `LANG-ADMIN-PEOPLE-3-${locale} leads, companies, a new company and its profile read in ${locale}`,
      { tag: '@core' },
      async ({ browser, newTeammate, marker }) => {
        test.setTimeout(90_000)
        const words = catalogue(locale)
        const workspace = await workspaceName()
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        const company = `Company ${marker}`
        const allow = [workspace, mate.name, mate.email, MADE_NAMES, /Company \S+/]
        try {
          await openAdminIn(page, '/admin/users?lifecycle=leads', locale)
          await expect(
            page.getByPlaceholder(words['admin.people.list.search']).first()
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'leads')
          await snap(page, `people-${locale}-leads`)

          await openAdminIn(page, '/admin/users?lifecycle=companies', locale)
          await expect(
            page.getByPlaceholder(words['admin.people.companies.search']).first()
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'companies')
          await snap(page, `people-${locale}-companies`)

          await page
            .getByRole('button', { name: words['admin.people.companies.newCompany'] })
            .click()
          const dialog = page.getByRole('dialog').first()
          await expect(
            dialog.getByText(words['admin.people.companies.newCompany']).first()
          ).toBeVisible()
          await expectReads(page, locale, allow, 'new company', '[role="dialog"]')
          await snap(page, `people-${locale}-new-company`)
          await dialog.locator('#company-name').fill(company)
          await dialog.getByRole('button', { name: words['admin.people.companies.create'] }).click()

          // The new company's profile opens.
          await expect(
            page.getByRole('button', { name: words['admin.people.companyDetail.back'] })
          ).toBeVisible({ timeout: 20_000 })
          await expect(page.getByRole('heading', { name: company })).toBeVisible()
          await expect(
            page.getByText(words['admin.people.companyDetail.noMembers'], { exact: true })
          ).toBeVisible()
          await expectReads(page, locale, allow, 'company profile')
          await snap(page, `people-${locale}-company`)
        } finally {
          await context.close()
        }
      }
    )

    test(
      `LANG-ADMIN-PEOPLE-4-${locale} invitations and the invite form, with its address check, read in ${locale}`,
      { tag: '@core' },
      async ({ browser, newTeammate }) => {
        test.setTimeout(90_000)
        const words = catalogue(locale)
        const workspace = await workspaceName()
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        const allow = [workspace, mate.name, mate.email, MADE_NAMES]
        try {
          await openAdminIn(page, '/admin/users?invites=pending', locale)
          await expect(
            page.getByRole('tab', { name: words['admin.people.invitations.pending'] })
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'invitations')
          await snap(page, `people-${locale}-invitations`)

          await page.getByRole('button', { name: words['admin.people.invitations.invite'] }).click()
          const dialog = page.getByRole('dialog').first()
          await expect(dialog.getByText(words['admin.people.inviteDialog.title'])).toBeVisible()
          await expectReads(page, locale, allow, 'invite form', '[role="dialog"]')
          await snap(page, `people-${locale}-invite-form`)

          // The address check words its refusal in the page language.
          await dialog
            .getByRole('textbox', { name: words['admin.people.inviteDialog.emailsLabel'] })
            .fill('not-an-address')
          await dialog
            .getByRole('button', { name: words['admin.people.inviteDialog.send'] })
            .click()
          const alert = dialog.getByRole('alert')
          await expect(alert).toContainText('not-an-address')
          await expect(alert).not.toContainText('Invalid email')
          await expectReads(
            page,
            locale,
            [...allow, 'not-an-address'],
            'invite refusal',
            '[role="dialog"]'
          )
          await snap(page, `people-${locale}-invite-refusal`)
          await page.keyboard.press('Escape')
        } finally {
          await context.close()
        }
      }
    )
  }

  test(
    'LANG-ADMIN-PEOPLE-5 an English teammate sees people, segments and companies as before',
    { tag: '@core' },
    async ({ browser, newTeammate, playwright, baseURL, marker }) => {
      test.setTimeout(90_000)
      const customer = await seedCustomer(playwright, baseURL, marker)
      const { context, page } = await adminPage(browser, newTeammate, { chosen: 'en' })
      try {
        await openAdminIn(page, '/admin/users', 'en')
        await expectAdminIn(page, 'en', true)
        await expect(page.getByPlaceholder('Search users…').first()).toBeVisible({
          timeout: 20_000,
        })
        await expect(page.getByText('All users', { exact: true }).first()).toBeVisible()
        await expect(page.getByRole('button', { name: 'New segment' })).toBeVisible()

        await page.goto(`/admin/users?selected=${customer.principalId}`)
        await expect(page.getByRole('button', { name: 'Back to users' })).toBeVisible({
          timeout: 20_000,
        })
        await expect(page.getByText('Account created', { exact: true })).toBeVisible()

        await openAdminIn(page, '/admin/users?lifecycle=companies', 'en')
        await expect(page.getByPlaceholder('Search companies…').first()).toBeVisible({
          timeout: 20_000,
        })
        await expect(page.getByText('Export CSV', { exact: true })).toBeVisible()
      } finally {
        await context.close()
      }
    }
  )
})
