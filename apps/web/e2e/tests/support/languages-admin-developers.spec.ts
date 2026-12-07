/**
 * The Developers page in the teammate's language (area LANG-ADMIN-DEVELOPERS),
 * Languages plan phase 4, area A9: the Keys tab with the API reference, the
 * Webhooks tab with a webhook made, edited and deleted through its dialogs and
 * the signature guide opened, and the MCP tab with its setup guide, read in
 * German and Arabic (right to left) with the checks of the other
 * admin area specs: no English, no raw ids or placeholders, no Latin leftovers
 * in Arabic, no sideways scroll, labels within two lines, and the teammate's
 * lang and dir on the page.
 *
 * Code stays as written: header and field names, the HMAC formula, file and
 * package names, the code samples, the MCP tool names, the frameworks and AI
 * clients by their product names, and every URL.
 *
 * Set E2E_GALLERY_DIR to save a screenshot of each page and dialog.
 */
import { test, expect, type Page } from '../../support/fixtures'
import { catalogue, snap, sampleLocales } from '../../support/languages'
import { workspaceName } from '../../support/languages-people'
import { adminPage, openAdminIn } from '../../support/languages-admin'
import { MADE_NAMES, expectReads } from '../../support/languages-admin-workspace'
import { supportDb } from '../../support/db'
import { clickUntilVisible } from '../../support/tickets'

const LOCALES = sampleLocales('de', 'ar')

/** Code and product names the page shows as they are. */
const CODE = [
  /X-Quackback-[A-Za-z]+/g,
  /HMAC-SHA256\(timestamp\.payload, secret\)/g,
  /https?:\/\/\S+/g,
  /\/api\/(v1|mcp)\S*/g,
  /\b(Node\.js|Python|Ruby|Go|PHP|Claude Code|Claude Desktop|Cursor|VS Code|Windsurf)\b/g,
  /\b(QUACKBACK_API_KEY|mcp-remote|createdAt|servers|mcpServers|serverUrl|url|id|type|data)\b/g,
  /[\w./~-]+\.json\b/g,
  /\b[a-z]+(_[a-z]+)+\b/g,
  /\bqb_\w+/g,
  // Protocols and formats.
  /\b(HTTPS?|POST|JSON|2xx|Unix|HMAC-SHA256|OAuth|SLA|CSAT|AI)\b/g,
  // The messenger's product name, which the Arabic, Polish and Ukrainian catalogues keep.
  /\bMessenger\b/g,
]

/** The text of every code block and monospace chip on the page, which is code. */
async function codeOnPage(page: Page): Promise<string[]> {
  return (await page.locator('pre, code, .font-mono').allTextContents())
    .map((text) => text.trim())
    .filter(Boolean)
}

