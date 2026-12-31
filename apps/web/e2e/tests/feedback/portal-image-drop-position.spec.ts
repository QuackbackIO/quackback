import { test, expect } from '../../support/fixtures'
import { supportDb } from '../../support/db'
import {
  clickUntil,
  createBoard,
  portalCustomer,
  postPath,
  seedPost,
} from '../../product/feedback-portal'
import { holdPortalImageUpload, landscapePng } from '../../utils/conversation-images'

test(
  'Shortening a comment during a slow drop keeps the screenshot at the end',
  { tag: '@nightly' },
  async ({ browser, marker }) => {
    const board = await createBoard(marker)
    const post = await seedPost(board, { title: marker + ' drag a screenshot' })
    const customer = await portalCustomer(browser, marker)
    const { page } = customer
    const png = landscapePng()
    const upload = await holdPortalImageUpload(page, png)
    try {
      await page.goto(postPath(post))
      const box = page.getByTestId('comment-form-editor').first()
      const editor = box.locator('.ProseMirror[contenteditable="true"]')
      await clickUntil(box, async () => {
        await expect(editor).toBeVisible({ timeout: 1000 })
      })
      const prefix = 'Extra '
      const caption = 'Sample notes'
      await editor.fill(prefix + caption)
      await editor.press('End')
      // Drop at the end of the text, then remove the prefix before the upload returns.
      await editor.evaluate((el, b64) => {
        const dataTransfer = new DataTransfer()
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
        dataTransfer.items.add(new File([bytes], 'sample.png', { type: 'image/png' }))
        const caret = el.ownerDocument.getSelection()!.getRangeAt(0).getBoundingClientRect()
        el.dispatchEvent(
          new DragEvent('drop', {
            bubbles: true,
            cancelable: true,
            dataTransfer,
            clientX: Math.ceil(caret.left),
            clientY: caret.top + caret.height / 2,
          })
        )
      }, png.toString('base64'))
      await expect.poll(upload.started).toBe(true)
      // ProseMirror can restore the old selection just after focus. Retry Home
      // until the caret stays at the start.
      await expect(async () => {
        await editor.press('Home')
        await page.waitForTimeout(100)
        expect(await page.evaluate(() => document.getSelection()!.anchorOffset)).toBe(0)
      }).toPass({ timeout: 10_000 })
      for (let i = 0; i < prefix.length; i++) await editor.press('Delete')
      await expect(editor).toHaveText(caption)
      const image = editor.locator('img[src*="/api/storage/"]')
      await expect(image).toHaveCount(0)
      upload.release()

      await expect(image).toHaveCount(1)
      const src = (await image.getAttribute('src')) ?? ''
      expect(src).toContain('/api/storage/')
      await page.getByRole('button', { name: 'Comment', exact: true }).last().click()
      const read = () =>
        supportDb()`SELECT content_json FROM post_comments WHERE post_id=${post.uuid}`
      await expect.poll(async () => (await read()).length).toBe(1)
      const [row] = await read()
      const saved = JSON.stringify(row.content_json)
      expect(saved).toContain(caption)
      expect(saved).toContain(src)
      expect(saved.indexOf(src)).toBeGreaterThan(saved.indexOf(caption))
    } finally {
      upload.release()
      await customer.context.close()
    }
  }
)
