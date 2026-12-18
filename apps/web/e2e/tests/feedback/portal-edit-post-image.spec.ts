import { test, expect } from '../../support/fixtures'
import { supportDb } from '../../support/db'
import { waitForHydration } from '../../utils/helpers'
import { createBoard, portalCustomer, postPath, seedPost } from '../../product/feedback-portal'
import { landscapePng, pasteImageOn } from '../../utils/conversation-images'

test(
  'An author can finish uploading a screenshot before saving a post edit',
  { tag: '@nightly' },
  async ({ browser, marker }) => {
    const board = await createBoard(marker)
    const customer = await portalCustomer(browser, marker)
    const { page } = customer
    try {
      const post = await seedPost(board, {
        title: marker + ' my idea',
        content: 'First draft',
        authorPrincipalUuid: customer.principalUuid,
      })
      await page.goto(postPath(post))
      const actions = page.getByRole('button', { name: 'Post actions' })
      await waitForHydration(actions)
      await actions.click()
      await page.getByRole('menuitem', { name: 'Edit', exact: true }).click()
      const title = page.getByRole('textbox', { name: 'Post title' })
      await expect(title).toHaveValue(post.title)
      const editor = title.locator('..').locator('.ProseMirror[contenteditable="true"]')
      const save = page.getByRole('button', { name: 'Save', exact: true })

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
      await expect(title).toBeHidden()
      const rows = await supportDb()`SELECT content_json FROM posts WHERE id = ${post.uuid}`
      expect(rows).toHaveLength(1)
      const saved = JSON.stringify(rows[0].content_json)
      expect(saved).toContain(caption)
      expect(saved).toContain(src)
    } finally {
      await customer.context.close()
    }
  }
)
