import { test, expect } from '../../support/fixtures'
import { supportDb } from '../../support/db'
import { personApi, serverFnId } from '../../support/server-fns'
import { makeBoard, makePost, openPost, uuid } from '../../product/feedback-admin'

test(
  'After a failed inbox save the post still has the edits and can be retried',
  { tag: '@core' },
  async ({ playwright, asPerson, marker }) => {
    const api = await personApi(playwright, 'admin')
    const board = await makeBoard(api, marker)
    const post = await makePost(api, {
      boardId: board.id,
      title: marker + ' first version',
      content: 'Original explanation',
    })
    await api.dispose()
    const page = await asPerson('admin')
    await openPost(page, post.id, post.title)
    const dialog = page.getByRole('dialog')
    const field = dialog.getByPlaceholder("What's the feedback about?")
    const editor = dialog.locator('.ProseMirror').first()
    const save = dialog.getByRole('button', { name: 'Save changes', exact: true })
    const read = async () =>
      (
        await supportDb()`
      SELECT title, content, content_json FROM posts WHERE id = ${uuid(post.id)}
    `
      )[0]

    // The editor must preserve a structured body through the failed save.
    expect(await read()).toMatchObject({ content_json: { type: 'doc' } })
    const title = marker + ' second version'
    const content = 'More detail about the export'
    await field.fill(title)
    await editor.click()
    await editor.press('ControlOrMeta+a')
    await editor.pressSequentially(content)
    await expect(editor).toHaveText(content)

    const target = '**/_serverFn/' + serverFnId('updatePostFn') + '**'
    const release = Promise.withResolvers<void>()
    await page.route(
      target,
      async (route) => {
        await release.promise
        await route.fulfill({ status: 503, body: 'Temporarily unavailable' })
      },
      { times: 1 }
    )
    // An unrelated vote count lets us see when the detail refresh after
    // the error has rendered. The original title and body stay unchanged.
    const refreshed = dialog.getByText('137', { exact: true }).first()
    await expect(refreshed).toHaveCount(0)
    try {
      await Promise.all([page.waitForRequest(target), save.click()])
      await expect(field).toBeDisabled()
      await supportDb()`UPDATE posts SET vote_count = 137 WHERE id = ${uuid(post.id)}`
    } finally {
      release.resolve()
    }
    await expect(refreshed).toBeVisible()
    await expect(field).toBeEnabled()
    expect(await read()).toMatchObject({ title: post.title, content: 'Original explanation' })
    await expect(field).toHaveValue(title)
    await expect(editor).toHaveText(content)
    // The error notification can temporarily cover the button.
    await expect(save).toBeEnabled()
    await save.press('Enter')
    await expect(dialog).toBeHidden()
    expect(await read()).toMatchObject({ title, content })
  }
)
