/**
 * The workflow builder's new steps in the teammate's language (area
 * LANG-ADMIN-WORKFLOW-BUILDER, steps): every message-like step, the reply
 * buttons, the rating request, the AI agent and a branch are inserted from the
 * palette, the way a teammate adds them, and the canvas and each
 * step's inspector read in German and Arabic (right to left) and Simplified
 * Chinese. What a new step starts with counts most here: an empty message and
 * a new branch's path names are worded in the teammate's language. Reply
 * buttons start as "Option N" in every language, since customers read them.
 *
 * In German the leftover scan only knows English that is in the catalogue, so
 * the German case also asks for the starting words by name. The top bar keeps
 * its controls on one line with setup issues showing, and in each
 * sampled language the actions stay readable (LANG-ADMIN-WORKFLOW-BUILDER-4).
 *
 * Set E2E_GALLERY_DIR to save a screenshot of each view.
 */
import { waitForHydration } from '../../utils/helpers'
import type { Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { createWorkflow, deleteWorkflow, markerChain } from '../../support/automation'
import { SAMPLE_LOCALES, catalogue, snap, sampleLocales } from '../../support/languages'
import { workspaceName } from '../../support/languages-people'
import {
  adminLeftovers,
  adminPage,
  expectNoSidewaysScroll,
  openAdminIn,
} from '../../support/languages-admin'

const LOCALES = sampleLocales('de', 'ar', 'zh-cn')

/** Format and product names the catalogue keeps in Latin letters. */
const KEPT_NAMES = ['JSON', 'MCP', 'Messenger', 'Webhook', 'CSAT']

/** A new reply button's label: customer-facing content, written by the workspace. */
const REPLY_BUTTON_LABEL = /“?Option \d”?/

/** The palette entries, linear steps first so the "+" under the last step stays on the main lane. */
const STEPS = [
  'admin.automation.graph.block.message',
  'admin.automation.graph.block.sendTicketForm',
  'admin.automation.graph.block.collectData',
  'admin.automation.graph.block.collectReply',
  'admin.automation.graph.block.requestCsat',
  'admin.automation.graph.block.replyButtons',
  'admin.automation.graph.block.letAssistantAnswer',
  'admin.automation.builder.palette.branch',
] as const

function finishSetup(page: Page, words: Record<string, string>) {
  const label = words['admin.automation.builder.editor.finish'].replace('{count}', '').trim()
  return page.getByRole('button', { name: label })
}

/**
 * The pills and labels of the top bar whose text a teammate cannot read whole:
 * text that wraps past one line, runs past the window, is cut short inside its
 * box, or sits in a box squeezed to nothing; and any item of the bar that
 * reaches past the bar's padding, where the page cuts it off.
 */
async function unreadableTopBarText(page: Page): Promise<string[]> {
  return page.locator('header').evaluateAll((headers) => {
    const header = headers.find((h) => h.querySelector('input[aria-label]'))
    if (!header) return ['no builder top bar']
    const lineHeight = (el: Element) => parseFloat(getComputedStyle(el).lineHeight) || 16
    const shown = (el: Element) => getComputedStyle(el).display !== 'none'
    const bar = header.getBoundingClientRect()
    const style = getComputedStyle(header)
    const start = bar.left + parseFloat(style.paddingLeft)
    const end = bar.right - parseFloat(style.paddingRight)
    const pastPadding = [...header.children]
      .filter((el) => shown(el) && el.getBoundingClientRect().width > 0)
      .filter((el) => {
        const own = el.getBoundingClientRect()
        return own.left < start - 1 || own.right > end + 1
      })
      .map((el) => `past the bar: ${(el.textContent ?? '').trim() || el.tagName}`)
    // Check every action. The hidden name mirror only sizes the input.
    const cut = [...header.querySelectorAll('button, span:not([aria-hidden="true"])')]
      .filter((el) => (el.textContent ?? '').trim() && shown(el) && el.getClientRects().length)
      .filter((el) => {
        const own = el.getBoundingClientRect()
        const squeezed = own.width < 4
        const outsideBar = own.right > window.innerWidth + 1 || own.left < -1
        const inner = el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1
        const lines = el.getClientRects().length > 1 || own.height > lineHeight(el) * 1.8 + 8
        return squeezed || outsideBar || inner || lines
      })
      .map((el) => (el.textContent ?? '').trim())
    return [...pastPadding, ...cut]
  })
}

test.describe('the workflow builder new steps in the teammate language', () => {
  for (const locale of LOCALES) {
    test(
      `LANG-ADMIN-WORKFLOW-BUILDER-3-${locale} new steps from the palette read in ${locale}`,
      { tag: '@core' },
      async ({ browser, newTeammate, marker }) => {
        test.setTimeout(240_000)
        const words = catalogue(locale)
        const name = `Steps ${marker}`
        const id = await createWorkflow({
          name,
          class: 'customer_facing',
          triggerType: 'conversation.created',
          live: false,
          graph: markerChain(marker, []),
        })
        const workspace = await workspaceName()
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        const allow = [
          workspace,
          mate.name,
          mate.email,
          name,
          marker,
          REPLY_BUTTON_LABEL,
          ...KEPT_NAMES,
        ]
        const expectReads = async (where: string) => {
          const found = await adminLeftovers(page, locale, { allow })
          expect(found, `${locale} ${where}`).toEqual([])
          await expectNoSidewaysScroll(page)
        }
        const searchBox = page.getByRole('textbox', {
          name: words['admin.automation.builder.palette.search'],
        })
        const palette = page.locator('div.flex-col').filter({ has: searchBox }).last()
        try {
          await openAdminIn(page, `/admin/settings/workflows/${id}`, locale)
          await waitForHydration(finishSetup(page, words))

          for (const key of STEPS) {
            await page
              .getByRole('button', { name: words['automation.builder.addStep'] })
              .last()
              .click()
            await expect(searchBox).toBeVisible()
            await palette.getByRole('button').filter({ hasText: words[key] }).first().click()
            await expect(searchBox).toBeHidden()
            await expectReads(`after inserting ${key}`)
            await snap(page, `builder-steps-${locale}-${key.split('.').pop()}`)
          }

          // Empty steps and the conditional and fallback paths should read
          // in the teammate's language, including in the setup warning.
          const message = page.locator('.wf-card').filter({
            has: page.getByText(words['admin.automation.graph.block.message'], { exact: true }),
          })
          await expect(message).toContainText(words['admin.automation.graph.issue.writeMessage'])
          const paths = page
            .locator('.wf-lanes')
            .filter({ has: page.locator('[data-otherwise="true"]') })
            .last()
            .locator(':scope > .wf-lane > .wf-path')
          await expect(paths).toHaveCount(2)
          await expect(paths.first()).toContainText(
            words['admin.automation.workflows.editor.configure']
          )
          await expect(paths.last()).toContainText(
            words['admin.automation.workflows.editor.otherwise']
          )
          await expect(page.getByText(/^(Empty message|Write the message)$/)).toHaveCount(0)
          await expect(page.getByText(/\bPath [12]\b/)).toHaveCount(0)
          // An unconfigured ticket form lacks a required ID and cannot be stored yet.
          await expect(page.locator('.wf-save-state')).toHaveText(
            words['admin.automation.builder.topBar.unsaved']
          )
          expect(await unreadableTopBarText(page), `${locale} top bar text off one line`).toEqual(
            []
          )
          await expect(finishSetup(page, words)).toBeInViewport({ ratio: 1 })
          await snap(page, `builder-steps-${locale}-topbar`)
        } finally {
          deleteWorkflow(id)
          await context.close()
        }
      }
    )
  }
})

/** Narrow and wide workspace widths, including a typical laptop beside the sidebar. */
const TOP_BAR_WIDTHS = [1280, 1366, 1478, 1536, 1638, 1738] as const

test.describe('the builder top bar in the sampled languages', () => {
  for (const width of TOP_BAR_WIDTHS)
    for (const locale of SAMPLE_LOCALES) {
      test(
        `LANG-ADMIN-WORKFLOW-BUILDER-4-${locale}-${width} the top bar's controls read whole at ${width}px with setup issues`,
        {
          tag:
            (locale === 'de' || locale === 'ru') && (width === 1280 || width === 1478)
              ? '@core'
              : '@nightly',
        },
        async ({ browser, newTeammate, marker }) => {
          test.setTimeout(90_000)
          const words = catalogue(locale)
          const id = await createWorkflow({
            name: `Top bar ${marker}`,
            class: 'customer_facing',
            triggerType: 'conversation.created',
            live: false,
            graph: markerChain(marker, []),
          })
          const { context, page } = await adminPage(browser, newTeammate, {
            chosen: locale,
            viewport: { width, height: 900 },
          })
          try {
            await openAdminIn(page, `/admin/settings/workflows/${id}`, locale)
            const finish = finishSetup(page, words)
            await waitForHydration(finish)
            // An empty message step should be saved as a draft with a setup issue.
            await page
              .getByRole('button', { name: words['automation.builder.addStep'] })
              .last()
              .click()
            const searchBox = page.getByRole('textbox', {
              name: words['admin.automation.builder.palette.search'],
            })
            await expect(searchBox).toBeVisible()
            const palette = page.locator('div.flex-col').filter({ has: searchBox }).last()
            await palette
              .getByRole('button')
              .filter({ hasText: words['admin.automation.graph.block.message'] })
              .first()
              .click()
            await expect(searchBox).toBeHidden()
            await expect(page.locator('.wf-save-state')).toHaveText(
              words['admin.automation.builder.topBar.saved']
            )
            const header = page.locator('header').filter({ has: page.locator('input[aria-label]') })
            await expect(
              header.getByText(words['admin.automation.workflows.draft'], { exact: true })
            ).toBeVisible()
            await expect(page.locator('.wf-canvas-foot')).toContainText(
              words['automation.workflows.customerFacing']
            )
            expect(await unreadableTopBarText(page), `${locale} top bar text cut`).toEqual([])
            await expect(finish).toBeInViewport({ ratio: 1 })
            await expect(
              header.getByRole('button', {
                name: words['admin.automation.builder.editor.test'],
                exact: true,
              })
            ).toBeInViewport({ ratio: 1 })
            await finish.click()
            await expect(page.locator('.wf-issue')).toContainText(
              words['admin.automation.builder.editor.fix']
            )
            await snap(page, `builder-topbar-${locale}-${width}`)
          } finally {
            deleteWorkflow(id)
            await context.close()
          }
        }
      )
    }
})
