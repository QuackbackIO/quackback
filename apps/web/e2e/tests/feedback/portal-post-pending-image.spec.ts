import { test, expect } from '../../support/fixtures'
import { supportDb } from '../../support/db'
import {
  createBoard,
  portalCustomer,
  startPost,
  titleBox,
  typeDetails,
} from '../../product/feedback-portal'
import { landscapePng, pasteImageOn } from '../../utils/conversation-images'

test(
  'A feedback post waits for its screenshot when submitted with Ctrl+Enter',
  { tag: '@nightly' },
  async ({ browser, marker }) => {
    const board = await createBoard(marker)
    const customer = await portalCustomer(browser, marker)
    const { page } = customer
    const release = Promise.withResolvers<void>()
    try {
      const title = marker + ' steps to reproduce'
      const caption = 'Here is what happened'
      await page.goto('/?board=' + board.slug)
      await startPost(page, title)
      await typeDetails(page, caption)
      const details = page.locator('.ProseMirror[contenteditable="true"]').first()
      const post = page.getByRole('button', { name: 'Post', exact: true })
      await expect(post).toBeEnabled()

      let waiting = false
      await page.route('**/api/portal/upload', async (route) => {
        waiting = true
        await release.promise
        await route.continue()
      })
      await pasteImageOn(details, landscapePng())
      await expect.poll(() => waiting).toBe(true)
      await expect(post).toBeDisabled()
      await titleBox(page).press('Control+Enter')
      release.resolve()

      const image = details.locator('img[src*="/api/storage/"]')
      await expect(image).toHaveCount(1)
      const src = await image.getAttribute('src')
      await post.click()
      await expect(titleBox(page)).toHaveValue('')
      const rows = await supportDb()`SELECT content_json FROM posts
        WHERE board_id = ${board.uuid} AND title = ${title}`
      expect(rows).toHaveLength(1)
      const saved = JSON.stringify(rows[0].content_json)
      expect(saved).toContain(caption)
      expect(saved).toContain(src)
    } finally {
      release.resolve()
      await customer.context.close()
    }
  }
)
