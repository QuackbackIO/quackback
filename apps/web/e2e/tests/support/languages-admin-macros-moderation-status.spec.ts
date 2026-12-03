/**
 * Settings > Macros, Moderation and Status in the teammate's language (areas
 * LANG-ADMIN-MACROS, LANG-ADMIN-MODERATION and LANG-ADMIN-STATUS-SETTINGS),
 * Languages plan phase 4, area A11, in German, Arabic (right to left) and
 * French: a macro refused without a body, made with a variable and an
 * action, listed and deleted; the moderation settings and the way to the
 * queue; the status page settings and the incident history confirmation.
 * Each view is checked for English, raw ids, unfilled placeholders, Latin
 * leftovers in Arabic, sideways scroll and labels past two lines, with the
 * teammate's lang and dir.
 *
 * Macro names and bodies, their {variables}, team, tag and attribute names
 * stay as written. The status page is a module, so its test turns it on in
 * the isolated job.
 *
 * Set E2E_GALLERY_DIR to save a screenshot of each page and dialog.
 */
import { test, expect } from '../../support/fixtures'
import { createIntl } from 'react-intl'
import { catalogue, htmlLang, snap } from '../../support/languages'
import { workspaceName } from '../../support/languages-people'
import { adminPage, openAdminIn } from '../../support/languages-admin'
import { MADE_NAMES, expectReads } from '../../support/languages-admin-workspace'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { isolatedSettingsBaseline, patchSettings } from '../../support/isolated-settings'
import { supportDb } from '../../support/db'
import { clickUntilVisible } from '../../support/tickets'

const LOCALES = ['de', 'ar', 'fr'] as const

