/**
 * What a visitor types reads in its own direction (area LANG-RTL, after
 * languages-rtl-walk.spec.ts).
 *
 * LANG-RTL-8: on an Arabic portal and in an Arabic widget, the new post's
 * title field is right to left while it shows its Arabic placeholder, and
 * left to right once an English title is typed; an English sentence typed
 * into its details keeps its end mark at its end and starts on the left.
 *
 * Languages plan, P4.2 (right to left): the portal and widget mirror like admin.
 */
import type { FrameLocator, Locator, Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { expectDocIn, openWidgetAt, snap, visitorContext, words } from '../../support/languages'
import { clickUntilVisible } from '../../support/tickets'
import { expectReadsInOrder, runWord } from '../../support/written-text'

const direction = (field: Locator) => field.evaluate((node) => getComputedStyle(node).direction)

/**
 * The title field reads with the page while empty and in its own direction
 * once typed; then an English sentence in the details reads in order.
 */
async function typeEnglish(
  where: string,
  scope: Page | FrameLocator,
  title: Locator,
  word: string
): Promise<void> {
  await expect(title, `${where} title field`).toBeVisible({ timeout: 20_000 })
  await expect.poll(() => direction(title), { message: `${where}: an empty title` }).toBe('rtl')
  await title.fill(`Dark mode ${word}?`)
  expect(await direction(title), `${where}: an English title`).toBe('ltr')

  const details = scope.locator('.tiptap[contenteditable="true"]').first()
  await expect(details, `${where} details`).toBeVisible({ timeout: 20_000 })
  const sentence = `Would pay extra ${word}.`
  await details.click()
  await details.pressSequentially(sentence)
  // In order, and starting on its own side (the left), like the title.
  await expectReadsInOrder(`${where} details`, details.getByText(sentence), sentence, {
    rtl: false,
  })
}

test.describe('what a visitor types reads in its own direction', () => {
  test(
    'LANG-RTL-8 in Arabic, an English title and details typed into a new post read left to right',
    { tag: '@core' },
    async ({ browser, marker }) => {
      const word = runWord(marker)
      const context = await visitorContext(browser, 'ar-SA')
      try {
        const page = await context.newPage()
        await page.goto('/')
        await expectDocIn(page, 'ar')
        const title = page.getByRole('textbox', {
          name: words('ar', 'portal.feedback.header.titleLabel'),
        })
        // The header is server rendered: focus opens it once it has hydrated.
        await clickUntilVisible(title, page.locator('.tiptap[contenteditable="true"]').first())
        await typeEnglish('portal', page, title, word)
        await snap(page, 'rtl-ar-portal-compose-english')

        const widget = await openWidgetAt(page, { view: 'feedback' })
        await expect(widget.locator('html')).toHaveAttribute('dir', 'rtl', { timeout: 20_000 })
        const widgetTitle = widget.getByRole('textbox', {
          name: words('ar', 'widget.home.input.label'),
        })
        // The widget opens its details once a title is typed.
        await widgetTitle.click({ timeout: 20_000 })
        await typeEnglish('widget', widget, widgetTitle, word)
        await snap(page, 'rtl-ar-widget-compose-english')
      } finally {
        await context.close()
      }
    }
  )
})
