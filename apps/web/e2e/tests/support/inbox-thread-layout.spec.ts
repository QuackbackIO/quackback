/**
 * Support inbox: the virtualized thread lays its rows out without overlap.
 *
 * The thread positions each row at the sum of the heights above it. A row that
 * is never measured keeps the 72px estimate, and every row below it is drawn
 * over its bubble. The "Jump to latest" pill scrolls smoothly, and a smooth
 * scroll only measures rows near its target, so the rows it mounts a little
 * further up stayed at the estimate until something resized them.
 */
import type { Page } from '@playwright/test'
import {
  test,
  expect,
  composer,
  detailsPanel,
  inboxUrl,
  listRows,
  openConversation,
  threadMessages,
} from '../../support/inbox'

test.use({ viewport: { width: 1920, height: 1080 } })

/** Rows whose drawn offset differs from the end of the row above them. */
async function misplacedRows(page: Page) {
  return page.evaluate(() => {
    const rows = [...document.querySelectorAll<HTMLElement>('[data-index]')]
      .filter((el) => el.style.transform.startsWith('translateY('))
      .map((el) => ({
        index: Number(el.dataset.index),
        start: Number(/translateY\(([\d.]+)px\)/.exec(el.style.transform)?.[1] ?? NaN),
        height: el.getBoundingClientRect().height,
      }))
      .sort((a, b) => a.index - b.index)
    const misplaced: string[] = []
    for (let i = 0; i + 1 < rows.length; i++) {
      const [row, next] = [rows[i], rows[i + 1]]
      if (next.index !== row.index + 1) continue
      if (Math.abs(row.start + row.height - next.start) > 1) {
        misplaced.push(
          `row ${next.index} at ${next.start}, row ${row.index} ends at ${row.start + row.height}`
        )
      }
    }
    return { mounted: rows.length, misplaced }
  })
}

test.describe('inbox thread layout', () => {
  test(
    'INB-97 rows mounted by "Jump to latest" are measured, so no bubble overlaps another',
    { tag: '@core' },
    async ({ teammate, seed, marker }) => {
      test.setTimeout(60_000)
      const { page } = await teammate()
      // Long messages, so a real row is far taller than the 72px estimate.
      const filler =
        'This message is long enough to wrap over several lines in the thread, so its row is much taller than the estimate the list starts from. '
      const messages = Array.from(
        { length: 30 },
        (_, i) =>
          `${marker} message ${String(i + 1).padStart(2, '0')}. ${filler.repeat(1 + (i % 3))}`
      )
      const convo = await seed({ messages })

      // Open on the oldest message, so the rows near the end are not mounted
      // (or measured) before the pill scrolls to them.
      await openConversation(page, convo.id, `${marker} message 01.`, { m: convo.messageIds[0] })
      const jump = page.getByRole('button', { name: /Jump to latest/ })
      await expect(jump).toBeVisible({ timeout: 15_000 })
      await jump.click()

      const last = threadMessages(page, `${marker} message 30.`)
      await expect(last).toBeInViewport({ timeout: 15_000 })
      await expect(jump).toBeHidden({ timeout: 15_000 })

      await expect(async () => {
        const layout = await misplacedRows(page)
        expect(layout.mounted).toBeGreaterThan(5)
        expect(layout.misplaced).toEqual([])
      }).toPass({ timeout: 5_000 })
      // Still pinned to the newest message after the re-measure.
      await expect(last).toBeInViewport()
    }
  )

  test(
    'INB-99 a short landscape viewport keeps the message, draft and details within reach',
    { tag: '@core' },
    async ({ teammate, seed, marker }) => {
      const { page } = await teammate()
      const question = `${marker} Can I still use my link?`
      const convo = await seed({
        messages: ['Hi, I need to send a link to a client.', 'I sent it yesterday.', question],
      })
      await page.setViewportSize({ width: 844, height: 390 })
      await page.goto(inboxUrl({ i: convo.id, q: marker }))

      const message = threadMessages(page, question)
      const editor = composer(page)
      await expect(message).toBeInViewport({ timeout: 15_000 })
      await expect(editor).toBeInViewport({ timeout: 15_000 })
      await page.getByRole('button', { name: 'Details', exact: true }).click()
      const details = page.getByRole('dialog', { name: 'Details' })
      const tags = details.getByText('Tags', { exact: true })
      await tags.scrollIntoViewIfNeeded()
      await expect(tags).toBeInViewport()
      await page.keyboard.press('Escape')
      await expect(details).toBeHidden()

      const draft = 'Your link is valid until Friday. You can open it on your phone or computer.'
      await editor.fill(draft)
      // Rotating the device must preserve a live draft and the visible thread.
      for (const viewport of [
        { width: 390, height: 844 },
        { width: 568, height: 320 },
      ]) {
        await page.setViewportSize(viewport)
        await expect(editor).toHaveText(draft)
        await expect(editor).toBeInViewport()
        await expect(message).toBeInViewport({ ratio: 0.5 })
        await expect(page.getByRole('button', { name: 'Send reply' })).toBeInViewport()
      }

      await page.setViewportSize({ width: 844, height: 390 })
      await page.getByRole('button', { name: 'Back to list' }).click()
      await expect(editor).toBeHidden()
      const row = listRows(page, convo.visitorName)
      await expect(row).toBeInViewport()
      await row.click()
      await expect(message).toBeInViewport()
    }
  )

  test(
    'INB-100 resizing a thread follows the latest message unless the reader has scrolled up',
    { tag: '@core' },
    async ({ teammate, seed, marker }) => {
      const { page } = await teammate()
      const first = 'I sent my client a gallery link on Tuesday.'
      const last = 'Can I extend it for another week?'
      const convo = await seed({ messages: [first, `${marker} It expires tomorrow.`, last] })

      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto(inboxUrl({ i: convo.id }))
      const latest = threadMessages(page, last)
      await expect(latest).toBeInViewport({ ratio: 1, timeout: 15_000 })
      const draft = 'I can extend your link.'
      await composer(page).fill(draft)

      // The inline details panel returns and the transcript gets shorter.
      await page.setViewportSize({ width: 1680, height: 400 })
      await expect(detailsPanel(page)).toBeVisible()
      await expect(composer(page)).toHaveText(draft)
      await expect(latest).toBeInViewport({ ratio: 0.9 })

      const oldest = threadMessages(page, first)
      await oldest.scrollIntoViewIfNeeded()
      await expect(oldest).toBeInViewport({ ratio: 0.9 })
      await expect(page.getByRole('button', { name: /Jump to latest/ })).toBeVisible()
      await page.setViewportSize({ width: 568, height: 320 })
      await expect(detailsPanel(page)).toBeHidden()
      await expect(oldest).toBeInViewport({ ratio: 0.5 })
      await expect(latest).not.toBeInViewport()
    }
  )
})
