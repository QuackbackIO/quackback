/**
 * Quackback AI in the teammate's language (area LANG-ADMIN-AI), Languages
 * plan phase 4, area A12.
 *
 * LANG-ADMIN-AI-1: Training's knowledge libraries (documents, websites and
 * Q&A) read in German, Arabic (right to left) and Traditional Chinese, with
 * their New Q&A and Add website dialogs: no English from the catalogue, no raw
 * message ids, no unfilled placeholders and, in Arabic and Chinese, no stray
 * Latin words; the page carries the teammate's lang and dir and never
 * scrolls sideways. Adding a Q&A still works, and its question (the
 * workspace's words) keeps its own direction. A file named .pdf that is not
 * a PDF is refused by the server, and the row says why in the language (the
 * server sends a code, the admin words it), with no Retry.
 *
 * LANG-ADMIN-AI-2: Setup, Training's guidance, Skills and the AI activity in
 * Analytics read in the same languages.
 *
 * Set E2E_GALLERY_DIR to save a screenshot of each page and dialog.
 */
import type { Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { supportDb } from '../../support/db'
import { catalogue, snap } from '../../support/languages'
import { workspaceName } from '../../support/languages-people'
import {
  adminLeftovers,
  adminPage,
  expectNoSidewaysScroll,
  lineCounts,
  openAdminIn,
} from '../../support/languages-admin'

const LOCALES = ['de', 'ar', 'zh-tw'] as const

/** Product and format names the catalogue keeps in Latin letters in every language. */
const PRODUCT_NAMES = ['Messenger', 'Markdown', 'MCP', 'PDF', 'Word', 'URL', 'HTTPS']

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

test.describe('Quackback AI in the teammate language', () => {
  for (const locale of LOCALES) {
    test(
      `LANG-ADMIN-AI-1-${locale} Training's documents, websites and Q&A read in ${locale}; a Q&A is added and a false PDF is refused in words`,
      { tag: '@core' },
      async ({ browser, newTeammate, marker }) => {
        test.setTimeout(180_000)
        const w = catalogue(locale)
        const workspace = await workspaceName()
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        const question = `Where is the export button ${marker}?`
        const fakeFile = `notes-${marker}.pdf`
        const allow = [workspace, mate.name, mate.email, fakeFile, ...PRODUCT_NAMES]
        try {
          await openAdminIn(page, '/admin/settings/ai/training', locale)
          const documents = page.getByTestId('documents-view')
          await expect(documents).toBeVisible({ timeout: 30_000 })
          await expectReads(page, locale, allow, 'training libraries')
          await snap(page, `ai-${locale}-training-libraries`)

          // A file named .pdf that is not one: the server refuses it with a
          // code and the row says why in the language, with no Retry.
          await page.getByTestId('documents-file-input').setInputFiles({
            name: fakeFile,
            mimeType: 'application/pdf',
            buffer: Buffer.from(`plain text ${marker}`),
          })
          await expect(
            documents.getByText(w['automation.knowledge.documents.failure.unsupportedType'])
          ).toBeVisible({ timeout: 30_000 })
          await expect(
            documents.getByRole('button', { name: w['automation.knowledge.library.retry'] })
          ).toHaveCount(0)
          await expectReads(page, locale, allow, 'refused upload', '[data-testid="documents-view"]')
          await snap(page, `ai-${locale}-refused-upload`)

          // The Add website dialog.
          await page
            .locator('#websites')
            .getByRole('button', { name: w['automation.knowledge.websites.add'] })
            .first()
            .click()
          const siteDialog = page.getByRole('dialog')
          await expect(siteDialog).toBeVisible()
          await expectReads(page, locale, allow, 'add website dialog', '[role="dialog"]')
          await snap(page, `ai-${locale}-add-website`)
          await page.keyboard.press('Escape')
          await expect(siteDialog).toHaveCount(0)

          // A new Q&A, saved and listed with its question in its own direction.
          await page
            .locator('#qa')
            .getByRole('button', { name: w['automation.knowledge.snippets.new'] })
            .first()
            .click()
          const qaDialog = page.getByRole('dialog')
          await expect(qaDialog).toBeVisible()
          await expectReads(page, locale, allow, 'new Q&A dialog', '[role="dialog"]')
          await snap(page, `ai-${locale}-new-qa`)
          await qaDialog.getByLabel(w['automation.knowledge.snippets.question']).fill(question)
          await qaDialog
            .getByLabel(w['automation.knowledge.snippets.answer'])
            .fill(`Under Settings, then Export ${marker}.`)
          await qaDialog
            .getByRole('button', { name: w['automation.knowledge.library.save'] })
            .click()
          await expect(qaDialog).toHaveCount(0)
          const listed = page.locator('#qa').getByText(question)
          await expect(listed).toBeVisible()
          await expect(listed).toHaveAttribute('dir', 'auto')
          await expectReads(page, locale, [...allow, question], 'Q&A with a question', '#qa')
          await snap(page, `ai-${locale}-qa-listed`)
        } finally {
          await context.close()
          await supportDb()`DELETE FROM assistant_snippets WHERE title = ${question}`.catch(
            () => undefined
          )
        }
      }
    )

    test(`LANG-ADMIN-AI-2-${locale} Setup, guidance, Skills and the AI activity read in ${locale}`, async ({
      browser,
      newTeammate,
    }) => {
      test.setTimeout(150_000)
      const workspace = await workspaceName()
      const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
      const allow = [workspace, mate.name, mate.email, ...PRODUCT_NAMES]
      try {
        for (const [path, name, scope] of [
          ['/admin/settings/ai/setup', 'setup', undefined],
          ['/admin/settings/ai/training', 'guidance', '#guidance'],
          ['/admin/settings/ai/skills', 'skills', undefined],
          ['/admin/analytics?section=ai', 'activity', undefined],
        ] as const) {
          await openAdminIn(page, path, locale)
          if (scope) await expect(page.locator(scope)).toBeVisible({ timeout: 30_000 })
          await expectReads(page, locale, allow, name, scope)
          await snap(page, `ai-${locale}-${name}`)
        }
      } finally {
        await context.close()
      }
    })
  }
})
