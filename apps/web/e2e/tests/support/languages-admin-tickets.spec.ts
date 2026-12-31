/**
 * Settings > Ticket statuses and Ticket types in the teammate's language
 * (areas LANG-ADMIN-TICKET-STATUSES and LANG-ADMIN-TICKET-TYPES), Languages
 * plan phase 4, area A11, in German and Arabic (right to left): the
 * status list by category with the customer stage labels, a status made and
 * deleted; the type list, a type made with a field (a select field refused
 * without options), archived and restored. Each view is checked for English,
 * raw ids, unfilled placeholders, Latin leftovers in Arabic, sideways scroll
 * and labels past two lines, with the teammate's lang and dir.
 *
 * Status, stage, type and field names are what the workspace wrote and stay
 * as written; the page marks them dir="auto". A type's key reads left to right.
 *
 * Set E2E_GALLERY_DIR to save a screenshot of each page and dialog.
 */
import type { Locator } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { catalogue, snap, sampleLocales } from '../../support/languages'
import { workspaceName } from '../../support/languages-people'
import { adminPage, openAdminIn } from '../../support/languages-admin'
import { MADE_NAMES, expectReads } from '../../support/languages-admin-workspace'
import { supportDb } from '../../support/db'
import { clickUntilVisible } from '../../support/tickets'
import { escapeRegExp } from '../../support/widget-portal'

const LOCALES = sampleLocales('de', 'ar')

/** The field's computed direction, which decides the side its text starts on. */
function direction(field: Locator): Promise<string> {
  return field.evaluate((node) => getComputedStyle(node).direction)
}

/** Product and code names kept as they are. */
const KEPT = [/\b(SLA|API|Messenger)\b/g]

/** Names the workspace and the other tests wrote that these pages list. */
async function writtenTexts(): Promise<string[]> {
  const rows = await supportDb()<{ text: string | null }[]>`
    SELECT name AS text FROM ticket_statuses WHERE deleted_at IS NULL
    UNION ALL SELECT name FROM ticket_types WHERE deleted_at IS NULL`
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

test.describe('Settings > Ticket statuses in the teammate language', () => {
  for (const locale of LOCALES) {
    test(
      `LANG-ADMIN-TICKET-STATUSES-1-${locale} the statuses by category, a status made and deleted, in ${locale}`,
      { tag: '@core' },
      async ({ browser, newTeammate }) => {
        test.setTimeout(150_000)
        const w = wordsFor(locale)
        const name = `Lang status ${locale} ${Date.now().toString(36)}.`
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
          await openAdminIn(page, '/admin/settings/ticket-statuses', locale)
          // A card per category, headed by its name and its SLA behaviour.
          await expect(
            page.getByText(
              `${w('admin.settings.tickets.category.pending')} · ${w('admin.settings.tickets.category.slaPauses')}`
            )
          ).toBeVisible({ timeout: 20_000 })
          await expect(page.getByText(w('admin.settings.tickets.stageLabels.title'))).toBeVisible()
          // The stage labels are the workspace's own words, typed in their own direction.
          await expect(page.locator('#stage-label-received')).toHaveAttribute('dir', 'auto')
          await expectReads(page, locale, allow, 'ticket statuses')
          await snap(page, `ticket-statuses-${locale}`)

          // A new status in a category, in the language's dialog.
          const dialog = page.getByRole('dialog')
          await clickUntilVisible(
            page.getByRole('button', { name: w('admin.settings.tickets.statuses.newStatus') }),
            dialog
          )
          await dialog
            .getByLabel(w('admin.settings.tickets.statusDialog.name'), { exact: true })
            .fill(name)
          await dialog.getByRole('combobox').first().click()
          await page
            .getByRole('option', {
              name: `${w('admin.settings.tickets.category.pending')} · ${w('admin.settings.tickets.category.slaPauses')}`,
            })
            .click()
          await expectReads(page, locale, allow, 'new status dialog')
          await snap(page, `ticket-statuses-${locale}-new`)
          await dialog
            .getByRole('button', { name: w('admin.settings.tickets.statusDialog.create') })
            .click()
          await expect(dialog).toBeHidden({ timeout: 20_000 })
          const row = page.locator('[data-slot="settings-list-row"]').filter({ hasText: name })
          await expect(row).toBeVisible()

          // Deleted through a confirmation in the language.
          await row.getByRole('button').last().click()
          await page
            .getByRole('menuitem', { name: w('admin.settings.tickets.statuses.delete') })
            .click()
          const confirm = page.getByRole('alertdialog').or(page.getByRole('dialog'))
          await expect(
            confirm.getByText(w('admin.settings.tickets.statuses.deleteTitle'))
          ).toBeVisible()
          await expectReads(page, locale, allow, 'delete status confirmation')
          await snap(page, `ticket-statuses-${locale}-delete`)
          await confirm
            .getByRole('button', { name: w('admin.settings.tickets.statuses.deleteConfirm') })
            .click()
          await expect(row).toBeHidden({ timeout: 20_000 })
        } finally {
          await supportDb()`UPDATE ticket_statuses SET deleted_at = now() WHERE name = ${name}`.catch(
            () => undefined
          )
          await context.close()
        }
      }
    )
  }
})

