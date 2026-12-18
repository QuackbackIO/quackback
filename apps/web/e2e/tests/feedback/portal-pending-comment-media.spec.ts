import { test, expect } from '../../support/fixtures'
import { supportDb } from '../../support/db'
import { waitForHydration } from '../../utils/helpers'
import {
  clickUntil,
  createBoard,
  portalCustomer,
  postPath,
  seedComment,
  seedPost,
} from '../../product/feedback-portal'
import { landscapePng, pasteImageOn } from '../../utils/conversation-images'

for (const kind of ['comment', 'reply']) {
  test(
    `A portal ${kind} includes the pasted screenshot even when the upload is slow`,
    { tag: '@nightly' },
    async ({ browser, marker }) => {
      const board = await createBoard(marker)
      const post = await seedPost(board, { title: marker + ' screenshots' })
      const customer = await portalCustomer(browser, marker)
      const { page } = customer
      try {
        const parent = await seedComment(post, {
          content: marker + ' parent',
          principalUuid: customer.principalUuid,
        })
        await page.goto(postPath(post))
        const scope =
          kind === 'reply' ? page.locator(`[id="comment-${parent.id}"]`) : page.locator('body')
        if (kind === 'reply') {
          const reply = scope.getByTestId('reply-button').first()
          await waitForHydration(reply)
          await reply.click()
        }
        const box = scope.getByTestId('comment-form-editor').first()
        const editor = box.locator('.ProseMirror[contenteditable="true"]')
        await clickUntil(box, async () => {
          await expect(editor).toBeVisible({ timeout: 1000 })
        })
        const send = scope
          .getByRole('button', {
            name: kind === 'reply' ? 'Reply' : 'Comment',
            exact: true,
          })
          .last()
        const text = marker + ' reproduction steps'
        await editor.fill(text)
        await expect(send).toBeEnabled()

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
          await expect(send).toBeDisabled()
          await editor.press('Control+Enter')
        } finally {
          release.resolve()
        }

        const image = editor.locator('img[src*="/api/storage/"]')
        await expect(image).toHaveCount(1)
        const src = await image.getAttribute('src')
        await send.click()
        const comments = () => supportDb()`SELECT parent_id, content_json FROM post_comments
          WHERE post_id = ${post.uuid} AND id <> ${parent.uuid}`
        await expect.poll(async () => (await comments()).length).toBe(1)
        const [saved] = await comments()
        expect(saved.parent_id).toBe(kind === 'reply' ? parent.uuid : null)
        const document = JSON.stringify(saved.content_json)
        expect(document).toContain(text)
        expect(document).toContain(src)
      } finally {
        await customer.context.close()
      }
    }
  )
}
