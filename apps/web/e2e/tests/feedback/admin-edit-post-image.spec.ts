import { test, expect } from '../../support/fixtures'
import { supportDb } from '../../support/db'

import { personApi } from '../../support/server-fns'
import { makeBoard, makePost, openPost, uuid } from '../../product/feedback-admin'
import { landscapePng, pasteImageOn } from '../../utils/conversation-images'

test(
  'Saving an inbox post edit waits for its pasted screenshot',
  { tag: '@nightly' },
  async ({ playwright, asPerson, marker }) => {
    const api = await personApi(playwright, 'admin')
    const board = await makeBoard(api, marker)
    const post = await makePost(api, { boardId: board.id, title: marker + ' inbox idea' })
    await api.dispose()
    const page = await asPerson('admin')
    await openPost(page, post.id, post.title)
    const dialog = page.getByRole('dialog')
    const editor = dialog.locator('.ProseMirror[contenteditable="true"]').first()
    const save = dialog.getByRole('button', { name: 'Save changes', exact: true })

    const caption = 'The example in the screenshot'
    await editor.click()
    await editor.press('ControlOrMeta+a')
    await editor.pressSequentially(caption)
    await expect(save).toBeEnabled()

    const release = Promise.withResolvers<void>()
    let uploading = false
    await page.route('**/api/upload/image', async (route) => {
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
    await expect(dialog).toBeHidden()
    const rows = await supportDb()`SELECT content_json FROM posts WHERE id = ${uuid(post.id)}`
    expect(rows).toHaveLength(1)
    const saved = JSON.stringify(rows[0].content_json)
    expect(saved).toContain(caption)
    expect(saved).toContain(src)
  }
)
