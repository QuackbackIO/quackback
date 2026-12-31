/**
 * Home and Settings > Changelog in the teammate's language (areas
 * LANG-ADMIN-HOME and LANG-ADMIN-CHANGELOG-SETTINGS), Languages plan phase 4,
 * area A11: Home with its counts, the rows that need attention and the
 * Actions menu (and the New post dialog it opens), and the changelog settings
 * with a label made, refused for a name in use and deleted, and a subscriber
 * CSV read, in German and Arabic (right to left). Each view is checked
 * for English, raw ids, unfilled placeholders, Latin leftovers in Arabic,
 * sideways scroll and labels past two lines, with the teammate's lang and dir
 * on the page.
 *
 * What people wrote stays as written: post, conversation and changelog
 * titles, visitor, board, status, label and segment names. The page marks it
 * dir="auto", which the scan reads as data.
 *
 * Set E2E_GALLERY_DIR to save a screenshot of each page and dialog.
 */
import { test, expect } from '../../support/fixtures'
import { catalogue, snap, sampleLocales } from '../../support/languages'
import { workspaceName } from '../../support/languages-people'
import { adminPage, openAdminIn } from '../../support/languages-admin'
import { MADE_NAMES, expectReads } from '../../support/languages-admin-workspace'
import { supportDb } from '../../support/db'
import { clickUntilVisible } from '../../support/tickets'

const LOCALES = sampleLocales('de', 'ar')

/** Words the pages keep as they are: the CSV column the import reads, file names. */
const KEPT = [/\b(CSV|Email)\b/g, /[\w.-]+\.csv\b/g]

