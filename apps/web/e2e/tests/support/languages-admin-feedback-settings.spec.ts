/**
 * The feedback settings in the teammate's language (area
 * LANG-ADMIN-FEEDBACK-SETTINGS), Languages plan phase 4, area A8: the boards
 * list with the New board dialog, a board's General, Access, Moderation and
 * Data tabs, Statuses with the New status dialog, and Tags with the New tag
 * dialog read in German and Arabic (right to left), with the checks
 * of the workspace settings specs: no English, no raw ids or placeholders,
 * no Latin leftovers in Arabic, no sideways scroll, labels within two lines,
 * and the teammate's lang and dir on the page.
 *
 * Board, status, tag and segment names are workspace data and stay as
 * written.
 *
 * Set E2E_GALLERY_DIR to save a screenshot of each page and dialog.
 */
import { test, expect } from '../../support/fixtures'
import { catalogue, snap, sampleLocales } from '../../support/languages'
import { workspaceName } from '../../support/languages-people'
import { adminPage, openAdminIn } from '../../support/languages-admin'
import { MADE_NAMES, expectReads } from '../../support/languages-admin-workspace'
import { supportDb } from '../../support/db'

const LOCALES = sampleLocales('de', 'ar')

/** Names and board descriptions the workspace wrote, which these pages show. */
async function writtenNames(): Promise<string[]> {
  const sql = supportDb()
  const rows = await sql<{ name: string }[]>`
    SELECT name FROM boards WHERE deleted_at IS NULL
    UNION SELECT description AS name FROM boards WHERE deleted_at IS NULL
    UNION SELECT name FROM post_statuses
    UNION SELECT name FROM post_tags
    UNION SELECT name FROM segments`
  return rows.map((row) => row.name).filter(Boolean)
}

