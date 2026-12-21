import { test, expect } from '../../support/fixtures'
import { connectIntegration, fakeProvider } from '../../support/fake-provider-client'
import { personApi } from '../../support/server-fns'
import { makeBoard, makePost, openPost, uuid } from '../../product/feedback-admin'
import { supportDb } from '../../support/db'

test(
  'link an existing GitHub issue to feedback, undo removal, then unlink',
  { tag: '@core' },
  async ({ playwright, request, asPerson, marker }) => {
    const api = await personApi(playwright, 'admin')
    const board = await makeBoard(api, marker)
    const title = marker + ' missing invoices'
    const post = await makePost(api, { boardId: board.id, title })
    await api.dispose()

    const repo = 'quackback/feedback'
    const number = Number.parseInt(crypto.randomUUID().slice(0, 7), 16) + 1
    const key = repo + '#' + number
    const url = 'https://github.com/' + repo + '/issues/' + number
    const path = '/repos/' + repo + '/issues/' + number
    // This serial scenario needs the fake provider to serve this exact repository.
    // Reusing an installation can leave the picker scoped to another repository.
    const { integrationId } = await connectIntegration(request, {
      reuseExisting: false,
      type: 'github',
      config: { channelId: repo, channelName: repo },
    })
    await fakeProvider.script({
      marker: path,
      host: 'api.github.com',
      json: {
        number,
        title: 'Download invoices as PDF',
        state: 'open',
        body: null,
        html_url: url,
        updated_at: new Date().toISOString(),
        assignee: { login: 'quinn' },
      },
    })
    const sql = supportDb()
    const count = async () => {
      const [row] =
        await sql`SELECT count(*)::int AS count FROM post_external_links WHERE post_id=${uuid(post.id)} AND external_id=${String(number)} AND integration_type='github'`
      return row.count
    }
    try {
      const admin = await asPerson('admin')
      await openPost(admin, post.id, title)
      await admin.getByRole('button', { name: /Create or link (issue|item)/ }).click()
      const dialog = admin.getByRole('dialog', { name: /Create or link/ })
      await dialog.getByRole('button', { name: 'GitHub' }).click()
      await expect(dialog.getByRole('textbox', { name: 'Issue title' })).toHaveValue(title)
      await dialog.getByRole('button', { name: 'Existing issue' }).click()
      await dialog.getByRole('searchbox', { name: 'Search GitHub issues' }).fill(url)
      await dialog.getByRole('button', { name: 'Link issue', exact: true }).click()
      const row = admin.getByRole('link').filter({ hasText: key })
      await expect(row).toHaveAttribute('href', url)
      await expect(row).toContainText('Download invoices as PDF')
      await expect(row).toContainText('Open')
      await expect.poll(count).toBe(1)

      const remove = admin.getByRole('button', { name: 'Unlink ' + key })
      await remove.click()
      await expect(row).toBeHidden()
      await admin
        .locator('[data-sonner-toast]')
        .getByRole('button', { name: 'Undo', exact: true })
        .click()
      await expect(row).toBeVisible()
      await remove.click()
      await expect.poll(count, { timeout: 15000 }).toBe(0)
      await admin.reload()
      await expect(admin.getByRole('button', { name: /Create or link/ })).toBeVisible()
      await expect(row).toBeHidden()
    } finally {
      await fakeProvider.clear(path)
      await sql`DELETE FROM integrations WHERE id=${uuid(integrationId)} AND integration_type='github'`
    }
  }
)
