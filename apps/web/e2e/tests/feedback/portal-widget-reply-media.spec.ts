/** FBP-W-19 · Pasting an image into a reply to another reply in the widget. */
import { test, expect } from '../../support/fixtures'
import { supportDb } from '../../support/db'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { withSettings } from '../../support/isolated-settings'
import { openWidgetAt } from '../../support/languages'
import { createBoard, seedComment, seedPost } from '../../product/feedback-portal'
import { mintCustomer } from '../../support/widget-portal'
import { landscapePng, pasteImageOn } from '../../utils/conversation-images'

test(
  'FBP-W-19 a widget visitor can paste an image into a reply to another reply',
  { tag: ['@nightly', '@isolated'] },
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
        const { principalUuid } = await mintCustomer({ email: marker + '-seed@customers.example' })
        const root = await seedComment(post, { content: 'An original comment', principalUuid })
        const parent = await seedComment(post, {
          content: 'An existing reply',
          principalUuid,
          parentUuid: root.uuid,
        })
        const widget = await openWidgetAt(page, { postId: post.id })
        await expect(widget.getByText('An existing reply')).toBeVisible()
        await widget.getByRole('button', { name: 'Reply', exact: true }).nth(1).click()
        // Closed reply editors stay mounted. The first belongs to the root.
        const form = widget.getByTestId('widget-reply-editor').nth(1)
        const editor = form.locator('.ProseMirror')
        const text = marker + ' with screenshot'
        await editor.fill(text)
        await pasteImageOn(editor, landscapePng())
        const image = editor.locator('img[src*="/api/storage/"]')
        await expect(image).toHaveCount(1)
        const src = await image.getAttribute('src')
        await form.locator('..').getByRole('button', { name: 'Post', exact: true }).click()
        await expect(editor).not.toContainText(text)
        const rows = await supportDb()`SELECT content_json FROM post_comments
          WHERE post_id=${post.uuid} AND parent_id=${parent.uuid}`
        expect(rows).toHaveLength(1)
        const saved = JSON.stringify(rows[0].content_json)
        expect(saved).toContain(text)
        expect(saved).toContain(src)
      }
    )
  }
)
