/**
 * The workflow builder in the teammate's language (area
 * LANG-ADMIN-WORKFLOW-BUILDER), Languages plan phase 4, area A6: the top bar,
 * canvas, the trigger, condition and action inspectors, the add-step
 * palette and the version history read in German and Arabic (right to left) and
 * Simplified Chinese, with no English from the catalogue, no raw message ids,
 * no unfilled placeholders and, in Arabic and Chinese, no stray Latin words.
 * The key actions still work in another language: an edit is saved and the
 * workflow is set live. A German step card keeps its text inside the card.
 *
 * Set E2E_GALLERY_DIR to save a screenshot of each view.
 */
import { waitForHydration } from '../../utils/helpers'
import type { Page } from '@playwright/test'
import { toUuid } from '@quackback/ids'
import { test, expect } from '../../support/fixtures'
import { supportDb } from '../../support/db'
import { createWorkflow, deleteWorkflow, markerChain } from '../../support/automation'
import { catalogue, snap, sampleLocales } from '../../support/languages'
import { workspaceName } from '../../support/languages-people'
import {
  adminLeftovers,
  adminPage,
  expectNoSidewaysScroll,
  openAdminIn,
} from '../../support/languages-admin'

const LOCALES = sampleLocales('de', 'ar', 'zh-cn')

/** Format and product names the catalogue keeps in Latin letters (Webhook in the action names). */
const KEPT_NAMES = ['JSON', 'MCP', 'Messenger', 'Webhook']

async function expectReads(
  page: Page,
  locale: string,
  allow: (string | RegExp)[],
  where: string,
  scope?: string
): Promise<void> {
  const found = await adminLeftovers(page, locale, { allow, scope })
  expect(found, `${locale} ${where}`).toEqual([])
  await expectNoSidewaysScroll(page)
}

/**
 * Text in a canvas card that runs past the card's own edges, or that the card
 * cuts short (a truncated title or eyebrow hides the end of the words).
 */
async function overflowingCardText(page: Page): Promise<string[]> {
  return page.locator('.wf-card').evaluateAll((nodes) =>
    nodes.flatMap((node) => {
      const box = node.getBoundingClientRect()
      return [...node.querySelectorAll('span, div, strong, small')]
        .filter((el) => el.children.length === 0 && (el.textContent ?? '').trim())
        .filter((el) => {
          const own = el.getBoundingClientRect()
          const outside = own.right > box.right + 1 || own.left < box.left - 1
          return outside || el.scrollWidth > el.clientWidth + 1
        })
        .map((el) => el.textContent ?? '')
    })
  )
}

