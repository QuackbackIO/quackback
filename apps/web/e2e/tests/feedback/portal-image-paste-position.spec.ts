import { test, expect } from '../../support/fixtures'
import { supportDb } from '../../support/db'
import {
  clickUntil,
  createBoard,
  portalCustomer,
  postPath,
  seedPost,
} from '../../product/feedback-portal'
import { landscapePng, pasteImageOn } from '../../utils/conversation-images'

test(
  'A slow image paste leaves text selected after the paste intact',
  { tag: '@nightly' },
  async ({ browser, marker }) => {
    const board = await createBoard(marker)
    const post = await seedPost(board, { title: marker + ' image paste' })
    const customer = await portalCustomer(browser, marker)
    const { page } = customer
    const release = Promise.withResolvers<void>()
    try {
      await page.goto(postPath(post))
      const box = page.getByTestId('comment-form-editor').first()
      const editor = box.locator('.ProseMirror[contenteditable="true"]')
      await clickUntil(box, async () => {
        await expect(editor).toBeVisible({ timeout: 1000 })
      })
      const caption = marker + ' my reproduction steps'
      await editor.fill(caption)
      await editor.press('End')
      let uploading = false
      await page.route('**/api/portal/upload', async (route) => {
        uploading = true
        await release.promise
        await route.continue()
      })
      await pasteImageOn(editor, landscapePng())
      await expect.poll(() => uploading).toBe(true)

      // Selecting the caption to copy it must not turn it into the paste target.
      await editor.selectText()
      await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe(caption)
      release.resolve()
      const image = editor.locator('img[src*="/api/storage/"]')
      await expect(image).toHaveCount(1)
      await expect(editor).toContainText(caption)
      const src = (await image.getAttribute('src')) ?? ''
      expect(src).toContain('/api/storage/')
      await page.getByRole('button', { name: 'Comment', exact: true }).last().click()
      const read = () =>
        supportDb()`SELECT content_json FROM post_comments WHERE post_id = ${post.uuid}`
      await expect.poll(async () => (await read()).length).toBe(1)
      const [saved] = await read()
      const contents = JSON.stringify(saved.content_json)
      expect(contents).toContain(caption)
      expect(contents.indexOf(src)).toBeGreaterThan(contents.indexOf(caption))
    } finally {
      release.resolve()
      await customer.context.close()
    }
  }
)
