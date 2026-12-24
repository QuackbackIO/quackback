/**
 * Imports & exports and the data field pages in the teammate's language (area
 * LANG-ADMIN-DATA), Languages plan phase 4, area A9: the Imports & exports
 * page with a CSV read and previewed (and one refused for a missing column),
 * the user and company attribute pages with their New attribute dialogs, and
 * the conversation data page (attributes with the New attribute dialog for a
 * select, and tags), read in German and Arabic (right to left) with
 * the checks of the other admin area specs: no English, no raw ids or
 * placeholders, no Latin leftovers in Arabic, no sideways scroll, labels
 * within two lines, and the teammate's lang and dir on the page.
 *
 * What the workspace wrote stays as written: board, tag and attribute names,
 * attribute keys, file names and the CSV's own words. Column and field names
 * (title, author_email, user.metadata) are code.
 *
 * Set E2E_GALLERY_DIR to save a screenshot of each page and dialog.
 */
import { generateId, toUuid } from '@quackback/ids'
import { test, expect, type Page } from '../../support/fixtures'
import { catalogue, snap, sampleLocales } from '../../support/languages'
import { workspaceName } from '../../support/languages-people'
import { adminPage, openAdminIn } from '../../support/languages-admin'
import { MADE_NAMES, expectReads } from '../../support/languages-admin-workspace'
import { supportDb } from '../../support/db'

const LOCALES = sampleLocales('de', 'ar')

/** Code and names kept as they are. */
const KEPT = [
  /\b(title|content|author_email|author_name|source_id|user\.metadata|contract_value|annual_contract_value|mrr|monthly_recurring_revenue|issue_type)\b/g,
  /\b(CSV|ZIP|CDP|CRM|USD|EUR|GBP|BCP-47|SSO\/OAuth|AI|KB|MB|en-US|en)\b/g,
  /[\w.-]+\.csv\b/g,
]

const PREVIEW_CSV = [
  'title,content,author_name,author_email,board,status',
  'Dark mode please,"It would help at night",Lang Tester,lang-tester@example.com,,',
  'Export to PDF,"Monthly reports",Lang Tester,lang-tester@example.com,,',
].join('\n')

/** What the workspace and other tests wrote that these pages show. */
async function writtenTexts(): Promise<string[]> {
  const sql = supportDb()
  const rows = await sql<{ text: string | null }[]>`
    SELECT name AS text FROM boards WHERE deleted_at IS NULL
    UNION ALL SELECT name FROM conversation_tags
    UNION ALL SELECT label FROM conversation_attribute_definitions
    UNION ALL SELECT description FROM conversation_attribute_definitions
    UNION ALL SELECT key FROM conversation_attribute_definitions
    UNION ALL SELECT label FROM user_attribute_definitions
    UNION ALL SELECT description FROM user_attribute_definitions
    UNION ALL SELECT key FROM user_attribute_definitions
    UNION ALL SELECT label FROM company_attribute_definitions
    UNION ALL SELECT description FROM company_attribute_definitions
    UNION ALL SELECT key FROM company_attribute_definitions`
  return rows.map((row) => row.text ?? '').filter(Boolean)
}

/** Open the New attribute dialog, check it, and close it without saving. */
async function newAttributeDialog(
  page: Page,
  locale: string,
  allow: (string | RegExp)[],
  name: string
) {
  const words = catalogue(locale)
  await page
    .getByRole('button', { name: words['admin.settings.dataFields.attributeList.newAttribute'] })
    .first()
    .click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible({ timeout: 20_000 })
  await expectReads(page, locale, allow, `${name} new attribute`)
  await snap(page, `data-${locale}-${name}-new-attribute`)
  return dialog
}

