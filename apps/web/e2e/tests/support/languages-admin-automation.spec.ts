/**
 * The AI pages in the teammate's language (area LANG-ADMIN-AUTOMATION),
 * Languages plan phase 4, area A6: Quackback AI's Setup, Training, Skills and
 * Actions tabs and the dialogs they open read in German and Arabic (right to left) and
 * Simplified Chinese, with no English from the catalogue, no raw message
 * ids, no unfilled placeholders and, in Arabic and Chinese, no stray Latin
 * words; the page carries the teammate's lang and dir, never scrolls
 * sideways, and its tabs and menu labels stay within two lines. The key
 * actions still work in another language: adding and deleting a skill, the
 * Add connector dialog's checks and the server's refusal of an address, and
 * setting a connector tool's permission. Training's document, website and
 * Q&A libraries are read by LANG-ADMIN-AI-1 (languages-admin-ai.spec.ts).
 *
 * A connector's name, address and tools come from an outside server, and a
 * skill's name and when-to-use line are written by the workspace: the admin
 * marks them dir="auto", and the scan skips them.
 *
 * Set E2E_GALLERY_DIR to save a screenshot of each page and dialog.
 */
import type { Page } from '@playwright/test'
import { fromUuid } from '@quackback/ids'
import { test, expect } from '../../support/fixtures'
import { supportDb } from '../../support/db'
import { createWorkflow, deleteWorkflow } from '../../support/automation'
import { catalogue, snap, sampleLocales } from '../../support/languages'
import { workspaceName } from '../../support/languages-people'
import {
  adminLeftovers,
  adminPage,
  expectNoSidewaysScroll,
  lineCounts,
  openAdminIn,
} from '../../support/languages-admin'

const LOCALES = sampleLocales('de', 'ar', 'zh-cn')

/** Product names the catalogue keeps in Latin letters in every language. */
const PRODUCT_NAMES = ['Messenger', 'Markdown', 'MCP']

/** Web terms the catalogue keeps in Latin letters in the Add connector dialog. */
const WEB_TERMS = ['HTTPS', 'URL']

/** Labels that must not wrap past two lines (tabs, menu items, headers). */
const LABELS = '[role="menuitem"], [role="tab"], [role="radio"], th, [role="columnheader"]'

async function expectReads(
  page: Page,
  locale: string,
  allow: (string | RegExp)[],
  where: string,
  scope?: string
): Promise<void> {
  await page.waitForLoadState('networkidle')
  const found = await adminLeftovers(page, locale, { allow, scope })
  expect(found, `${locale} ${where}`).toEqual([])
  await expectNoSidewaysScroll(page)
  for (const { text, lines } of await lineCounts(page, LABELS)) {
    expect(lines, `${locale} ${where}: "${text}" wraps`).toBeLessThanOrEqual(2)
  }
}

/** A connector of this run's own, with one read tool and one write tool. */
async function seedConnector(marker: string): Promise<{ id: string; uuid: string; name: string }> {
  // Names and slugs are unique; the marker's end is what differs between
  // runs and languages.
  const name = `Tools ${marker.slice(-24)}`
  const slug = `t${marker}`.replace(/[^a-z0-9]/gi, '').slice(-20)
  const tools = [
    {
      name: `lookup_${marker}`,
      description: 'Look up a record',
      annotations: { readOnlyHint: true },
      firstSeenAt: new Date().toISOString(),
    },
    {
      name: `remove_${marker}`,
      description: 'Remove a record',
      annotations: { readOnlyHint: false, destructiveHint: true },
      firstSeenAt: new Date().toISOString(),
    },
  ]
  const [row] = await supportDb()`
    INSERT INTO connectors (id, name, slug, url, auth_mode, status, tools, assignments)
    VALUES (gen_random_uuid(), ${name}, ${slug}, ${'https://mcp.example.com/' + marker}, 'none', 'connected',
      ${supportDb().json(tools)}, ${supportDb().json({ agent: false, copilot: true })})
    RETURNING id`
  const uuid = row.id as string
  return { id: fromUuid('connector', uuid), uuid, name }
}

