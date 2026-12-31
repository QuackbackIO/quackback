import { test, expect, type Page } from '@playwright/test'
import { setSupportSurfaces } from '../../utils/db-helpers'

/**
 * Smoke coverage for the rebuilt workflows admin surface (support platform
 * §4.6): the grouped list at /admin/settings/workflows, the "New workflow"
 * template gallery, and the fullscreen builder at
 * /admin/settings/workflows/$workflowId.
 *
 * The "Route by keywords" template ships with two needs-setup team
 * placeholders (see workflow-templates.ts), so creating it is also the
 * fixture for exercising the issues chip, the "Needs setup" list badge,
 * and an unresolved action step in the inspector.
 */

const TEMPLATE_NAME = 'Route by keywords'
const MENU_TEMPLATE_NAME = 'Offer a menu in chat'

function workflowRow(page: Page, name: string) {
  return page
    .locator('[data-workflow-row]')
    .filter({ has: page.getByRole('button', { name, exact: true }) })
    .first()
}

/** Opens the "Create from template" gallery through the New-workflow split
 *  button. The list is server-rendered before React hydrates, and hydration
 *  can take double-digit seconds under a cold dev server, so the trigger
 *  click is retried until the MENU is actually visible (a click on inert
 *  pre-hydration HTML does nothing; a click on an already-open menu toggles
 *  it closed and the next retry reopens it). Only then does it click the
 *  menu item — expecting menu + item + dialog inside one short retry window,
 *  as this originally did, deadlocks against slow hydration. */
async function openTemplateGallery(page: Page) {
  const galleryDialog = page.getByRole('dialog', { name: 'Choose a template' })
  await expect(async () => {
    await page.getByRole('button', { name: 'New workflow' }).click()
    await expect(page.getByRole('menu')).toBeVisible({ timeout: 1500 })
  }).toPass({ timeout: 30000 })
  await page.getByRole('menuitem', { name: 'Create from template' }).click()
  await expect(galleryDialog).toBeVisible({ timeout: 5000 })
  return galleryDialog
}

/** Deletes every list row with this exact name via the row's own dropdown +
 *  confirm dialog. Used both as in-test cleanup and as the final assertion
 *  that deletion works end to end. Loops (rather than asserting a single
 *  row) so it also mops up any workflow left behind by a prior failed run. */
async function deleteWorkflowsNamed(page: Page, name: string) {
  await page.goto('/admin/settings/workflows')
  for (let i = 0; i < 5; i++) {
    const row = workflowRow(page, name)
    if (!(await row.isVisible().catch(() => false))) return
    // The list is server-rendered, so a row can be visible before React has
    // hydrated it, and a click on inert HTML does nothing. Retry the trigger
    // until its menu is open, as openTemplateGallery does.
    await expect(async () => {
      await row.getByRole('button', { name: `Actions for ${name}` }).click()
      await expect(page.getByRole('menuitem', { name: 'Delete' })).toBeVisible({ timeout: 1500 })
    }).toPass({ timeout: 20000 })
    await page.getByRole('menuitem', { name: 'Delete' }).click()
    await page.getByRole('button', { name: 'Delete workflow' }).click()
    await expect(row).toBeHidden({ timeout: 10000 })
  }
}

