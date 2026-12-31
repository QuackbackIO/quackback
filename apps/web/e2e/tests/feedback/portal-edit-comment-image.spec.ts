import { test, expect } from '../../support/fixtures'
import { supportDb } from '../../support/db'
import { waitForHydration } from '../../utils/helpers'
import {
  createBoard,
  portalCustomer,
  postPath,
  seedComment,
  seedPost,
} from '../../product/feedback-portal'
import { landscapePng, pasteImageOn } from '../../utils/conversation-images'

test(
  'A comment edit waits for its pasted screenshot and keeps the previous version',
  { tag: '@nightly' },
  async ({ browser, marker }) => {
    const board = await createBoard(marker)
    const customer = await portalCustomer(browser, marker)
    const { page } = customer
    try {
      const post = await seedPost(board, { title: marker + ' comment edit' })
      const first = 'Original wording'
      const comment = await seedComment(post, {
        content: first,
        principalUuid: customer.principalUuid,
      })
      await page.goto(postPath(post))
      const thread = page.locator(`[id="comment-${comment.id}"]`)
      const edit = thread.getByRole('button', { name: 'Edit', exact: true }).first()
      await waitForHydration(edit)
      await edit.click()
      const editor = thread
        .getByTestId('edit-comment-editor')
        .locator('.ProseMirror[contenteditable="true"]')
      await expect(editor).toContainText(first)
      const save = thread.getByRole('button', { name: 'Save', exact: true })

      const caption = 'The example in the screenshot'
      await editor.click()
      await editor.press('ControlOrMeta+a')
      await editor.pressSequentially(caption)
      await expect(save).toBeEnabled()

      const release = Promise.withResolvers<void>()
      let uploading = false
      await page.route('**/api/portal/upload', async (route) => {
        uploading = true
        await release.promise
        await route.continue()
      })
      try {
        await pasteImageOn(editor, landscapePng())
        await expect.poll(() => uploading).toBe(true)
        await expect(save).toBeDisabled()
        await editor.press('Control+Enter')
      } finally {
        release.resolve()
      }

      const image = editor.locator('img[src*="/api/storage/"]')
      await expect(image).toHaveCount(1)
      const src = await image.getAttribute('src')
      await save.click()
      await expect(thread.getByTestId('edit-comment-editor')).toHaveCount(0)
      const rows =
        await supportDb()`SELECT content_json FROM post_comments WHERE id = ${comment.uuid}`
      expect(rows).toHaveLength(1)
      const saved = JSON.stringify(rows[0].content_json)
      expect(saved).toContain(caption)
      expect(saved).toContain(src)
      const edits =
        await supportDb()`SELECT previous_content FROM post_comment_edit_history WHERE comment_id = ${comment.uuid}`
      expect(edits.map((row) => row.previous_content)).toEqual([first])
    } finally {
      await customer.context.close()
    }
  }
)