test.describe('feedback settings in the teammate language', () => {
  for (const locale of LOCALES) {
    test(
      `LANG-ADMIN-FEEDBACK-SETTINGS-1-${locale} boards, a board's tabs, statuses and tags read in ${locale}`,
      { tag: '@core' },
      async ({ browser, newTeammate }) => {
        test.setTimeout(150_000)
        const words = catalogue(locale)
        const workspace = await workspaceName()
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        const allow = [workspace, mate.name, mate.email, MADE_NAMES, ...(await writtenNames())]
        try {
          await openAdminIn(page, '/admin/settings/boards', locale)
          const firstBoard = page.locator('a[href^="/admin/settings/boards/"]').first()
          await expect(firstBoard).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'boards')
          await snap(page, `feedback-settings-${locale}-boards`)

          await page
            .getByRole('button', { name: words['admin.settings.channels.createBoard.newBoard'] })
            .first()
            .click()
          await expect(
            page
              .getByRole('dialog')
              .getByRole('heading', { name: words['admin.settings.channels.createBoard.title'] })
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'new board dialog')
          await snap(page, `feedback-settings-${locale}-new-board`)
          await page.keyboard.press('Escape')
          await expect(page.getByRole('dialog')).toHaveCount(0)

          const href = (await firstBoard.getAttribute('href'))!
          for (const tab of ['general', 'access', 'moderation', 'data'] as const) {
            await openAdminIn(page, tab === 'general' ? href : `${href}?tab=${tab}`, locale)
            await expect(page.getByRole('tab', { selected: true })).toHaveText(
              words[
                `admin.settings.channels.boardPage.tab${tab[0]!.toUpperCase()}${tab.slice(1)}`
              ]!,
              { timeout: 20_000 }
            )
            await expectReads(page, locale, allow, `board ${tab}`)
            await snap(page, `feedback-settings-${locale}-board-${tab}`)
            if (tab === 'general') {
              // The delete confirmation asks for the board's name; it is only opened.
              await page
                .getByRole('button', {
                  name: words['admin.settings.channels.deleteBoard.deleteBoard'],
                })
                .click()
              await expect(page.getByRole('alertdialog')).toBeVisible({ timeout: 20_000 })
              await expectReads(page, locale, allow, 'delete board confirm')
              await snap(page, `feedback-settings-${locale}-delete-board`)
              await page.keyboard.press('Escape')
            }
          }

          await openAdminIn(page, '/admin/settings/statuses', locale)
          await expect(
            page.getByText(words['admin.settings.channels.statusList.active']).first()
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'statuses')
          await snap(page, `feedback-settings-${locale}-statuses`)

          // A status's menu and its Edit dialog.
          const statusName = allow.includes('Open') ? 'Open' : null
          if (statusName) {
            await page
              .getByRole('button', {
                name: words['admin.shell.settingsList.actionsFor']!.replace('{name}', statusName),
              })
              .first()
              .click()
            await expectReads(page, locale, allow, 'status menu')
            await page
              .getByRole('menuitem', { name: words['admin.settings.channels.statusList.edit'] })
              .click()
            await expect(page.getByRole('dialog')).toBeVisible({ timeout: 20_000 })
            await expectReads(page, locale, allow, 'edit status dialog')
            await snap(page, `feedback-settings-${locale}-edit-status`)
            await page.keyboard.press('Escape')
          }

          // Deleting a status posts still use is refused in the language, with the count.
          const [used] = await supportDb()<{ name: string; count: number }[]>`
            SELECT s.name, count(p.id)::int AS count FROM post_statuses s
            JOIN posts p ON p.status_id = s.id AND p.deleted_at IS NULL
            WHERE s.deleted_at IS NULL AND NOT s.is_default
            GROUP BY s.id, s.name ORDER BY count(p.id) DESC LIMIT 1`
          if (used) {
            await page
              .getByRole('button', {
                name: words['admin.shell.settingsList.actionsFor']!.replace('{name}', used.name),
              })
              .first()
              .click()
            await page
              .getByRole('menuitem', { name: words['admin.settings.channels.statusList.delete'] })
              .click()
            const confirm = page.getByRole('alertdialog')
            await expect(confirm).toBeVisible({ timeout: 20_000 })
            await expectReads(page, locale, allow, 'delete status confirm')
            await confirm
              .getByRole('button', {
                name: words['admin.settings.channels.statusList.deleteConfirm'],
              })
              .click()
            const toast = page.locator('[data-sonner-toast]').last()
            await expect(toast).toBeVisible({ timeout: 20_000 })
            await expect(toast).toContainText(String(used.count))
            await expectReads(page, locale, allow, 'status in use refusal')
            await snap(page, `feedback-settings-${locale}-status-in-use`)
          }
          await page
            .getByRole('button', { name: words['admin.settings.channels.statusList.newStatus'] })
            .click()
          await expect(page.getByRole('dialog')).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'new status dialog')
          await snap(page, `feedback-settings-${locale}-new-status`)
          await page.keyboard.press('Escape')

          await openAdminIn(page, '/admin/settings/tags', locale)
          await expectReads(page, locale, allow, 'tags')
          await snap(page, `feedback-settings-${locale}-tags`)
          // A tag's Edit dialog and its delete confirmation, opened and closed.
          const [tag] = await supportDb()<{ name: string }[]>`
            SELECT name FROM post_tags WHERE deleted_at IS NULL ORDER BY name LIMIT 1`
          if (tag) {
            const menu = page
              .getByRole('button', {
                name: words['admin.shell.settingsList.actionsFor']!.replace('{name}', tag.name),
              })
              .first()
            await menu.click()
            await page
              .getByRole('menuitem', { name: words['admin.settings.channels.tagList.edit'] })
              .click()
            await expect(page.getByRole('dialog')).toBeVisible({ timeout: 20_000 })
            await expectReads(page, locale, allow, 'edit tag dialog')
            await snap(page, `feedback-settings-${locale}-edit-tag`)
            await page.keyboard.press('Escape')
            await expect(page.getByRole('dialog')).toHaveCount(0)
            await menu.click()
            await page
              .getByRole('menuitem', { name: words['admin.settings.channels.tagList.delete'] })
              .click()
            await expect(page.getByRole('alertdialog')).toBeVisible({ timeout: 20_000 })
            await expectReads(page, locale, allow, 'delete tag confirm')
            await snap(page, `feedback-settings-${locale}-delete-tag`)
            await page.keyboard.press('Escape')
          }
          await page
            .getByRole('button', { name: words['admin.settings.channels.tagList.newTag'] })
            .first()
            .click()
          await expect(page.getByRole('dialog')).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'new tag dialog')
          // The tag's hex code reads left to right in every language.
          await page
            .getByRole('dialog')
            .getByRole('button', { name: words['admin.settings.channels.tagList.color'] })
            .click()
          const hexBox = page.getByPlaceholder('#000000')
          await expect(hexBox).toBeVisible()
          await expect(hexBox).toHaveCSS('direction', 'ltr')
          await snap(page, `feedback-settings-${locale}-tag-colour`)
          await page.keyboard.press('Escape')
          await expect(hexBox).toHaveCount(0)
          await snap(page, `feedback-settings-${locale}-new-tag`)
          await page.keyboard.press('Escape')
        } finally {
          await context.close()
        }
      }
    )
  }

  test(
    'LANG-ADMIN-FEEDBACK-SETTINGS-2 an English teammate sees the feedback settings as before',
    { tag: '@core' },
    async ({ browser, newTeammate }) => {
      const { context, page } = await adminPage(browser, newTeammate, { chosen: 'en' })
      try {
        await page.goto('/admin/settings/boards')
        await expect(page.getByRole('button', { name: 'New board' })).toBeVisible({
          timeout: 20_000,
        })
        await expect(page.locator('html')).toHaveAttribute('lang', 'en')
        await page.goto('/admin/settings/statuses')
        await expect(page.getByText('Done, shown as completed')).toBeVisible({ timeout: 20_000 })
        await page.goto('/admin/settings/tags')
        await expect(page.getByRole('button', { name: 'New tag' }).first()).toBeVisible({
          timeout: 20_000,
        })
      } finally {
        await context.close()
      }
    }
  )
})