test.describe('Developers page in the teammate language', () => {
  for (const locale of LOCALES) {
    test(
      `LANG-ADMIN-DEVELOPERS-1-${locale} keys, webhooks and MCP read in ${locale}`,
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
        const sql = supportDb()
        const keyNames = (
          await sql<{ name: string }[]>`SELECT name FROM api_keys WHERE revoked_at IS NULL`
        ).map((row) => row.name)
        // Role names are the workspace's records, shown as written.
        const roleNames = (await sql<{ name: string }[]>`SELECT name FROM roles`).map(
          (row) => row.name
        )
        const allow = [
          workspace,
          mate.name,
          mate.email,
          MADE_NAMES,
          ...CODE,
          ...keyNames,
          ...roleNames,
        ]
        const hookUrl = `https://example.com/lang-${locale}-${Date.now()}`
        try {
          // Keys tab and the API reference card.
          await openAdminIn(page, '/admin/settings/developers?tab=keys', locale)
          await expect(
            page
              .getByText(w('admin.settings.developers.apiReference.title'), { exact: true })
              .first()
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, [...allow, ...(await codeOnPage(page))], 'keys tab')
          await snap(page, `developers-${locale}-keys`)

          // The new workspace key page, with its access picker (left without saving).
          await openAdminIn(page, '/admin/settings/developers/workspace-keys/new', locale)
          // A hidden copy of the access picker can be on the page while it settles.
          await expect(
            page
              .getByText(w('admin.settings.developers.scope.chatDescription'), { exact: true })
              .filter({ visible: true })
              .first()
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'new workspace key')
          await snap(page, `developers-${locale}-new-workspace-key`)
          await openAdminIn(page, '/admin/settings/developers?tab=keys', locale)

          // Webhooks tab.
          await page
            .getByRole('tab', { name: w('admin.settings.developers.page.tabWebhooks') })
            .click()
          await expect(
            page.getByText(w('admin.settings.developers.webhooks.description'), { exact: true })
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'webhooks tab')
          await snap(page, `developers-${locale}-webhooks`)

          // Make a webhook through the create dialog.
          await page
            .getByRole('button', { name: w('admin.settings.developers.webhooks.newWebhook') })
            .first()
            .click()
          const create = page.getByRole('dialog')
          await expect(
            create.getByRole('heading', {
              name: w('admin.settings.developers.webhookForm.createTitle'),
            })
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'create webhook dialog')
          await snap(page, `developers-${locale}-create-webhook`)
          await create
            .getByLabel(w('admin.settings.developers.webhookForm.endpointUrl'))
            .fill(hookUrl)
          await create
            .getByRole('checkbox', {
              name: w('admin.settings.developers.webhookForm.subscribeTo').replace(
                '{event}',
                w('admin.settings.developers.webhookEvents.postCreated.label')
              ),
            })
            .check()
          await create
            .getByRole('button', {
              name: w('admin.settings.developers.webhookForm.createTitle'),
              exact: true,
            })
            .click()
          const reveal = page.getByRole('dialog')
          await expect(
            reveal.getByText(w('admin.settings.developers.webhookForm.createdTitle'), {
              exact: true,
            })
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(
            page,
            locale,
            [...allow, ...(await codeOnPage(page))],
            'webhook secret dialog'
          )
          await snap(page, `developers-${locale}-webhook-created`)
          await reveal
            .getByRole('button', { name: w('admin.settings.developers.webhookForm.savedSecret') })
            .click()
          await expect(page.getByRole('dialog')).toHaveCount(0)

          // The new row, its edit dialog (cancelled) and its delete confirmation.
          const row = page.getByText(hookUrl, { exact: true })
          await expect(row).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'webhooks list')
          const menu = page.getByRole('button', {
            name: w('admin.shell.settingsList.actionsFor').replace('{name}', hookUrl),
          })
          await menu.click()
          await page
            .getByRole('menuitem', { name: w('admin.settings.developers.webhooks.edit') })
            .click()
          const edit = page.getByRole('dialog')
          await expect(
            edit.getByRole('heading', {
              name: w('admin.settings.developers.webhookForm.editTitle'),
            })
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'edit webhook dialog')
          await snap(page, `developers-${locale}-edit-webhook`)
          await edit
            .getByRole('button', { name: w('admin.settings.developers.webhookForm.cancel') })
            .click()
          await expect(page.getByRole('dialog')).toHaveCount(0)

          // The signature guide, opened.
          await page
            .getByRole('button', {
              name: w('admin.settings.developers.verificationGuide.howToVerify'),
            })
            .click()
          await expect(
            page.getByText(w('admin.settings.developers.verificationGuide.title'), { exact: true })
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(
            page,
            locale,
            [...allow, ...(await codeOnPage(page))],
            'signature guide'
          )
          await snap(page, `developers-${locale}-signature-guide`)

          await menu.click()
          await page
            .getByRole('menuitem', { name: w('admin.settings.developers.webhooks.delete') })
            .click()
          const confirm = page.getByRole('alertdialog')
          await expect(confirm).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'delete webhook confirmation')
          await snap(page, `developers-${locale}-delete-webhook`)
          await confirm
            .getByRole('button', { name: w('admin.settings.developers.deleteWebhook.confirm') })
            .click()
          await expect(row).toHaveCount(0, { timeout: 20_000 })

          // MCP tab and its setup guide.
          await page.getByRole('tab', { name: w('admin.settings.developers.page.tabMcp') }).click()
          await expect(
            page.getByText(w('admin.settings.developers.mcpGuide.title'), { exact: true })
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, [...allow, ...(await codeOnPage(page))], 'MCP tab')
          await snap(page, `developers-${locale}-mcp`)
          await page.getByRole('button', { name: 'VS Code', exact: true }).click()
          await expect(page.getByText(/\.vscode\/mcp\.json/)).toBeVisible()
          await expectReads(page, locale, [...allow, ...(await codeOnPage(page))], 'MCP VS Code')
        } finally {
          await sql`DELETE FROM webhooks WHERE url = ${hookUrl}`
          await context.close()
        }
      }
    )
  }

  for (const locale of ['de', 'ar'] as const) {
    test(
      `LANG-ADMIN-DEVELOPERS-3-${locale} a refused webhook URL reads in ${locale}`,
      { tag: '@core' },
      async ({ browser, newTeammate }) => {
        const words = catalogue(locale)
        const w = (key: string) => {
          const value = words[key]
          if (!value) throw new Error(`no ${locale} message ${key}`)
          return value
        }
        const { context, page } = await adminPage(browser, newTeammate, { chosen: locale })
        try {
          await openAdminIn(page, '/admin/settings/developers?tab=webhooks', locale)
          await page
            .getByRole('button', { name: w('admin.settings.developers.webhooks.newWebhook') })
            .first()
            .click()
          const create = page.getByRole('dialog')
          // A well-formed URL the server refuses: webhooks are sent over HTTPS only.
          await create
            .getByLabel(w('admin.settings.developers.webhookForm.endpointUrl'))
            .fill('http://example.com/hook')
          await create
            .getByRole('checkbox', {
              name: w('admin.settings.developers.webhookForm.subscribeTo').replace(
                '{event}',
                w('admin.settings.developers.webhookEvents.postCreated.label')
              ),
            })
            .check()
          await create
            .getByRole('button', {
              name: w('admin.settings.developers.webhookForm.createTitle'),
              exact: true,
            })
            .click()
          await expect(
            create.getByText(w('admin.shell.errorNotice.code.webhookUrlNotAllowed'), {
              exact: true,
            })
          ).toBeVisible({ timeout: 20_000 })
          await expect(create.getByText(/must be HTTPS/)).toHaveCount(0)
          await snap(page, `developers-${locale}-webhook-url-refused`)
        } finally {
          await context.close()
        }
      }
    )
  }

  test(
    'LANG-ADMIN-DEVELOPERS-2 an English teammate sees the Developers page as before',
    { tag: '@core' },
    async ({ browser, newTeammate }) => {
      const { context, page } = await adminPage(browser, newTeammate, { chosen: 'en' })
      try {
        await page.goto('/admin/settings/developers?tab=webhooks')
        await expect(
          page.getByText('Receive an HTTP POST when events happen in your workspace.')
        ).toBeVisible({ timeout: 20_000 })
        await expect(page.locator('html')).toHaveAttribute('lang', 'en')
        // The page is server rendered: a click before hydration opens nothing.
        await clickUntilVisible(
          page.getByRole('button', { name: 'New webhook' }).first(),
          page.getByRole('dialog')
        )
        await expect(
          page.getByRole('checkbox', { name: 'Subscribe to New Post Created events' })
        ).toBeVisible()
        await expect(page.getByText('When a user submits feedback')).toBeVisible()
        await page.getByLabel('Endpoint URL').fill('http://example.com/hook')
        await page.getByRole('checkbox', { name: 'Subscribe to New Post Created events' }).check()
        await page.getByRole('dialog').getByRole('button', { name: 'Create webhook' }).click()
        await expect(
          page.getByText('Invalid webhook URL: must be HTTPS and cannot target private networks')
        ).toBeVisible({ timeout: 20_000 })
        await page.keyboard.press('Escape')
        await page.goto('/admin/settings/developers?tab=mcp')
        await expect(page.getByText('Connect an AI tool to your MCP server')).toBeVisible({
          timeout: 20_000,
        })
      } finally {
        await context.close()
      }
    }
  )
})
