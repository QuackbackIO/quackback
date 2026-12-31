import { test, expect } from '../../support/fixtures'
import { supportDb } from '../../support/db'
import {
  createBoard,
  portalCustomer,
  startPost,
  titleBox,
  typeDetails,
} from '../../product/feedback-portal'

test(
  'Submitting a feedback post with selected details preserves the whole document',
  { tag: '@core' },
  async ({ browser, marker }) => {
    const board = await createBoard(marker)
    const customer = await portalCustomer(browser, marker)
    const { page } = customer
    try {
      const title = marker + ' keyboard submit'
      const text = 'Keep these details exactly as written'
      await page.goto('/?board=' + board.slug)
      await startPost(page, title)
      await typeDetails(page, text)
      const details = page.locator('.ProseMirror[contenteditable="true"]').first()
      await expect(page.getByRole('button', { name: 'Post', exact: true })).toBeEnabled()
      await details.press('ControlOrMeta+a')
      // WebKit can include a final paragraph separator in a Select All selection.
      await expect
        .poll(() => page.evaluate(() => window.getSelection()?.toString().trimEnd()))
        .toBe(text)
      await details.press('ControlOrMeta+Enter')
      await expect(titleBox(page)).toHaveValue('')

      const rows = await supportDb()`SELECT content_json FROM posts
        WHERE board_id = ${board.uuid} AND title = ${title}`
      expect(rows).toHaveLength(1)
      expect(rows[0].content_json).toMatchObject({
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
      })
    } finally {
      await customer.context.close()
    }
  }
)
