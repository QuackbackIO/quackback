import { test, expect } from '../../support/fixtures'
import { supportDb } from '../../support/db'
import { personApi, serverFnId } from '../../support/server-fns'
import { makeBoard, openInbox, uuid } from '../../product/feedback-admin'
import { waitForHydration } from '../../utils/helpers'

for (const failFirst of [false, true]) {
  test(
    failFirst
      ? 'A failed new post can be retried with its original title and details'
      : 'Repeating the new post shortcut while the save is pending creates just one post',
    { tag: '@core' },
    async ({ playwright, asPerson, marker }) => {
      const api = await personApi(playwright, 'admin')
      const board = await makeBoard(api, marker)
      await api.dispose()
      const page = await asPerson('admin')
      await openInbox(page, { board: [board.id] })
      const create = page.getByRole('button', { name: 'New post' })
      await waitForHydration(create)
      await create.click()
      const dialog = page.getByRole('dialog')
      const picker = dialog.getByRole('combobox').first()
      await picker.click()
      await page.getByRole('option', { name: board.name, exact: true }).click()
      await expect(picker).toHaveText(board.name)
      const title = marker + ' one request'
      const field = dialog.getByPlaceholder("What's the feedback about?")
      await field.fill(title)
      const details = 'Remember the board filters'
      const editor = dialog.locator('.ProseMirror').first()
      await editor.click()
      await editor.pressSequentially(details)
      await expect(editor).toHaveText(details)

      const save = '**/_serverFn/' + serverFnId('createPostFn') + '**'
      const release = Promise.withResolvers<void>()
      let calls = 0
      await page.route(save, async (route) => {
        calls++
        if (calls === 1) {
          await release.promise
          if (failFirst) return route.fulfill({ status: 503, body: 'Temporarily unavailable' })
        }
        await route.continue()
      })
      try {
        await Promise.all([
          page.waitForRequest(save),
          failFirst
            ? dialog.getByRole('button', { name: 'Create post', exact: true }).click()
            : field.press('Control+Enter'),
        ])
        await expect(dialog.getByRole('button', { name: /^Creating/ })).toBeDisabled()
        if (!failFirst) await page.keyboard.press('Control+Enter')
      } finally {
        release.resolve()
      }
      if (failFirst) {
        await expect(dialog.getByRole('button', { name: 'Create post', exact: true })).toBeEnabled()
        await expect(field).toHaveValue(title)
        await expect(editor).toHaveText(details)
        await field.press('Control+Enter')
      }
      await expect(dialog).toBeHidden()
      expect(calls).toBe(failFirst ? 2 : 1)
      const rows = await supportDb()`SELECT title, content FROM posts
      WHERE board_id = ${uuid(board.id)} AND title = ${title} AND deleted_at IS NULL`
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ title, content: details })
    }
  )
}
