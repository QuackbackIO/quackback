/**
 * Settings > Email, Office hours and SLA in the teammate's language (areas
 * LANG-ADMIN-EMAIL, LANG-ADMIN-OFFICE-HOURS and LANG-ADMIN-SLA), Languages
 * plan phase 4, area A11, in German and Arabic (right to left): the
 * Email page's two tabs; the office hours with a week and a holiday (the
 * week's day names from the browser's calendar data), a holiday added and
 * removed; the SLA page with its rules, a policy refused for no target,
 * created, summarised, archived and restored. Each view is checked for
 * English, raw ids, unfilled placeholders, Latin leftovers in Arabic,
 * sideways scroll and labels past two lines, with the teammate's lang and dir.
 *
 * Addresses, domains, timezone ids, policy, holiday and workflow names stay
 * as written. Office hours are a workspace setting, so their test runs in
 * the isolated job and puts the setting back.
 *
 * Set E2E_GALLERY_DIR to save a screenshot of each page and dialog.
 */
import { test, expect } from '../../support/fixtures'
import { catalogue, snap, sampleLocales } from '../../support/languages'
import { workspaceName } from '../../support/languages-people'
import { adminPage, openAdminIn } from '../../support/languages-admin'
import { MADE_NAMES, expectReads } from '../../support/languages-admin-workspace'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { isolatedSettingsBaseline, withSettings } from '../../support/isolated-settings'
import { supportDb } from '../../support/db'
import { clickUntilVisible } from '../../support/tickets'

const LOCALES = sampleLocales('de', 'ar')

/** Code and names kept as they are: timezone ids, addresses, hosts, protocols. */
const KEPT = [
  // A sender as a mail program writes it ("Acme Support <support@acme.test>"),
  // whole, before the address pattern cuts it up.
  /\b[A-Z][\w&.' -]{0,40} <[\w.+-]+@[\w-]+(?:\.[\w-]+)+>/g,
  /\b(UTC|SLA|DNS|SMTP|SES|DKIM|SPF|DMARC|MX|SSL|TLS|HTML)\b/g,
  /\b[A-Z][A-Za-z_]+\/[A-Za-z_ /-]+\b/g,
  /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g,
  /\b[\w-]+(\.[\w-]+)+\b/g,
]

/** Names the workspace and the other tests wrote that these pages list. */
async function writtenTexts(): Promise<string[]> {
  const rows = await supportDb()<{ text: string | null }[]>`
    SELECT name AS text FROM sla_policies
    UNION ALL SELECT name FROM workflows`
  return [...new Set(rows.map((row) => row.text ?? '').filter((text) => text.trim()))]
}

async function policyArchived(name: string): Promise<boolean | undefined> {
  const [row] = await supportDb()<{ archived: boolean }[]>`
    SELECT deleted_at IS NOT NULL AS archived FROM sla_policies WHERE name = ${name}`
  return row?.archived
}

function wordsFor(locale: string) {
  const words = catalogue(locale)
  return (key: string, values: Record<string, string | number> = {}) => {
    const value = words[key]
    if (!value) throw new Error(`no ${locale} message ${key}`)
    return Object.entries(values).reduce(
      (text, [name, v]) => text.replaceAll(`{${name}}`, String(v)),
      value
    )
  }
}

/** A plural message's branch for `count` in `locale`, its # filled. */
function plural(locale: string, message: string, count: number): string {
  const category = new Intl.PluralRules(locale).select(count)
  const exact = new RegExp(`=${count}\\s*\\{([^{}]*)\\}`).exec(message)
  const branch =
    exact?.[1] ??
    new RegExp(`\\b${category}\\s*\\{([^{}]*)\\}`).exec(message)?.[1] ??
    /other\s*\{([^{}]*)\}/.exec(message)![1]!
  return branch.replace('#', new Intl.NumberFormat(locale).format(count))
}

test.describe('Settings > Email in the teammate language', () => {
  for (const locale of LOCALES) {
    test(
      `LANG-ADMIN-EMAIL-1-${locale} the Emails and Sender tabs read in ${locale}`,
      { tag: '@core' },
      async ({ browser, newTeammate }) => {
        test.setTimeout(120_000)
        const w = wordsFor(locale)
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        const allow = [await workspaceName(), mate.name, mate.email, MADE_NAMES, ...KEPT]
        try {
          await openAdminIn(page, '/admin/settings/email', locale)
          const sender = page.getByRole('tab', {
            name: w('admin.settings.workspace.emailPage.senderTab'),
          })
          await expect(sender).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'email: emails tab')
          await snap(page, `email-${locale}-emails`)

          await clickUntilVisible(
            sender,
            page.getByText(w('admin.settings.workspace.emailPage.senderDescription'))
          )
          await expectReads(page, locale, allow, 'email: sender tab')
          await snap(page, `email-${locale}-sender`)
        } finally {
          await context.close()
        }
      }
    )
  }
})

