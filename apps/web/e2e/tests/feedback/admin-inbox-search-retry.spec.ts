import { test, expect } from '../../support/fixtures'
import { personApi, serverFnId } from '../../support/server-fns'
import { makeBoard, makePost, openInbox } from '../../product/feedback-admin'
import {
  expectTitlesUnordered,
  searchParam,
  wordWithPrefix,
} from '../../product/feedback-admin-inbox'

test(
  'A failed feedback search can be retried with the same board and search term',
  { tag: '@core' },
  async ({ asPerson, playwright, marker }) => {
    const api = await personApi(playwright, 'admin')
    const board = await makeBoard(api, marker)
    const { word, prefix } = await wordWithPrefix()
    const hit = await makePost(api, { boardId: board.id, title: marker + ' ' + word })
    const miss = await makePost(api, { boardId: board.id, title: marker + ' other post' })
    await api.dispose()

    const admin = await asPerson('admin')
    await openInbox(admin, { board: [board.id] })
    await expectTitlesUnordered(admin, marker, [hit.title, miss.title])
    const list = `**/_serverFn/${serverFnId('fetchInboxPostsForAdmin')}**`
    await admin.route(list, (route) =>
      route.fulfill({
        status: 500,
        contentType: 'text/plain',
        body: 'List temporarily unavailable',
      })
    )
    try {
      const [failure] = await Promise.all([
        admin.waitForResponse(list),
        admin.getByPlaceholder('Search posts…').fill(prefix),
      ])
      expect(failure.status()).toBe(500)
      await expect(admin.getByText('Failed to load feedback')).toBeVisible({ timeout: 15_000 })
      await expect(admin.getByText('No results for these filters')).toBeHidden()
    } finally {
      await admin.unroute(list)
    }
    await admin.getByRole('button', { name: 'Try again' }).click()
    await expectTitlesUnordered(admin, marker, [hit.title])
    expect(searchParam(admin, 'search')).toBe(prefix)
    expect(searchParam(admin, 'board')).toEqual([board.id])
  }
)
