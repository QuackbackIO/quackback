import { test, expect } from '../../support/fixtures'
import {
  createBoard,
  portalCustomer,
  postByTitle,
  startPost,
  titleBox,
  typeDetails,
} from '../../product/feedback-portal'

test(
  'A new post starts empty when the previous draft is still closing',
  { tag: '@core' },
  async ({ browser, marker }) => {
    const board = await createBoard(marker)
    const customer = await portalCustomer(browser, marker)
    const { page } = customer
    try {
      await page.goto('/?board=' + board.slug)
      await startPost(page, marker + ' first report')
      const discarded = 'Discard these steps'
      await typeDetails(page, discarded)
      const details = page.locator('.ProseMirror[contenteditable="true"]').first()
      await expect(details).toHaveText(discarded)

      // Start again immediately, before the exit animation finishes.
      const title = marker + ' second report'
      await details.press('Escape')
      await titleBox(page).fill(title)
      await expect(details).toHaveText('')

      const fresh = 'Use this workaround'
      await typeDetails(page, fresh)
      await page.getByRole('button', { name: 'Post', exact: true }).click()
      await expect(titleBox(page)).toHaveValue('')
      const saved = await postByTitle(board, title)
      expect(saved?.content).toContain(fresh)
      expect(saved?.content).not.toContain(discarded)
    } finally {
      await customer.context.close()
    }
  }
)
