import { test, expect } from '../../support/fixtures'
import { supportDb } from '../../support/db'
import { makeBoard, openInbox, uuid } from '../../product/feedback-admin'
import { personApi, serverFnId } from '../../support/server-fns'
import { waitForHydration } from '../../utils/helpers'

test(
  'An earlier author creation cannot replace a later selection',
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
    await expect(dialog.getByRole('combobox').first()).toHaveText(board.name)
    const me = dialog.getByRole('button', { name: /Ada Admin/ }).first()
    const chosen = 'Selected ' + marker
    const delayed = 'Earlier ' + marker
    const newUser = page.getByRole('button', { name: 'Create new user' })
    const field = page.getByPlaceholder('Name', { exact: true })
    const save = page.getByRole('button', { name: 'Create & select' })
    const picker = page.locator('[data-slot="popover-content"]')
    const selection = dialog.getByRole('button').filter({ hasText: chosen }).first()
    await me.click()
    await newUser.click()
    await field.fill(chosen)
    await save.click()
    await selection.click()
    await page.getByPlaceholder('Search members...').fill('Ada Admin')
    await picker.getByRole('button').filter({ hasText: 'Ada Admin' }).first().click()
    await expect(me).toBeVisible()

    // Creating an author can still be in flight after the picker closes.
    const endpoint = '**/_serverFn/' + serverFnId('createPortalUserFn') + '**'
    const release = Promise.withResolvers<void>()
    await page.route(endpoint, async (route) => {
      await release.promise
      await route.continue()
    })
    await me.click()
    await newUser.click()
    await field.fill(delayed)
    const response = page.waitForResponse(endpoint)
    try {
      await Promise.all([page.waitForRequest(endpoint), save.click()])
      await titleField.click()
      await me.click()
      await picker.getByRole('button').filter({ hasText: chosen }).first().click()
      await expect(selection).toBeVisible()
    } finally {
      release.resolve()
    }
    const created = await response
    expect(created.ok()).toBe(true)
    await created.finished()

    // Both authors are editable only after the delayed creation has settled.
    const current = dialog
      .getByRole('button')
      .filter({ hasText: /Selected |Earlier / })
      .first()
    await expect
      .poll(async () => {
        if (!(await picker.isVisible())) await current.click()
        return picker.getByTitle('Edit user', { exact: true }).count()
      })
      .toBe(2)
    await titleField.click()
    await expect(picker).toBeHidden()
    await dialog.getByRole('button', { name: 'Create post', exact: true }).click()
    await expect(dialog).toBeHidden()
    const posts = await supportDb()`SELECT a.display_name
      FROM posts p JOIN principal a ON a.id = p.principal_id
      WHERE p.board_id = ${uuid(board.id)} AND p.title = ${title}`
    expect(posts).toEqual([{ display_name: chosen }])
  }
)