/** Code and names kept as they are: macro variables, addresses, protocols. */
const KEPT = [
  /\{\w+\}/g,
  /\b(RSS|SLA)\b/g,
  /\b[A-Z][\w&.' -]{0,40} <[\w.+-]+@[\w-]+(?:\.[\w-]+)+>/g,
  /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g,
  /\b[\w-]+(\.[\w-]+)+\b/g,
  // main's status badge hint names a README and its ?uptime=30d option as typed.
  /\bREADME\b|\?uptime=30d/g,
]

/** Names the workspace and the other tests wrote that these pages list. */
async function writtenTexts(): Promise<string[]> {
  const rows = await supportDb()<{ text: string | null }[]>`
    SELECT name AS text FROM macros
    UNION ALL SELECT body FROM macros
    UNION ALL SELECT name FROM segments`
  return [...new Set(rows.map((row) => row.text ?? '').filter((text) => text.trim()))]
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

test.describe('Settings > Macros in the teammate language', () => {
  for (const locale of LOCALES) {
    test(
      `LANG-ADMIN-MACROS-1-${locale} a macro refused, made with a variable and an action, and deleted in ${locale}`,
      { tag: '@core' },
      async ({ browser, newTeammate }) => {
        test.setTimeout(150_000)
        const w = wordsFor(locale)
        const name = `Lang macro ${locale} ${Date.now().toString(36)}.`
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        const allow = [
          // The body's hint shows a variable as the composer writes it; whole,
          // before the variable pattern below cuts it out of the hint.
          w('admin.settings.macros.editor.bodyPlaceholder', { variable: '{firstName}' }),
          await workspaceName(),
          mate.name,
          mate.email,
          MADE_NAMES,
          ...KEPT,
          name,
          ...(await writtenTexts()),
        ]
        try {
          await openAdminIn(page, '/admin/settings/macros', locale)
          const create = page.getByRole('button', {
            name: w('admin.settings.macros.page.newMacro'),
          })
          await expect(create).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'macros page')
          await snap(page, `macros-${locale}`)

          const dialog = page.getByRole('dialog')
          await clickUntilVisible(create, dialog)
          await expect(dialog.getByText(w('admin.settings.macros.editor.newTitle'))).toBeVisible()
          await dialog
            .getByLabel(w('admin.settings.macros.editor.name'), { exact: true })
            .fill(name)

          // No body: refused in the language.
          await dialog
            .getByRole('button', { name: w('admin.settings.macros.editor.create') })
            .click()
          await expect(page.getByText(w('admin.settings.macros.editor.required'))).toBeVisible()

          // A body with a variable, which reads left to right as code.
          const variable = dialog.getByRole('button', { name: '{firstName}', exact: true })
          await expect(variable).toHaveAttribute('dir', 'ltr')
          await dialog
            .getByLabel(w('admin.settings.macros.editor.body'), { exact: true })
            .fill('Hello ')
          await variable.click()
          // An action, its kinds and choices in the language.
          await dialog
            .getByRole('button', { name: w('admin.settings.macros.editor.addAction') })
            .click()
          await dialog.getByRole('combobox').nth(1).click()
          await page
            .getByRole('option', { name: w('admin.settings.macros.action.setPriority') })
            .click()
          await expect(dialog.getByText(w('admin.settings.macros.priority.medium'))).toBeVisible()
          await expectReads(page, locale, allow, 'new macro dialog')
          await snap(page, `macros-${locale}-new`)
          await dialog
            .getByRole('button', { name: w('admin.settings.macros.editor.create') })
            .click()
          await expect(dialog).toBeHidden({ timeout: 20_000 })

          const row = page.locator('[data-slot="settings-list-row"]').filter({ hasText: name })
          await expect(row).toBeVisible()
          await expect(row).toContainText(
            createIntl({ locale, messages: catalogue(locale) }).formatMessage(
              { id: 'admin.settings.macros.list.actionCount' },
              { count: 1 }
            )
          )
          await expectReads(page, locale, allow, 'macro list')

          // Deleted through a confirmation in the language.
          await row.getByRole('button').last().click()
          await page.getByRole('menuitem', { name: w('admin.settings.macros.list.delete') }).click()
          const confirm = page.getByRole('alertdialog').or(page.getByRole('dialog'))
          await expect(confirm.getByText(w('admin.settings.macros.list.deleteTitle'))).toBeVisible()
          await expectReads(page, locale, allow, 'delete macro confirmation')
          await snap(page, `macros-${locale}-delete`)
          await confirm
            .getByRole('button', { name: w('admin.settings.macros.list.deleteConfirm') })
            .click()
          await expect(row).toBeHidden({ timeout: 20_000 })
        } finally {
          await supportDb()`DELETE FROM macros WHERE name = ${name}`.catch(() => undefined)
          await context.close()
        }
      }
    )
  }
})

test.describe('Settings > Moderation in the teammate language', () => {
  for (const locale of LOCALES) {
    test(
      `LANG-ADMIN-MODERATION-1-${locale} the moderation settings and the way to the queue read in ${locale}`,
      { tag: '@core' },
      async ({ browser, newTeammate }) => {
        test.setTimeout(90_000)
        const w = wordsFor(locale)
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        const allow = [await workspaceName(), mate.name, mate.email, MADE_NAMES, ...KEPT]
        try {
          await openAdminIn(page, '/admin/settings/moderation', locale)
          await expect(
            page.getByText(w('admin.settings.moderation.page.contentDescription'))
          ).toBeVisible({ timeout: 20_000 })
          await expect(
            page.getByRole('switch', { name: w('admin.settings.moderation.page.anonymous') })
          ).toBeVisible()
          await expectReads(page, locale, allow, 'moderation settings')
          await snap(page, `moderation-${locale}`)

          // The queue opens, still in the language.
          await page
            .getByRole('link', { name: w('admin.settings.moderation.page.openQueue') })
            .click()
          await expect(page).toHaveURL(/\/admin\/feedback\/moderation/)
          await expect(page.locator('html')).toHaveAttribute('lang', htmlLang(locale))
        } finally {
          await context.close()
        }
      }
    )
  }
})

test.describe('Settings > Status in the teammate language', { tag: '@isolated' }, () => {
  const baseline = isolatedSettingsBaseline()
  test.beforeEach(async () => {
    test.skip(!ISOLATED, ISOLATED_SKIP)
    await baseline.apply()
    await patchSettings({ feature_flags: { statusPage: true } })
  })
  test.afterEach(() => baseline.restore())

  for (const locale of LOCALES) {
    test(
      `LANG-ADMIN-STATUS-SETTINGS-1-${locale} the status page settings and the history confirmation read in ${locale}`,
      { tag: '@core' },
      async ({ browser, newTeammate }) => {
        test.setTimeout(90_000)
        const w = wordsFor(locale)
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        const allow = [
          await workspaceName(),
          mate.name,
          mate.email,
          MADE_NAMES,
          ...KEPT,
          ...(await writtenTexts()),
        ]
        try {
          await openAdminIn(page, '/admin/settings/status', locale)
          await expect(
            page.getByText(w('admin.settings.statusPage.visibility.description'))
          ).toBeVisible({ timeout: 20_000 })
          // The description field reads what the workspace types in its own direction.
          await expect(
            page.getByLabel(w('admin.settings.statusPage.general.description'), { exact: true })
          ).toHaveAttribute('dir', 'auto')
          await expectReads(page, locale, allow, 'status settings')
          await snap(page, `status-settings-${locale}`)

          // The incident history confirmation, cancelled.
          const confirm = page.getByRole('alertdialog').or(page.getByRole('dialog'))
          await clickUntilVisible(
            page.getByRole('button', { name: w('admin.settings.statusPage.danger.clearButton') }),
            confirm
          )
          await expect(
            confirm.getByText(w('admin.settings.statusPage.danger.confirmTitle'))
          ).toBeVisible()
          await expectReads(page, locale, allow, 'clear history confirmation')
          await snap(page, `status-settings-${locale}-clear`)
          await page.keyboard.press('Escape')
          await expect(confirm).toBeHidden()
        } finally {
          await context.close()
        }
      }
    )
  }
})
