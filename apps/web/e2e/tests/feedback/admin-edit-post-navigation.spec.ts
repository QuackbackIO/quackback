import { test, expect } from '../../support/fixtures'
import { supportDb } from '../../support/db'
import { personApi, serverFnId } from '../../support/server-fns'
import { makeBoard, makePost, openInbox, uuid } from '../../product/feedback-admin'
import { clickUntil, toastWith } from '../../product/feedback-portal'

const cases = {
  next: 'A late edit keeps the next inbox post open',
  reopen: 'A late edit cannot close a newly opened inbox post',
  back: 'Returning to the first post starts a new editing session',
  expired: 'A rejected file from the previous post does not mark the current files as expired',
}

for (const [action, title] of Object.entries(cases)) {
  test(title, { tag: '@core' }, async ({ playwright, asPerson, marker }) => {
    const api = await personApi(playwright, 'admin')
    const board = await makeBoard(api, marker)
    const a = await makePost(api, { boardId: board.id, title: marker + ' first' })
    const b = await makePost(api, { boardId: board.id, title: marker + ' second' })
    await api.dispose()
    const page = await asPerson('admin')
    await page.setViewportSize({ width: 1400, height: 960 })
    await openInbox(page, { board: [board.id] })
    const dialog = page.getByRole('dialog')
    const field = dialog.getByPlaceholder("What's the feedback about?")
    const save = dialog.getByRole('button', { name: 'Save changes', exact: true })
    const open = async (name: string) => {
      const row = page.locator('h3', { hasText: name }).first()
      await clickUntil(row, async () => {
        await expect(field).toHaveValue(name, { timeout: 3000 })
      })
    }
    const switchPost = async (name: string) => {
      const count = dialog.getByText(/^[12]\s*\/\s*2$/)
      await expect(count).toBeVisible()
      const buttons = count.locator('..').getByRole('button')
      await buttons.nth((await count.innerText()).trim().startsWith('1') ? 1 : 0).click()
      await expect(field).toHaveValue(name)
    }
    const attach = async (name: string) => {
      await dialog
        .getByTestId('attach-files-input')
        .first()
        .setInputFiles({
          name,
          mimeType: 'text/plain',
          buffer: Buffer.from('Sample ' + marker),
        })
      await expect(dialog.getByRole('button', { name: 'Open ' + name })).toBeVisible()
      await expect(save).toBeEnabled()
    }
    const first = 'first-' + marker + '.txt'
    const second = 'second-' + marker + '.txt'
    if (action === 'expired') {
      // Give B its own file tray so a misplaced error is observable.
      await open(b.title)
      await attach(second)
      await save.click()
      await expect(dialog).toBeHidden()
    }
    await open(a.title)
    const titleA = marker + ' revised first'
    const later = marker + ' edited after opening'
    await field.fill(titleA)
    if (action === 'expired') await attach(first)

    const request = '**/_serverFn/' + serverFnId('updatePostFn') + '**'
    const release = Promise.withResolvers<void>()
    await page.route(
      request,
      async (route) => {
        await release.promise
        await route.continue()
      },
      { times: 1 }
    )
    try {
      await Promise.all([page.waitForRequest(request), save.click()])
      await expect(field).toBeDisabled()
      if (action === 'reopen') {
        await page.keyboard.press('Escape')
        await expect(dialog).toBeHidden()
        await open(b.title)
        await field.fill(later)
      } else {
        if (action === 'expired') {
          // Match retention of this test's unsent file while the save is in flight.
          const rows = await supportDb()`UPDATE files SET deleted_at = now()
            WHERE name = ${first} AND attached_at IS NULL AND deleted_at IS NULL RETURNING id`
          expect(rows).toHaveLength(1)
        }
        await switchPost(b.title)
        if (action === 'back') await switchPost(a.title)
      }
    } finally {
      release.resolve()
    }

    if (action === 'expired') {
      await expect(toastWith(page, /no longer available|failed to update post/i)).toBeVisible()
      await expect(dialog.getByRole('button', { name: 'Open ' + second })).toBeVisible()
      await expect(dialog.getByText(/Attach it again/i)).toHaveCount(0)
    } else {
      await expect(toastWith(page, 'Post updated')).toBeVisible()
    }
    const returned = action === 'back'
    await expect(field).toHaveValue(action === 'reopen' ? later : returned ? titleA : b.title)
    await expect(field).toBeEditable()
    if (action !== 'reopen') await field.fill(later)
    await save.click()
    await expect(dialog).toBeHidden()
    const read = async (id: string) =>
      (await supportDb()`SELECT title FROM posts WHERE id = ${uuid(id)}`)[0]?.title
    expect(await read(a.id)).toBe(action === 'expired' ? a.title : returned ? later : titleA)
    expect(await read(b.id)).toBe(returned ? b.title : later)
  })
}