test.describe('the AI pages in the teammate language', () => {
  for (const locale of LOCALES) {
    test(
      `LANG-ADMIN-AUTOMATION-1-${locale} Setup and Training's sources and guidance read in ${locale}`,
      { tag: '@core' },
      async ({ browser, newTeammate }) => {
        test.setTimeout(120_000)
        const words = catalogue(locale)
        const workspace = await workspaceName()
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        const allow = [workspace, mate.name, mate.email, ...PRODUCT_NAMES]
        try {
          await openAdminIn(page, '/admin/settings/ai/setup', locale)
          await expect(
            page.getByText(words['automation.agent.voice.tone.warm.label'], { exact: true })
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'setup')
          await snap(page, `automation-${locale}-setup`)

          await openAdminIn(page, '/admin/settings/ai/training', locale)
          await expect(
            page
              .locator('#sources')
              .getByText(words['automation.knowledge.source.helpCenter.label'], { exact: true })
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'training sources', '#sources')
          await expectReads(page, locale, allow, 'training guidance', '#guidance')
          await snap(page, `automation-${locale}-training`)
        } finally {
          await context.close()
        }
      }
    )

    test(
      `LANG-ADMIN-AUTOMATION-2-${locale} a skill is added, read and deleted in ${locale}`,
      { tag: '@core' },
      async ({ browser, newTeammate, marker }) => {
        test.setTimeout(120_000)
        const words = catalogue(locale)
        const workspace = await workspaceName()
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        const skillName = `Refunds ${marker}`
        const allow = [workspace, mate.name, mate.email, ...PRODUCT_NAMES]
        try {
          await openAdminIn(page, '/admin/settings/ai/skills', locale)
          const create = page.getByRole('button', { name: words['automation.skills.add'] }).first()
          await expect(create).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'skills')
          await snap(page, `automation-${locale}-skills`)

          await create.click()
          const dialog = page.getByRole('dialog').first()
          await expect(
            dialog.getByText(words['automation.skills.editor.new'], { exact: true })
          ).toBeVisible({ timeout: 15_000 })
          // Saving an empty form words what to fix in the page language.
          await dialog
            .getByRole('button', { name: words['admin.automation.skills.createSkill'] })
            .click()
          await expect(
            dialog.getByText(
              words['admin.automation.skills.nameInvalid'].replace('{max, number}', '80')
            )
          ).toBeVisible()
          await expectReads(page, locale, allow, 'skill editor', '[role="dialog"]')
          await snap(page, `automation-${locale}-skill-editor`)

          await dialog
            .getByLabel(words['admin.automation.skills.name'], { exact: true })
            .fill(skillName)
          await dialog
            .getByLabel(words['admin.automation.skills.whenToUse'], { exact: true })
            .fill(`When someone asks about refunds ${marker}`)
          await dialog
            .getByLabel(words['admin.automation.skills.instructions'], { exact: true })
            .fill('Explain the refund policy.')
          await dialog
            .getByRole('button', { name: words['admin.automation.skills.createSkill'] })
            .click()
          await expect(page.getByText(words['admin.automation.skills.skillAdded'])).toBeVisible({
            timeout: 15_000,
          })
          await expect(dialog).toBeHidden()
          await expect(page.getByText(skillName, { exact: true })).toBeVisible()
          await expectReads(page, locale, allow, 'skills with a skill')

          // A second skill with the same name: the server refuses it by code,
          // and the editor words the refusal in the page language.
          await create.click()
          const again = page.getByRole('dialog').first()
          await again
            .getByLabel(words['admin.automation.skills.name'], { exact: true })
            .fill(skillName)
          await again
            .getByLabel(words['admin.automation.skills.whenToUse'], { exact: true })
            .fill('Duplicate')
          await again
            .getByLabel(words['admin.automation.skills.instructions'], { exact: true })
            .fill('Duplicate.')
          await again
            .getByRole('button', { name: words['admin.automation.skills.createSkill'] })
            .click()
          await expect(
            again.getByText(words['admin.shell.errorNotice.code.skillDuplicateName'])
          ).toBeVisible({ timeout: 15_000 })
          await page.keyboard.press('Escape')
          await expect(again).toBeHidden()

          // Delete it again, through its own row's editor and the
          // confirmation (other languages' runs list their skills too).
          await page
            .locator('[data-slot="setting-row"]')
            .filter({ hasText: skillName })
            .getByRole('button', { name: words['automation.skills.edit'] })
            .click()
          await page
            .getByRole('dialog')
            .getByRole('button', { name: words['admin.automation.skills.deleteSkill'] })
            .click()
          const confirm = page.getByRole('alertdialog').first()
          await expect(
            confirm.getByText(words['admin.automation.skills.deleteDescription'])
          ).toBeVisible()
          await expectReads(page, locale, allow, 'delete skill', '[role="alertdialog"]')
          await snap(page, `automation-${locale}-skill-delete`)
          await confirm
            .getByRole('button', { name: words['admin.automation.skills.deleteSkill'] })
            .click()
          await expect(page.getByText(skillName, { exact: true })).toBeHidden({ timeout: 15_000 })
        } finally {
          await supportDb()`DELETE FROM agent_skills WHERE name = ${skillName}`
          await context.close()
        }
      }
    )

    test(
      `LANG-ADMIN-AUTOMATION-3-${locale} the connectors list, a connector and its tool permissions read in ${locale}`,
      { tag: '@core' },
      async ({ browser, newTeammate, marker }) => {
        test.setTimeout(120_000)
        const words = catalogue(locale)
        const connector = await seedConnector(marker)
        const workspace = await workspaceName()
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        const allow = [workspace, mate.name, mate.email, connector.name, ...PRODUCT_NAMES]
        try {
          await openAdminIn(page, '/admin/settings/ai/actions', locale)
          await expect(page.getByText(connector.name)).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'connectors')
          await snap(page, `automation-${locale}-connectors`)

          // The Add connector dialog words its own checks, and the server's
          // refusal of an address it cannot resolve, in the page language.
          await page
            .getByRole('button', { name: words['automation.actions.newServer'] })
            .first()
            .click()
          const add = page.getByRole('dialog').first()
          const connect = add.getByRole('button', {
            name: words['automation.connectors.add.submit'],
          })
          await connect.click()
          await expect(
            add.getByText(
              words['admin.automation.addConnector.nameInvalid'].replace('{max, number}', '80')
            )
          ).toBeVisible({ timeout: 15_000 })
          const urlField = add.getByLabel(words['automation.connectors.fields.url'], {
            exact: true,
          })
          await add
            .getByLabel(words['automation.connectors.fields.name'], { exact: true })
            .fill(`Docs ${marker}`)
          await urlField.fill(`http://${marker}.invalid/mcp`)
          await connect.click()
          await expect(
            add.getByText(words['admin.automation.addConnector.urlInvalid'], { exact: true })
          ).toBeVisible()
          await urlField.fill(`https://${marker}.invalid/mcp`)
          await connect.click()
          await expect(
            add.getByText(words['admin.shell.errorNotice.code.connectorUrlUnresolved'])
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(
            page,
            locale,
            [...allow, ...WEB_TERMS],
            'add connector',
            '[role="dialog"]'
          )
          await snap(page, `automation-${locale}-add-connector-refusal`)
          await page.keyboard.press('Escape')
          await expect(add).toBeHidden()

          await page.getByText(connector.name).click()
          await expect(
            page.getByText(words['admin.automation.connector.toolPermissions'], { exact: true })
          ).toBeVisible({ timeout: 20_000 })
          await expect(
            page.getByText(words['admin.automation.connector.destructive'], { exact: true })
          ).toBeVisible()
          await expectReads(page, locale, allow, 'connector')
          await snap(page, `automation-${locale}-connector`)

          // Setting a write tool's permission saves it.
          const remove = page.getByRole('radiogroup', { name: `remove_${marker}` })
          await remove
            .getByRole('radio', { name: words['admin.automation.policyDial.allow'] })
            .click()
          await expect
            .poll(
              async () => {
                const [row] = await supportDb()`
                  SELECT tool_policies FROM connectors WHERE id = ${connector.uuid}`
                return (row.tool_policies as { tools: Record<string, string> }).tools[
                  `remove_${marker}`
                ]
              },
              { timeout: 15_000 }
            )
            .toBe('always')

          await page
            .getByRole('button', { name: words['admin.automation.connector.disconnect'] })
            .click()
          const confirm = page.getByRole('alertdialog').first()
          await expect(
            confirm.getByText(words['admin.automation.connector.disconnectDescription'])
          ).toBeVisible()
          await expectReads(page, locale, allow, 'disconnect', '[role="alertdialog"]')
          await snap(page, `automation-${locale}-connector-disconnect`)
          await page.keyboard.press('Escape')
        } finally {
          await supportDb()`DELETE FROM connectors WHERE id = ${connector.uuid}`
          await context.close()
        }
      }
    )
  }

  test(
    'LANG-ADMIN-AUTOMATION-4 an English teammate sees the AI pages as before',
    { tag: '@core' },
    async ({ browser, newTeammate }) => {
      test.setTimeout(60_000)
      const { context, page } = await adminPage(browser, newTeammate, { chosen: 'en' })
      try {
        await page.goto('/admin/settings/ai/actions')
        await expect(page.getByRole('button', { name: 'New MCP server' }).first()).toBeVisible({
          timeout: 20_000,
        })
        await page.goto('/admin/settings/ai/skills')
        await expect(page.getByRole('button', { name: 'New skill' }).first()).toBeVisible({
          timeout: 20_000,
        })
        await expect(page.locator('html')).toHaveAttribute('lang', 'en')
      } finally {
        await context.close()
      }
    }
  )
})