test.describe('Imports and data fields in the teammate language', () => {
  for (const locale of LOCALES) {
    test(
      `LANG-ADMIN-DATA-1-${locale} imports, user, company and conversation data read in ${locale}`,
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
          ...KEPT,
          ...(await writtenTexts()),
          'Lang Tester',
          // Attributes this spec's refusal tests make while it runs.
          /\bLang (\d|options [\w-]+)\b/g,
          /\b(Alpha|Beta)\b/g,
          'Dark mode please',
          'Export to PDF',
        ]
        try {
          // Imports & exports.
          await openAdminIn(page, '/admin/settings/imports', locale)
          await expect(
            page.getByText(w('admin.settings.imports.hub.historyTitle'), { exact: true })
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'imports page')
          await snap(page, `data-${locale}-imports`)

          // A CSV without its content column is refused, in the language.
          const input = page.locator('input[type="file"]')
          await input.setInputFiles({
            name: 'missing-column.csv',
            mimeType: 'text/csv',
            buffer: Buffer.from('title,author_name\nOnly a title,Lang Tester\n'),
          })
          await expect(
            page.getByText(
              w('admin.settings.imports.refusal.missingColumns').replace('{columns}', 'content')
            )
          ).toBeVisible({ timeout: 20_000 })

          // A good CSV is read and previewed, then put back.
          await input.setInputFiles({
            name: 'preview.csv',
            mimeType: 'text/csv',
            buffer: Buffer.from(PREVIEW_CSV),
          })
          const back = page.getByRole('button', {
            name: w('admin.settings.imports.csv.chooseAnother'),
          })
          await expect(back).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'import preview')
          // The source and board selects grow with their words instead of
          // cutting a long German or French label short.
          const clipped = await page
            .locator('[data-slot="select-value"]')
            .evaluateAll((values) =>
              values
                .filter((value) => value.scrollWidth > value.clientWidth + 1)
                .map((value) => value.textContent)
            )
          expect(clipped, 'select labels cut short').toEqual([])
          await snap(page, `data-${locale}-import-preview`)
          await back.click()

          // User attributes.
          await openAdminIn(page, '/admin/settings/people', locale)
          await expect(
            page.getByText(w('admin.settings.dataFields.users.pageDescription'))
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'user attributes')
          await snap(page, `data-${locale}-people`)
          let dialog = await newAttributeDialog(page, locale, allow, 'people')
          await dialog
            .getByRole('button', { name: w('admin.settings.dataFields.scalar.cancel') })
            .click()
          await expect(page.getByRole('dialog')).toHaveCount(0)

          // Company attributes.
          await openAdminIn(page, '/admin/settings/companies', locale)
          await expect(
            page.getByText(w('admin.settings.dataFields.companies.field.domain'), { exact: true })
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'company attributes')
          await snap(page, `data-${locale}-companies`)
          dialog = await newAttributeDialog(page, locale, allow, 'companies')
          await dialog
            .getByRole('button', { name: w('admin.settings.dataFields.scalar.cancel') })
            .click()
          await expect(page.getByRole('dialog')).toHaveCount(0)

          // Conversation data: attributes, a select attribute's dialog, and tags.
          await openAdminIn(page, '/admin/settings/conversation-data', locale)
          await expect(
            page.getByRole('tab', { name: w('admin.settings.dataFields.attributeList.title') })
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'conversation attributes')
          await snap(page, `data-${locale}-conversation-attributes`)
          dialog = await newAttributeDialog(page, locale, allow, 'conversation')
          await dialog.getByRole('combobox').first().click()
          await page
            .getByRole('option', {
              name: w('admin.settings.dataFields.conversation.typeSelect'),
              exact: true,
            })
            .click()
          await dialog
            .getByRole('button', { name: w('admin.settings.dataFields.conversation.addOption') })
            .click()
          await expectReads(page, locale, allow, 'conversation select attribute')
          await snap(page, `data-${locale}-conversation-select`)
          await dialog
            .getByRole('button', { name: w('admin.settings.dataFields.scalar.cancel') })
            .last()
            .click()
          await expect(page.getByRole('dialog')).toHaveCount(0)

          await page.getByRole('tab', { name: w('admin.settings.dataFields.tags.title') }).click()
          await expect(
            page.getByText(w('admin.settings.dataFields.tags.description'), { exact: true })
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'conversation tags')
          await snap(page, `data-${locale}-conversation-tags`)
        } finally {
          await context.close()
        }
      }
    )
  }

  for (const locale of ['de', 'ar'] as const) {
    test(
      `LANG-ADMIN-DATA-3-${locale} a refused attribute key reads in ${locale}`,
      { tag: '@core' },
      async ({ browser, newTeammate }) => {
        const words = catalogue(locale)
        const w = (key: string) => {
          const value = words[key]
          if (!value) throw new Error(`no ${locale} message ${key}`)
          return value
        }
        const key = `lang_dup_${locale}_${Date.now()}`
        const { context, page } = await adminPage(browser, newTeammate, { chosen: locale })
        const sql = supportDb()
        try {
          await openAdminIn(page, '/admin/settings/conversation-data', locale)
          // The same key twice: the second is refused, the first being taken.
          for (const attempt of [1, 2]) {
            await page
              .getByRole('button', {
                name: w('admin.settings.dataFields.attributeList.newAttribute'),
              })
              .first()
              .click()
            const dialog = page.getByRole('dialog')
            await dialog.locator('#conv-attr-key').fill(key)
            await dialog.locator('#conv-attr-label').fill(`Lang ${attempt}`)
            await dialog
              .getByRole('button', { name: w('admin.settings.dataFields.scalar.create') })
              .click()
            if (attempt === 1) await expect(page.getByRole('dialog')).toHaveCount(0)
          }
          await expect(
            page.getByText(w('admin.shell.errorNotice.code.duplicateKey'), { exact: true })
          ).toBeVisible({ timeout: 20_000 })
          await expect(page.getByText('An attribute with that key already exists')).toHaveCount(0)
          await snap(page, `data-${locale}-attribute-key-refused`)
        } finally {
          await sql`DELETE FROM conversation_attribute_definitions WHERE key = ${key}`
          await context.close()
        }
      }
    )
  }

  for (const locale of ['de', 'ar'] as const) {
    test(`LANG-ADMIN-DATA-4-${locale} a saved option cleared from a select reads its refusal in ${locale}`, async ({
      browser,
      newTeammate,
    }) => {
      const words = catalogue(locale)
      const w = (key: string) => {
        const value = words[key]
        if (!value) throw new Error(`no ${locale} message ${key}`)
        return value
      }
      const key = `lang_opts_${locale}_${Date.now()}`
      const label = `Lang options ${locale}`
      const sql = supportDb()
      await sql`
          INSERT INTO conversation_attribute_definitions (id, key, label, field_type, options)
          VALUES (${toUuid(generateId('conv_attr'))}, ${key}, ${label}, 'select', ${sql.json([
            { id: `opt_${key}_a`, label: 'Alpha', description: null },
            { id: `opt_${key}_b`, label: 'Beta', description: null },
          ])})`
      const { context, page } = await adminPage(browser, newTeammate, { chosen: locale })
      try {
        await openAdminIn(page, '/admin/settings/conversation-data', locale)
        await page
          .getByRole('button', {
            name: w('admin.shell.settingsList.actionsFor').replace('{name}', label),
          })
          .click()
        await page
          .getByRole('menuitem', { name: w('admin.settings.dataFields.scalar.edit') })
          .click()
        const dialog = page.getByRole('dialog')
        // A saved option has no remove button, so clearing its label is the way to try.
        const optionLabels = dialog.getByPlaceholder(
          w('admin.settings.dataFields.conversation.optionLabel'),
          { exact: true }
        )
        await expect(optionLabels.nth(1)).toHaveValue('Beta', { timeout: 20_000 })
        await optionLabels.nth(1).fill('')
        await dialog
          .getByRole('button', { name: w('admin.settings.dataFields.scalar.saveChanges') })
          .click()
        await expect(
          page.getByText(
            w('admin.shell.errorNotice.code.optionsCannotBeRemoved').replace('{names}', 'Beta'),
            { exact: true }
          )
        ).toBeVisible({ timeout: 20_000 })
        await expect(page.getByText(/cannot be removed/)).toHaveCount(0)
        await snap(page, `data-${locale}-option-removal-refused`)
      } finally {
        await sql`DELETE FROM conversation_attribute_definitions WHERE key = ${key}`
        await context.close()
      }
    })
  }

  test(
    'LANG-ADMIN-DATA-2 an English teammate sees the import and data pages as before',
    { tag: '@core' },
    async ({ browser, newTeammate }) => {
      const { context, page } = await adminPage(browser, newTeammate, { chosen: 'en' })
      try {
        await page.goto('/admin/settings/imports')
        await expect(page.getByText('Recent import runs and their results.')).toBeVisible({
          timeout: 20_000,
        })
        await expect(page.locator('html')).toHaveAttribute('lang', 'en')
        await page.goto('/admin/settings/companies')
        await expect(page.getByText('Email domain', { exact: true })).toBeVisible({
          timeout: 20_000,
        })
        await page.goto('/admin/settings/conversation-data')
        await expect(page.getByRole('tab', { name: 'Attributes' })).toBeVisible({
          timeout: 20_000,
        })
      } finally {
        await context.close()
      }
    }
  )
})