test.describe('Settings > Ticket types in the teammate language', () => {
  for (const locale of LOCALES) {
    test(
      `LANG-ADMIN-TICKET-TYPES-1-${locale} a type made with a field, a select field refused, archived and restored, in ${locale}`,
      { tag: '@core' },
      async ({ browser, newTeammate }) => {
        test.setTimeout(150_000)
        const w = wordsFor(locale)
        const stamp = Date.now().toString(36)
        const name = `Lang type ${locale} ${stamp}.`
        const field = `Order ${stamp}`
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        const allow = [
          await workspaceName(),
          mate.name,
          mate.email,
          MADE_NAMES,
          ...KEPT,
          name,
          field,
          ...(await writtenTexts()),
        ]
        try {
          await openAdminIn(page, '/admin/settings/ticket-types', locale)
          await expect(
            page.getByText(
              new RegExp(escapeRegExp(w('admin.settings.tickets.typeCategory.customer')))
            )
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'ticket types')
          await snap(page, `ticket-types-${locale}`)

          const dialog = page.getByRole('dialog', {
            name: w('admin.settings.tickets.typeDialog.newTitle'),
          })
          await clickUntilVisible(
            page.getByRole('button', { name: w('admin.settings.tickets.types.newType') }),
            dialog
          )
          const typeName = dialog.getByLabel(w('admin.settings.tickets.typeDialog.name'), {
            exact: true,
          })
          const slug = dialog.getByLabel(w('admin.settings.tickets.typeDialog.slug'), {
            exact: true,
          })
          // An empty field keeps the page's direction for its placeholder.
          const pageDirection = locale === 'ar' ? 'rtl' : 'ltr'
          expect(await direction(typeName)).toBe(pageDirection)
          expect(await direction(slug)).toBe(pageDirection)
          await typeName.fill(name)
          // A typed key reads left to right as code; left empty, it is made from the name.
          await expect(slug).toHaveAttribute('dir', 'ltr')
          await slug.fill('key_1')
          expect(await direction(slug)).toBe('ltr')
          await slug.fill('')
          await expectReads(page, locale, allow, 'new type dialog')
          await snap(page, `ticket-types-${locale}-new`)

          // A select field with no options is refused in the language.
          await dialog.getByRole('button', { name: w('admin.settings.tickets.fields.add') }).click()
          const fieldDialog = page.getByRole('dialog', {
            name: w('admin.settings.tickets.fields.add'),
          })
          await expect(
            fieldDialog.getByText(w('admin.settings.tickets.fields.dialogDescription'))
          ).toBeVisible()
          await fieldDialog
            .getByLabel(w('admin.settings.tickets.fields.name'), { exact: true })
            .fill(field)
          await fieldDialog.getByRole('combobox').click()
          await page
            .getByRole('option', {
              name: w('admin.settings.tickets.fieldType.select'),
              exact: true,
            })
            .click()
          await fieldDialog
            .getByRole('button', { name: w('admin.settings.tickets.fields.add') })
            .click()
          await expect(
            fieldDialog.getByText(w('admin.settings.tickets.fields.needsOption'))
          ).toBeVisible()
          await expectReads(page, locale, allow, 'field refused')
          await snap(page, `ticket-types-${locale}-field-refused`)
          // As a text field it is added.
          await fieldDialog.getByRole('combobox').click()
          await page
            .getByRole('option', { name: w('admin.settings.tickets.fieldType.text'), exact: true })
            .click()
          await fieldDialog
            .getByRole('button', { name: w('admin.settings.tickets.fields.add') })
            .click()
          await expect(fieldDialog).toBeHidden()
          await expect(dialog.getByText(field, { exact: true })).toBeVisible()

          await dialog
            .getByRole('button', { name: w('admin.settings.tickets.typeDialog.create') })
            .click()
          await expect(dialog).toBeHidden({ timeout: 20_000 })
          const row = page.locator('[data-slot="settings-list-row"]').filter({ hasText: name })
          await expect(row).toBeVisible()
          await expectReads(page, locale, allow, 'type list')

          // Archived through a confirmation in the language, then restored.
          await row.getByRole('button').last().click()
          await page
            .getByRole('menuitem', { name: w('admin.settings.tickets.types.archive') })
            .click()
          const confirm = page.getByRole('alertdialog').or(page.getByRole('dialog'))
          await expect(
            confirm.getByText(w('admin.settings.tickets.types.archiveTitle'))
          ).toBeVisible()
          await confirm
            .getByRole('button', { name: w('admin.settings.tickets.types.archiveConfirm') })
            .click()
          await expect(
            page.getByText(w('admin.settings.tickets.types.archived', { name }))
          ).toBeVisible()
          // The archived group, its note in the language.
          await expect(page.getByText(w('admin.settings.tickets.types.archivedNote'))).toBeVisible()
          await expectReads(page, locale, allow, 'archived types')
          await snap(page, `ticket-types-${locale}-archived`)
          await row.getByRole('button').last().click()
          await page
            .getByRole('menuitem', { name: w('admin.settings.tickets.types.restore') })
            .click()
          await expect(
            page.getByText(w('admin.settings.tickets.types.restored', { name }))
          ).toBeVisible()
        } finally {
          await supportDb()`DELETE FROM ticket_types WHERE name = ${name}`.catch(() => undefined)
          await context.close()
        }
      }
    )
  }
})