test.describe('the workflows list in the teammate language', () => {
  for (const locale of LOCALES) {
    test(
      `LANG-ADMIN-AUTOMATION-5-${locale} the workflows list, its filters, templates, run history and delete confirmation read in ${locale}`,
      { tag: '@core' },
      async ({ browser, newTeammate, marker }) => {
        test.setTimeout(120_000)
        const words = catalogue(locale)
        const name = `Language workflow ${marker}`
        // A draft background workflow never runs; it only fills a list row.
        const id = await createWorkflow({
          name,
          class: 'background',
          triggerType: 'conversation.created',
          live: false,
          graph: {
            nodes: [
              { id: 'trigger', type: 'trigger' },
              {
                id: 'scope',
                type: 'condition',
                condition: { field: 'message.body', op: 'contains', value: marker },
              },
              { id: 'act', type: 'action', action: { type: 'set_priority', priority: 'high' } },
            ],
            edges: [
              { from: 'trigger', to: 'scope' },
              { from: 'scope', to: 'act' },
            ],
          },
        })
        const workspace = await workspaceName()
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        const allow = [workspace, mate.name, mate.email, 'VIP', ...PRODUCT_NAMES]
        try {
          await openAdminIn(page, '/admin/settings/workflows', locale)
          const row = page
            .locator('[data-workflow-row]')
            .filter({ has: page.getByRole('button', { name, exact: true }) })
          await expect(row).toBeVisible({ timeout: 20_000 })
          // The row names its trigger, its steps and its status in the language.
          await expect(row).toContainText(
            words['admin.automation.graph.trigger.conversationCreated']
          )
          await expect(row).toContainText(words['admin.automation.graph.field.messageBody'])
          await expect(row).toContainText(words['admin.automation.graph.action.setPriority'])
          await expect(row).toContainText(words['admin.automation.workflows.draft'])
          await expect(
            page.getByText(words['admin.automation.abandonedJourneys.title'], { exact: true })
          ).toBeVisible()
          await expectReads(page, locale, allow, 'workflows')
          await snap(page, `automation-${locale}-workflows`)

          // Status is visible on the page. Type is in the filter popover.
          await expect(
            page.getByRole('group', { name: words['admin.automation.workflowFilters.status'] })
          ).toBeVisible()
          await page
            .getByRole('button', {
              name: words['admin.automation.workflows.editor.filter'],
              exact: true,
            })
            .first()
            .click()
          await expect(
            page
              .getByRole('dialog')
              .getByText(words['admin.automation.workflowFilters.type'], { exact: true })
          ).toBeVisible({ timeout: 10_000 })
          await expectReads(page, locale, allow, 'workflow filters')
          await page.keyboard.press('Escape')

          // The template gallery.
          await page
            .getByRole('button', { name: words['automation.workflows.new'] })
            .first()
            .click()
          await page
            .getByRole('menuitem', { name: words['automation.workflows.fromTemplate'] })
            .click()
          const gallery = page.getByRole('dialog').first()
          await expect(
            gallery.getByText(words['admin.automation.templates.frontDoorTriageBot.title'], {
              exact: true,
            })
          ).toBeVisible({ timeout: 15_000 })
          await expectReads(page, locale, allow, 'template gallery', '[role="dialog"]')
          // Long translated labels wrap inside the button, even for the last row.
          const overflowing = await gallery
            .locator('button[data-template]')
            .evaluateAll((cards) =>
              cards
                .filter((card) => card.scrollWidth > card.clientWidth + 1)
                .map((card) => card.textContent)
            )
          expect(overflowing, `${locale} text past template card`).toEqual([])
          await snap(page, `automation-${locale}-template-gallery`)
          const route = gallery.getByRole('button', {
            name: new RegExp(words['admin.automation.workflows.editor.byChannel']),
          })
          await route.click()
          await expect(gallery).toContainText(
            words['admin.automation.templates.routeByChannel.then']
          )
          await expectReads(page, locale, allow, 'template preview', '[role="dialog"]')
          await gallery
            .getByRole('button', { name: words['admin.automation.templates.previewBack'] })
            .click()
          await expect(route).toBeFocused()
          await page.keyboard.press('Escape')
          await expect(gallery).toBeHidden()

          // Run history, from the row's menu.
          await row
            .getByRole('button', {
              name: words['admin.shell.settingsList.actionsFor'].replace('{name}', name),
              exact: true,
            })
            .click()
          await page
            .getByRole('menuitem', { name: words['admin.automation.workflows.viewRuns'] })
            .click()
          const sheet = page.getByRole('dialog').first()
          await expect(
            sheet.getByText(words['admin.automation.runs.noRunsYet'], { exact: true })
          ).toBeVisible({ timeout: 15_000 })
          await expectReads(page, locale, [...allow, name], 'run history', '[role="dialog"]')
          await snap(page, `automation-${locale}-run-history`)
          await page.keyboard.press('Escape')
          await expect(sheet).toBeHidden()

          // Delete, through the confirmation.
          await row
            .getByRole('button', {
              name: words['admin.shell.settingsList.actionsFor'].replace('{name}', name),
              exact: true,
            })
            .click()
          await page
            .getByRole('menuitem', { name: words['admin.automation.workflows.delete'] })
            .click()
          const confirm = page.getByRole('alertdialog').first()
          await expect(
            confirm.getByRole('button', {
              name: words['admin.automation.workflows.deleteWorkflowConfirm'],
            })
          ).toBeVisible()
          await expectReads(
            page,
            locale,
            [...allow, name],
            'delete workflow',
            '[role="alertdialog"]'
          )
          await snap(page, `automation-${locale}-workflow-delete`)
          await confirm
            .getByRole('button', {
              name: words['admin.automation.workflows.deleteWorkflowConfirm'],
            })
            .click()
          await expect(row).toBeHidden({ timeout: 15_000 })
        } finally {
          try {
            deleteWorkflow(id)
          } catch {
            // Already deleted through the page.
          }
          await context.close()
        }
      }
    )
  }
})