test.describe('the workflow builder in the teammate language', () => {
  for (const locale of LOCALES) {
    test(
      `LANG-ADMIN-WORKFLOW-BUILDER-1-${locale} the builder's views read in ${locale}, and an edit saves and goes live`,
      { tag: '@core' },
      async ({ browser, newTeammate, marker }) => {
        test.setTimeout(180_000)
        const words = catalogue(locale)
        const name = `Builder ${marker}`
        // Background, and its condition matches only this run's marker, so
        // setting it live never touches another test's conversations.
        const id = await createWorkflow({
          name,
          class: 'background',
          triggerType: 'conversation.created',
          live: false,
          graph: markerChain(marker, [
            { id: 'act', type: 'action', action: { type: 'set_priority', priority: 'high' } },
            { id: 'pause', type: 'wait', seconds: 3600 },
          ]),
        })
        const workspace = await workspaceName()
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        const allow = [workspace, mate.name, mate.email, name, marker, ...KEPT_NAMES]
        const card = (text: string) => page.locator('.wf-card').filter({ hasText: text })
        try {
          await openAdminIn(page, `/admin/settings/workflows/${id}`, locale)
          const setLive = page.getByRole('button', {
            name: words['admin.automation.workflows.setLive'],
          })
          await waitForHydration(setLive)
          const canvas = page.getByRole('region', {
            name: words['admin.automation.builder.editor.canvas'],
          })
          await expect(canvas.locator('.wf-card')).toHaveCount(4)
          await expect(canvas).toContainText(words['admin.automation.graph.priority.high'])
          const trigger = words['admin.automation.graph.trigger.conversationCreated']
          await expect(card(trigger)).toBeVisible()
          await expectReads(page, locale, allow, 'builder')
          expect(await overflowingCardText(page), `${locale} card text past its card`).toEqual([])
          await snap(page, `builder-${locale}-canvas`)

          // The trigger inspector.
          await card(trigger).click()
          await expect(
            page.getByRole('combobox', {
              name: words['admin.automation.builder.editor.when'],
            })
          ).toBeVisible()
          await expect(
            page
              .locator('summary')
              .filter({ hasText: words['admin.automation.builder.card.allChannels'] })
          ).toBeVisible()
          await page.locator('.wf-advanced > summary').click()
          await expect(
            page.getByText(words['admin.automation.builder.trigger.frequencyCapHint'])
          ).toBeVisible()
          await expectReads(page, locale, allow, 'trigger inspector')
          await snap(page, `builder-${locale}-trigger`)

          // The condition inspector.
          await card(words['admin.automation.builder.card.continueIf']).click()
          await expect(
            page.getByText(words['admin.automation.builder.inspector.continueWhen'], {
              exact: true,
            })
          ).toBeVisible()
          await expect(page.getByRole('textbox').filter({ visible: true }).last()).toHaveValue(
            marker
          )
          await expectReads(page, locale, allow, 'condition inspector')
          await snap(page, `builder-${locale}-condition`)

          // The add-step palette, from the "+" under the last step.
          await page
            .getByRole('button', { name: words['automation.builder.addStep'] })
            .last()
            .click()
          await expect(
            page.getByText(words['admin.automation.builder.palette.logic'], { exact: true })
          ).toBeVisible()
          await expectReads(page, locale, allow, 'palette')
          await snap(page, `builder-${locale}-palette`)

          // The action inspector: change the priority and wait for autosave.
          await card(words['admin.automation.graph.action.setPriority']).click()
          await expect(
            page.getByText(words['admin.automation.graph.action.setPriority']).last()
          ).toBeVisible()
          await expectReads(page, locale, allow, 'action inspector')
          await snap(page, `builder-${locale}-action`)
          await page
            .getByRole('combobox')
            .filter({ hasText: words['admin.automation.graph.priority.high'] })
            .click()
          await page
            .getByRole('option', { name: words['admin.automation.graph.priority.urgent'] })
            .click()
          await expect(
            page.getByRole('combobox').filter({
              hasText: words['admin.automation.graph.priority.urgent'],
            })
          ).toBeVisible()
          await expect
            .poll(
              async () => {
                const [row] =
                  await supportDb()`SELECT graph FROM workflows WHERE id = ${toUuid(id)}`
                const nodes = (
                  row.graph as { nodes: { id: string; action?: { priority?: string } }[] }
                ).nodes
                return nodes.find((node) => node.id === 'act')?.action?.priority
              },
              { timeout: 15_000 }
            )
            .toBe('urgent')

          // Set it live, once the bar says the edit is saved.
          await expect(
            page.getByText(words['admin.automation.builder.topBar.saved'], { exact: true })
          ).toBeVisible()
          await expect(setLive).toBeEnabled()
          await setLive.click()
          const confirmation = page.getByRole('alertdialog')
          await expect(confirmation.getByText(name, { exact: true })).toBeVisible()
          await expect(confirmation).toContainText(trigger)
          await expect(confirmation).toContainText(
            words['admin.automation.workflows.editor.liveHint']
          )
          await expect(confirmation).not.toContainText(
            words['admin.automation.graph.priority.urgent']
          )
          await confirmation
            .getByRole('button', { name: words['admin.automation.workflows.setLive'] })
            .click()
          await expect
            .poll(
              async () => {
                const [row] =
                  await supportDb()`SELECT status FROM workflows WHERE id = ${toUuid(id)}`
                return row.status
              },
              { timeout: 15_000 }
            )
            .toBe('live')
          await expect(
            page.getByRole('button', { name: words['admin.automation.workflows.pause'] })
          ).toBeVisible()

          // The version history.
          await page
            .getByRole('button', { name: words['admin.automation.builder.editor.options'] })
            .click()
          await page
            .getByRole('menuitem', { name: words['admin.automation.builder.history.title'] })
            .click()
          const sheet = page.getByRole('dialog').first()
          await expect(
            sheet.getByText(words['admin.automation.builder.history.title'], { exact: true })
          ).toBeVisible({ timeout: 15_000 })
          await expect(
            sheet.getByText(words['admin.automation.builder.history.summary'], { exact: true })
          ).toBeVisible({ timeout: 15_000 })
          await expectReads(page, locale, allow, 'version history', '[role="dialog"]')
          await snap(page, `builder-${locale}-history`)
          await page.keyboard.press('Escape')
          await expect(sheet).toBeHidden()
        } finally {
          deleteWorkflow(id)
          await context.close()
        }
      }
    )
  }

  test(
    'LANG-ADMIN-WORKFLOW-BUILDER-2 an English teammate sees the builder as before',
    { tag: '@core' },
    async ({ browser, newTeammate, marker }) => {
      test.setTimeout(90_000)
      const id = await createWorkflow({
        name: `Builder ${marker}`,
        class: 'background',
        triggerType: 'conversation.created',
        live: false,
        graph: markerChain(marker, [
          { id: 'act', type: 'action', action: { type: 'set_priority', priority: 'high' } },
        ]),
      })
      const { context, page } = await adminPage(browser, newTeammate, { chosen: 'en' })
      try {
        await page.goto(`/admin/settings/workflows/${id}`)
        await expect(page.getByRole('button', { name: 'Set live' })).toBeVisible({
          timeout: 20_000,
        })
        await expect(page.getByRole('region', { name: 'Workflow canvas' })).toBeVisible()
        await expect(page.getByText('Continue if…', { exact: true })).toBeVisible()
        await expect(page.getByText('Set priority', { exact: true })).toBeVisible()
        await expect(page.locator('html')).toHaveAttribute('lang', 'en')
      } finally {
        deleteWorkflow(id)
        await context.close()
      }
    }
  )
})
