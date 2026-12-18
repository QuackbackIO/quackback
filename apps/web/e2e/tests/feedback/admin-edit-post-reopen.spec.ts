import { test, expect } from '../../support/fixtures'
import { supportDb } from '../../support/db'
import { personApi, serverFnId } from '../../support/server-fns'
import { makeBoard, makePost, openInbox, uuid } from '../../product/feedback-admin'
import { clickUntil, toastWith } from '../../product/feedback-portal'

const scenarios = {
  reopen: 'Reopening a post waits for its previous save before accepting more edits',
  return: 'Moving between posts only holds edits on the post being saved',
}
for (const [action, name] of Object.entries(scenarios)) {
  test(name, { tag: '@core' }, async ({ playwright, asPerson, marker }) => {
    const api = await personApi(playwright, 'admin')
    const board = await makeBoard(api, marker)
    const post = await makePost(api, {
      boardId: board.id,
      title: marker + ' first',
      content: 'Original text',
    })
    const other = await makePost(api, {
      boardId: board.id,
      title: marker + ' other',
      content: 'Other text',
    })
    await api.dispose()
    const page = await asPerson('admin')
    await page.setViewportSize({ width: 1400, height: 960 })
    await openInbox(page, { board: [board.id] })
    const dialog = page.getByRole('dialog')
    const title = dialog.getByPlaceholder("What's the feedback about?")
    const body = dialog.locator('.ProseMirror').first()
    const save = dialog.getByRole('button', { name: 'Save changes', exact: true })
    const open = () =>
      clickUntil(page.locator('h3', { hasText: post.title }).first(), async () => {
        await expect(title).toBeVisible({ timeout: 3000 })
      })
    const navigate = async (expected: string) => {
      const count = dialog.getByText(/^[12]\s*\/\s*2$/)
      await expect(count).toBeVisible()
      const buttons = count.locator('..').getByRole('button')
      await buttons.nth((await count.innerText()).trim().startsWith('1') ? 1 : 0).click()
      await expect(title).toHaveValue(expected)
    }
    await open()
    await expect(title).toHaveValue(post.title)
    // Keep the row locator valid while the inbox shows the optimistic title.
    const first = post.title + ' saved'
    await title.fill(first)
    const release = Promise.withResolvers<void>()
    const endpoint = '**/_serverFn/' + serverFnId('updatePostFn') + '**'
    await page.route(
      endpoint,
      async (route) => {
        await release.promise
        await route.continue()
      },
      { times: 1 }
    )
    try {
      await Promise.all([page.waitForRequest(endpoint), save.click()])
      await expect(title).toBeDisabled()
      if (action === 'reopen') {
        await page.keyboard.press('Escape')
        await expect(dialog).toBeHidden()
        await open()
      } else {
        await navigate(other.title)
        await expect(title).toBeEditable()
        await expect(body).toBeEditable()
        await navigate(post.title)
      }
      await expect(title).toBeDisabled()
      await expect(body).toHaveAttribute('contenteditable', 'false')
    } finally {
      release.resolve()
    }
    await expect(toastWith(page, 'Post updated')).toBeVisible()
    await expect(title).toHaveValue(first)
    await expect(title).toBeEditable()
    await expect(body).toBeEditable()
    const later = marker + ' next edit'
    await title.fill(later)
    await body.click()
    await body.press('ControlOrMeta+a')
    await body.pressSequentially('Later text')
    await expect(body).toHaveText('Later text')
    await save.click()
    await expect(dialog).toBeHidden()
    const rows = await supportDb()`SELECT title, content FROM posts WHERE id = ${uuid(post.id)}`
    expect(rows).toEqual([{ title: later, content: 'Later text' }])
  })
}
