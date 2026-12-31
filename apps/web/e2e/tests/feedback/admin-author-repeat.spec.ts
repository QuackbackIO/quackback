import { test, expect } from '../../support/fixtures'
import { supportDb } from '../../support/db'
import { makeBoard, openInbox, uuid } from '../../product/feedback-admin'
import { personApi, serverFnId } from '../../support/server-fns'
import { waitForHydration } from '../../utils/helpers'

for (const sequence of ['click then Enter', 'two immediate Enter presses']) {
  test(
    'Create & select saves one author for ' + sequence,
    { tag: '@core' },
    async ({ playwright, asPerson, marker }) => {
      const api = await personApi(playwright, 'admin')
      const board = await makeBoard(api, marker)
      await api.dispose()
      const page = await asPerson('admin')
      await openInbox(page, { board: [board.id] })
      const open = page.getByRole('button', { name: 'New post' })
      await waitForHydration(open)
      await open.click()
      const titleField = page.getByPlaceholder("What's the feedback about?")
      const dialog = page.getByRole('dialog').filter({ has: titleField })
      const title = marker + ' on behalf'
      await titleField.fill(title)
      await dialog.getByRole('combobox').first().click()
      await page.getByRole('option', { name: board.name, exact: true }).click()
      await dialog
        .getByRole('button', { name: /Ada Admin/ })
        .first()
        .click()
      await page.getByRole('button', { name: 'Create new user' }).click()
      const name = 'Writer ' + marker
      const field = page.getByPlaceholder('Name', { exact: true })
      await field.fill(name)

      const release = Promise.withResolvers<void>()
      const endpoint = '**/_serverFn/' + serverFnId('createPortalUserFn') + '**'
      let attempts = 0
      await page.route(endpoint, async (route) => {
        attempts++
        await release.promise
        await route.continue()
      })
      try {
        if (sequence === 'click then Enter') {
          await page.getByRole('button', { name: 'Create & select' }).click()
          await expect.poll(() => attempts).toBe(1)
          await expect(page.getByRole('button', { name: /^Creating/ })).toBeDisabled()
          await field.press('Enter')
        } else {
          // Send both keys in one browser task before the disabled state renders.
          await field.evaluate((input) => {
            for (const repeat of [false, true]) {
              input.dispatchEvent(
                new KeyboardEvent('keydown', {
                  key: 'Enter',
                  code: 'Enter',
                  repeat,
                  bubbles: true,
                  cancelable: true,
                })
              )
            }
          })
          await expect.poll(() => attempts).toBeGreaterThan(0)
        }
      } finally {
        release.resolve()
      }

      await expect(field).toBeHidden()
      await expect(dialog.getByRole('button').filter({ hasText: name }).first()).toBeVisible()
      await dialog.getByRole('button', { name: 'Create post', exact: true }).click()
      await expect(dialog).toBeHidden()

      expect(attempts).toBe(1)
      const authors = await supportDb()`SELECT id FROM principal WHERE display_name = ${name}`
      expect(authors).toHaveLength(1)
      const posts =
        await supportDb()`SELECT principal_id FROM posts WHERE board_id = ${uuid(board.id)} AND title = ${title}`
      expect(posts).toHaveLength(1)
      expect(posts[0].principal_id).toBe(authors[0].id)
    }
  )
}