test.describe('Settings > SLA in the teammate language', () => {
  for (const locale of LOCALES) {
    test(
      `LANG-ADMIN-SLA-1-${locale} the SLA page, its rules and a policy refused, made, archived and restored in ${locale}`,
      { tag: '@core' },
      async ({ browser, newTeammate }) => {
        test.setTimeout(150_000)
        const w = wordsFor(locale)
        const words = catalogue(locale)
        const name = `Lang policy ${locale} ${Date.now().toString(36)}.`
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        const allow = [
          await workspaceName(),
          mate.name,
          mate.email,
          MADE_NAMES,
          ...KEPT,
          name,
          ...(await writtenTexts()),
        ]
        try {
          await openAdminIn(page, '/admin/settings/sla', locale)
          await expect(
            page.getByText(w('admin.settings.sla.page.policies'), { exact: true }).first()
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'sla page')
          await snap(page, `sla-${locale}`)

          // The rules popover.
          const rules = page.getByText(w('admin.settings.sla.rules.oneActive'))
          await clickUntilVisible(
            page.getByRole('button', { name: w('admin.settings.sla.rules.trigger') }),
            rules
          )
          await expectReads(page, locale, allow, 'sla rules')
          await snap(page, `sla-${locale}-rules`)
          await page.keyboard.press('Escape')
          await expect(rules).toBeHidden()

          // A policy with no target is refused in the language; one with a target is made.
          const dialog = page.getByRole('dialog', { name: w('admin.settings.sla.editor.newTitle') })
          await clickUntilVisible(
            page.getByRole('button', { name: w('admin.settings.sla.page.newPolicy') }),
            dialog
          )
          await dialog.getByLabel(w('admin.settings.sla.editor.name'), { exact: true }).fill(name)
          await expectReads(page, locale, allow, 'new policy dialog')
          await snap(page, `sla-${locale}-new-policy`)
          const create = dialog.getByRole('button', { name: w('admin.settings.sla.editor.create') })
          await create.click()
          await expect(dialog.getByText(w('admin.settings.sla.editor.oneTarget'))).toBeVisible()
          await dialog
            .getByLabel(w('admin.settings.sla.target.firstResponse'), { exact: true })
            .fill('4')
          await create.click()
          await expect(dialog).toBeHidden({ timeout: 20_000 })
          const policies = page.locator('[data-slot="settings-list-row"]')
          const row = policies.filter({ hasText: name })
          await expect(row).toBeVisible()
          // The policy's targets in the language: "Erste Antwort 4 Std."
          // Formatted by the browser, whose unit data the page uses.
          const hours = await page.evaluate(
            (tag) =>
              new Intl.NumberFormat(tag, {
                style: 'unit',
                unit: 'hour',
                unitDisplay: 'narrow',
              }).format(4),
            locale
          )
          await expect(row).toContainText(
            w('admin.settings.sla.summary.firstResponse', { duration: hours })
          )
          await expectReads(page, locale, allow, 'policy list')

          // Archived from its row menu, then restored from the Archived tab.
          await row.getByRole('button').last().click()
          await page.getByRole('menuitem', { name: w('admin.settings.sla.row.archive') }).click()
          await expect(page.getByText(w('admin.settings.sla.page.archived'))).toBeVisible()
          await expect(row).toBeHidden()
          expect(await policyArchived(name)).toBe(true)
          const archivedTab = page.getByRole('tab').nth(1)
          await archivedTab.click()
          await expect(row).toBeVisible()
          // Other workers can archive more policies after this page fetched its list.
          // Check the localized count against the rows from the same response.
          await expect(archivedTab).toHaveText(
            plural(locale, words['admin.settings.sla.page.archivedTab']!, await policies.count())
          )
          await expectReads(page, locale, allow, 'archived policies')
          await snap(page, `sla-${locale}-archived`)
          await row.getByRole('button').last().click()
          await page.getByRole('menuitem', { name: w('admin.settings.sla.row.restore') }).click()
          await expect(page.getByText(w('admin.settings.sla.page.restored'))).toBeVisible()
          await expect(row).toBeHidden()
          expect(await policyArchived(name)).toBe(false)
        } finally {
          await supportDb()`UPDATE sla_policies SET deleted_at = now() WHERE name = ${name}`.catch(
            () => undefined
          )
          await context.close()
        }
      }
    )
  }
})