test.describe('Admin Workflows', { tag: '@smoke' }, () => {
  test.beforeAll(() => {
    setSupportSurfaces(true)
  })

  test.afterEach(async ({ page }) => {
    // Best-effort cleanup even when an earlier assertion throws — the test
    // body also cleans up on the happy path, but this is the fallback.
    await deleteWorkflowsNamed(page, TEMPLATE_NAME).catch(() => {})
    await deleteWorkflowsNamed(page, MENU_TEMPLATE_NAME).catch(() => {})
  })

  test('list page renders with a New workflow control', async ({ page }) => {
    await page.goto('/admin/settings/workflows')

    await expect(page.getByRole('heading', { name: 'Workflows', exact: true })).toBeVisible({
      timeout: 15000,
    })
    await expect(page.getByRole('button', { name: 'New workflow' })).toBeVisible()
  })

  test('create from template shows issues, an unresolved step, and needs-setup on the list', async ({
    page,
  }) => {
    await page.goto('/admin/settings/workflows')

    const galleryDialog = await openTemplateGallery(page)

    // The category buttons narrow the searchable gallery.
    await expect(galleryDialog.getByRole('button', { name: /^Messages$/ })).toBeVisible()
    await expect(galleryDialog.getByRole('button', { name: /Routing/ })).toBeVisible()
    await expect(galleryDialog.getByRole('button', { name: /^Priority$/ })).toBeVisible()
    await expect(galleryDialog.getByRole('button', { name: /^Follow-up$/ })).toBeVisible()
    await galleryDialog.getByRole('button', { name: /Routing/ }).click()
    const templateCard = galleryDialog.getByRole('button', { name: new RegExp(TEMPLATE_NAME) })
    await expect(templateCard).toBeVisible()

    await templateCard.click()
    const preview = page.getByRole('dialog', { name: TEMPLATE_NAME })
    await expect(preview).toContainText('billing')
    await expect(preview).toContainText('fallback team')
    await preview.getByRole('button', { name: 'Create draft' }).click()
    await expect(page).toHaveURL(/\/admin\/settings\/workflows\/[^/]+$/, { timeout: 15000 })

    await expect(page.getByRole('textbox', { name: 'Workflow name' })).toHaveValue(TEMPLATE_NAME, {
      timeout: 15000,
    })
    await expect(page.getByRole('button', { name: 'Finish setup · 2' })).toBeVisible()
    await expect(
      page.locator('[data-step-id]').filter({ hasText: 'Message received' })
    ).toBeVisible()
    await expect(page.getByText('Otherwise', { exact: true })).toBeVisible()

    // The path itself opens the unconfigured team assignment.
    const canvas = page.getByRole('region', { name: 'Workflow canvas' })
    const paths = canvas.getByRole('button', { name: /Choose a team/ })
    await expect(paths).toHaveCount(2)
    await paths.first().focus()
    await page.keyboard.press('Enter')
    const inspector = page.getByRole('complementary')
    await expect(inspector.getByRole('combobox', { name: 'Assign to team' })).toContainText(
      'Choose team'
    )

    // Back to the list: the created workflow shows "Needs setup" and Draft.
    await page.getByRole('link', { name: 'Back to workflows' }).click()
    await expect(page).toHaveURL(/\/admin\/settings\/workflows$/, { timeout: 15000 })
    const row = workflowRow(page, TEMPLATE_NAME)
    await expect(row).toBeVisible({ timeout: 15000 })
    await expect(row.getByText('Needs setup')).toBeVisible()
    await expect(row.getByText('Draft')).toBeVisible()

    // Cleanup: delete through the row's own dropdown + confirm dialog.
    await deleteWorkflowsNamed(page, TEMPLATE_NAME)
    await expect(workflowRow(page, TEMPLATE_NAME)).toBeHidden()
  })

  test('a routing draft only saves chosen rules and tests Otherwise with an unmatched channel', async ({
    page,
  }) => {
    const name = 'Route by channel'
    await page.goto('/admin/settings/workflows')
    const gallery = await openTemplateGallery(page)
    await gallery.getByRole('button', { name: /Route by channel/ }).click()
    await page.getByRole('button', { name: 'Create draft', exact: true }).click()
    try {
      const path = page.getByRole('button', { name: /^If Email/ })
      await path.click()
      const panel = page.getByRole('complementary')
      const add = panel.getByRole('button', { name: 'Add rule' })
      await add.click()
      const status = page.getByRole('option', { name: 'Conversation status' })
      await expect(status).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(panel.getByRole('button', { name: 'Remove rule' })).toHaveCount(1)
      await add.click()
      await status.click()
      await expect(panel.getByRole('button', { name: 'Remove rule' })).toHaveCount(2)
      await page.getByRole('button', { name: 'Undo', exact: true }).click()
      await expect(path).toBeVisible()
      await page.getByRole('button', { name: /^Otherwise/ }).click()
      await page.getByRole('button', { name: 'Test this path' }).click()
      await expect(panel.getByText('GitHub', { exact: true })).toBeVisible()
      const scope = page.getByText('Tests ignore frequency limits and other workflows.')
      await expect(scope).toBeHidden()
      const help = panel.getByRole('button', { name: 'Nothing is sent or changed' })
      await help.click()
      await expect(scope).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(scope).toBeHidden()
      await expect(help).toBeFocused()
      await expect(
        panel.getByText('Complete the highlighted steps to test this path.')
      ).toBeVisible()
      await expect(page.getByRole('button', { name: 'Set live' })).toHaveCount(0)
    } finally {
      await deleteWorkflowsNamed(page, name)
    }
  })

  test('chat menu template opens with reply-button paths and needs setup', async ({ page }) => {
    await page.goto('/admin/settings/workflows')

    const galleryDialog = await openTemplateGallery(page)

    // Anchor the category name so it can't match a template's metadata.
    await galleryDialog.getByRole('button', { name: /^Messages$/ }).click()
    const templateCard = galleryDialog.getByRole('button', {
      name: new RegExp(MENU_TEMPLATE_NAME),
    })
    await expect(templateCard).toBeVisible()
    await templateCard.click()
    const preview = page.getByRole('dialog', { name: MENU_TEMPLATE_NAME })
    await preview.getByRole('button', { name: 'Report a bug' }).click()
    await expect(preview.getByRole('status').getByText('Which area is this about?')).toBeVisible()
    await preview.getByRole('button', { name: 'Create draft' }).click()
    await expect(page).toHaveURL(/\/admin\/settings\/workflows\/[^/]+$/, { timeout: 15000 })

    await expect(page.getByRole('textbox', { name: 'Workflow name' })).toHaveValue(
      MENU_TEMPLATE_NAME,
      { timeout: 15000 }
    )

    // Canvas: the trigger card renders the trigger label.
    await expect(
      page.locator('[data-step-id]').filter({ hasText: 'New conversation' })
    ).toBeVisible()

    // Each path uses the customer-facing button label in both layouts.
    const canvas = page.getByRole('region', { name: 'Workflow canvas' })
    for (const view of ['Rules', 'Flow']) {
      await page.getByRole('button', { name: view, exact: true }).click()
      for (const name of ['Product question', 'Report a bug', 'Billing', 'Talk to sales']) {
        await expect(canvas.getByRole('button', { name, exact: true })).toBeVisible()
      }
    }
    // Both unfinished branch rules count, alongside the eleven references.
    await expect(page.getByRole('button', { name: 'Finish setup · 13' })).toBeVisible()
    await page.getByRole('button', { name: 'Workflow options' }).click()
    await page.getByRole('menuitem', { name: 'Workflow graph JSON' }).click()
    const jsonTextbox = page.getByRole('textbox', { name: 'Workflow graph JSON' })
    await expect(jsonTextbox).toBeVisible()
    await expect(jsonTextbox).toHaveValue(/welcome_message/)
    // ...and switching back to Visual restores the canvas.
    await page.getByRole('button', { name: 'Visual' }).click()
    await expect(
      page.locator('[data-step-id]').filter({ hasText: 'New conversation' })
    ).toBeVisible()

    // Cleanup: delete through the row's own dropdown + confirm dialog.
    await page.getByRole('link', { name: 'Back to workflows' }).click()
    await expect(page).toHaveURL(/\/admin\/settings\/workflows$/, { timeout: 15000 })
    await deleteWorkflowsNamed(page, MENU_TEMPLATE_NAME)
    await expect(workflowRow(page, MENU_TEMPLATE_NAME)).toBeHidden()
  })
})
