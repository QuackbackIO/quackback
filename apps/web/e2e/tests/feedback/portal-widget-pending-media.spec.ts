import { test, expect } from '../../support/fixtures'
import { supportDb } from '../../support/db'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { withSettings } from '../../support/isolated-settings'
import { openWidgetAt } from '../../support/languages'
import { createBoard, seedComment, seedPost } from '../../product/feedback-portal'
import { mintCustomer } from '../../support/widget-portal'
import { landscapePng, pasteImageOn } from '../../utils/conversation-images'

for (const kind of ['comment', 'reply']) {
  test(
    `A widget ${kind} waits for a pasted image before it can be posted`,
    { tag: ['@isolated', '@nightly'] },
    async ({ page, marker }) => {
      test.skip(!ISOLATED, ISOLATED_SKIP)
      await withSettings(
        {
          widget_config: { enabled: true, 'tabs.feedback': true },
          portal_config: { 'features.allowAnonymous': true },
        },
        async () => {
          const board = await createBoard(marker)
          const post = await seedPost(board, { title: marker + ' screenshots' })
          const { principalUuid } = await mintCustomer({
            email: marker + '-seed@customers.example',
          })
          const parent = await seedComment(post, { content: 'Example', principalUuid })
          const widget = await openWidgetAt(page, { postId: post.id })
          if (kind === 'reply')
            await widget.getByRole('button', { name: 'Reply', exact: true }).click()

          const form = widget
            .getByTestId(kind === 'reply' ? 'widget-reply-editor' : 'widget-comment-form-editor')
            .first()
          const editor = form.locator('.ProseMirror')
          const send = form.locator('..').getByRole('button', { name: 'Post', exact: true })
          const caption = marker + ' with a picture'
          await editor.fill(caption)
          await expect(send).toBeEnabled()

          const first = Promise.withResolvers<void>()
          const second = Promise.withResolvers<void>()
          let uploads = 0
          const images = editor.locator('img[src*="/api/storage/"]')
          await page.route('**/api/widget/upload', async (route) => {
            await (++uploads === 1 ? first.promise : second.promise)
            await route.continue()
          })
          try {
            await pasteImageOn(editor, landscapePng())
            await expect.poll(() => uploads).toBe(1)
            await expect(send).toBeDisabled()
            await pasteImageOn(editor, landscapePng(40, 30), 'second.png')
            await expect.poll(() => uploads).toBe(2)
            first.resolve()
            await expect(images).toHaveCount(1)
            await expect(send).toBeDisabled()
            await editor.press('Control+Enter')
          } finally {
            first.resolve()
            second.resolve()
          }
          await expect(images).toHaveCount(2)
          const sources = await images.evaluateAll((nodes) =>
            nodes.map((node) => node.getAttribute('src'))
          )
          expect(new Set(sources).size).toBe(2)
          await send.click()
          await expect(editor).not.toContainText(caption)

          const rows = await supportDb()`SELECT parent_id, content_json FROM post_comments
            WHERE post_id = ${post.uuid} AND id <> ${parent.uuid}`
          expect(rows).toHaveLength(1)
          expect(rows[0].parent_id).toBe(kind === 'reply' ? parent.uuid : null)
          const saved = JSON.stringify(rows[0].content_json)
          expect(saved).toContain(caption)
          for (const src of sources) expect(saved).toContain(src)
        }
      )
    }
  )
}