test.describe('Settings > Office hours in the teammate language', { tag: '@isolated' }, () => {
  const baseline = isolatedSettingsBaseline()
  test.beforeEach(async () => {
    test.skip(!ISOLATED, ISOLATED_SKIP)
    await baseline.apply()
  })
  test.afterEach(() => baseline.restore())

  for (const locale of LOCALES) {
    test(
      `LANG-ADMIN-OFFICE-HOURS-1-${locale} the week, a holiday added and removed, read in ${locale}`,
      { tag: '@core' },
      async ({ browser, newTeammate }) => {
        test.setTimeout(150_000)
        const w = wordsFor(locale)
        const schedule = {
          enabled: true,
          timezone: 'Europe/Berlin',
          intervals: [1, 2, 3, 4, 5].map((day) => ({ day, start: '09:00', end: '17:00' })),
          holidays: [{ date: '2026-12-25', name: 'Winter break.', recurringAnnual: true }],
        }
        await withSettings({ metadata: { officeHours: schedule } }, async () => {
          const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
          const allow = [await workspaceName(), mate.name, mate.email, MADE_NAMES, ...KEPT]
          try {
            await openAdminIn(page, '/admin/settings/office-hours', locale)
            await expect(
              page.getByText(w('admin.settings.officeHours.holidays.title'))
            ).toBeVisible({
              timeout: 20_000,
            })
            // Day names come from the browser's calendar data in the language.
            const monday = new Intl.DateTimeFormat(locale, {
              weekday: 'long',
              timeZone: 'UTC',
            }).format(new Date(Date.UTC(2023, 0, 2)))
            await expect(page.getByText(monday, { exact: true })).toBeVisible()
            await expect(
              page.getByText(w('admin.settings.officeHours.week.closed')).first()
            ).toBeVisible()
            // The holiday's name, as written, reads in its own direction.
            await expect(
              page.getByLabel(w('admin.settings.officeHours.holidays.name', { number: 1 }))
            ).toHaveAttribute('dir', 'auto')
            await expectReads(page, locale, allow, 'office hours')
            await snap(page, `office-hours-${locale}`)

            // A holiday added, then removed through a confirmation in the language.
            await page
              .getByRole('button', { name: w('admin.settings.officeHours.holidays.add') })
              .click()
            const second = page.getByLabel(
              w('admin.settings.officeHours.holidays.date', { number: 2 })
            )
            await expect(second).toBeVisible()
            await page
              .getByRole('button', {
                name: w('admin.settings.officeHours.holidays.remove', { number: 2 }),
              })
              .click()
            const confirm = page.getByRole('alertdialog').or(page.getByRole('dialog'))
            await expect(
              confirm.getByText(w('admin.settings.officeHours.remove.holidayTitle'))
            ).toBeVisible()
            await expectReads(page, locale, allow, 'remove holiday')
            await snap(page, `office-hours-${locale}-remove`)
            await confirm
              .getByRole('button', { name: w('admin.settings.officeHours.remove.holidayConfirm') })
              .click()
            await expect(second).toBeHidden()
          } finally {
            await context.close()
          }
        })
      }
    )
  }
})