/** What the workspace and the other tests wrote that these pages show. */
async function writtenTexts(): Promise<string[]> {
  const sql = supportDb()
  const rows = await sql<{ text: string | null }[]>`
    SELECT name AS text FROM boards WHERE deleted_at IS NULL
    UNION ALL SELECT name FROM post_statuses
    UNION ALL SELECT name FROM changelog_categories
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

test.describe('Home in the teammate language', () => {
  for (const locale of LOCALES) {
    test(
      `LANG-ADMIN-HOME-1-${locale} Home, its rows and its Actions menu read in ${locale}`,
      { tag: '@core' },
      async ({ browser, newTeammate }) => {
        test.setTimeout(120_000)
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
          await openAdminIn(page, '/admin', locale)
          const actions = page.getByRole('button', { name: w('admin.shell.homeActions.actions') })
          await expect(actions).toBeVisible({ timeout: 20_000 })
          // The waiting conversations the support suites leave are the first rows.
          await expect(page.getByText(w('admin.overview.metric.waiting'))).toBeVisible()
          await expectReads(page, locale, allow, 'home')
          await snap(page, `home-${locale}`)

          // The Actions menu names each module and action in the language.
          const menu = page.getByRole('menu')
          await clickUntilVisible(actions, menu)
          await expect(
            menu.getByRole('menuitem', { name: w('admin.overview.actions.newPost') })
          ).toBeVisible()
          await expect(
            menu.getByRole('menuitem', { name: w('admin.overview.actions.newConversation') })
          ).toBeVisible()
          await expect(menu.getByText(w('admin.overview.actions.groupSupport'))).toBeVisible()
          await expectReads(page, locale, allow, 'home actions menu')
          await snap(page, `home-${locale}-actions`)

          // An action still opens its dialog, in the language.
          await menu.getByRole('menuitem', { name: w('admin.overview.actions.newPost') }).click()
          const dialog = page.getByRole('dialog')
          await expect(dialog).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'home new post dialog')
          await snap(page, `home-${locale}-new-post`)
          await page.keyboard.press('Escape')
          await expect(dialog).toBeHidden()
        } finally {
          await context.close()
        }
      }
    )
  }
})

test.describe('Settings > Changelog in the teammate language', () => {
  for (const locale of LOCALES) {
    test(
      `LANG-ADMIN-CHANGELOG-SETTINGS-1-${locale} the changelog settings, a label made, refused and deleted, and a subscriber CSV read in ${locale}`,
      { tag: '@core' },
      async ({ browser, newTeammate }) => {
        test.setTimeout(150_000)
        const w = wordsFor(locale)
        const name = `Lang label ${locale} ${Date.now().toString(36)}.`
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
          await openAdminIn(page, '/admin/settings/changelog', locale)
          await expect(
            page.getByText(w('admin.settings.changelogSettings.labels.description'))
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'changelog settings')
          await snap(page, `changelog-settings-${locale}`)

          // A new label, in the language's dialog.
          const dialog = page.getByRole('dialog')
          await clickUntilVisible(
            page.getByRole('button', {
              name: w('admin.settings.changelogSettings.labels.newLabel'),
            }),
            dialog
          )
          await expect(
            dialog.getByText(w('admin.settings.changelogSettings.labels.createTitle')).first()
          ).toBeVisible()
          await expectReads(page, locale, allow, 'new label dialog')
          await snap(page, `changelog-settings-${locale}-new-label`)
          const field = dialog.getByLabel(w('admin.settings.changelogSettings.labels.name'))
          await field.fill(name)
          await dialog
            .getByRole('button', { name: w('admin.settings.changelogSettings.labels.createTitle') })
            .click()
          await expect(dialog).toBeHidden({ timeout: 20_000 })
          const row = page.locator('[data-slot="settings-list-row"]').filter({ hasText: name })
          await expect(row).toBeVisible()
          // The name keeps its own direction, its full stop at its end in Arabic.
          await expect(row.getByText(name, { exact: true })).toHaveAttribute('dir', 'auto')

          // The same name again is refused, in the language.
          await clickUntilVisible(
            page.getByRole('button', {
              name: w('admin.settings.changelogSettings.labels.newLabel'),
            }),
            dialog
          )
          await field.fill(name)
          await dialog
            .getByRole('button', { name: w('admin.settings.changelogSettings.labels.createTitle') })
            .click()
          await expect(
            dialog.getByText(w('admin.shell.errorNotice.code.duplicateName'))
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'duplicate label refusal')
          await snap(page, `changelog-settings-${locale}-duplicate`)
          await page.keyboard.press('Escape')
          await expect(dialog).toBeHidden()

          // Deleted from its row menu, through a confirmation in the language.
          await row.getByRole('button').last().click()
          await page
            .getByRole('menuitem', { name: w('admin.settings.changelogSettings.labels.delete') })
            .click()
          const confirm = page.getByRole('alertdialog').or(page.getByRole('dialog'))
          await expect(
            confirm.getByText(w('admin.settings.changelogSettings.labels.deleteTitle'))
          ).toBeVisible()
          await expectReads(page, locale, allow, 'delete label confirmation')
          await snap(page, `changelog-settings-${locale}-delete`)
          await confirm
            .getByRole('button', {
              name: w('admin.settings.changelogSettings.labels.deleteConfirm'),
            })
            .click()
          await expect(row).toBeHidden({ timeout: 20_000 })

          // A CSV with no addresses is refused; one with addresses is counted.
          const input = page.locator('input[type="file"][accept*="csv"]')
          await input.setInputFiles({
            name: 'empty.csv',
            mimeType: 'text/csv',
            buffer: Buffer.from('Email\n'),
          })
          await expect(
            page.getByText(w('admin.settings.changelogSettings.import.noEmails'))
          ).toBeVisible()
          await input.setInputFiles({
            name: 'subscribers.csv',
            mimeType: 'text/csv',
            buffer: Buffer.from('Email\nlang-a@example.com\nlang-b@example.com\n'),
          })
          await expect(
            page.getByText(w('admin.settings.changelogSettings.import.consent'))
          ).toBeVisible()
          await expectReads(page, locale, allow, 'subscriber import')
          await snap(page, `changelog-settings-${locale}-import`)
        } finally {
          await context.close()
        }
      }
    )
  }
})
