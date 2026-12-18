/**
 * Journeys INT-I-53 and INT-I-54 cover connected Slack and Discord routing.
 * The ordinary admin fixture has no provider credentials. Use the product
 * harness's provider fake and a separate board and destination per test.
 */
import { createHash } from 'node:crypto'
import { createBoard, workspaceApi } from '../../product/rest'
import { test, expect } from '../../support/fixtures'
import { connectIntegration, fakeProvider } from '../../support/fake-provider-client'
import { callServerFn, personApi } from '../../support/server-fns'
import { waitForHydration } from '../../utils/helpers'

for (const [type, journey] of [
  ['slack', 'INT-I-53'],
  ['discord', 'INT-I-54'],
] as const) {
  test(
    `${journey} ${type} persists event changes without losing the channel board filter`,
    { tag: '@nightly' },
    async ({ asPerson, playwright, request, baseURL, people, marker }) => {
      const { integrationId } = await connectIntegration(
        request,
        type === 'slack' ? { type } : { type, config: { guildId: 'G0FAKE', guildName: 'Fake' } }
      )
      const workspace = await workspaceApi(playwright, baseURL, people)
      const board = await createBoard(workspace, marker).finally(() => workspace.dispose())
      const suffix = createHash('sha256').update(marker).digest('hex').slice(0, 15)
      const channelId = type === 'slack' ? 'C' + suffix.toUpperCase() : BigInt('0x' + suffix).toString()
      const channel = { integrationId, channelId }
      const api = await personApi(playwright, 'admin')
      try {
        if (type === 'discord') {
          await fakeProvider.script({
            host: 'discord.com',
            marker: `/channels/${channelId}`,
            json: { id: channelId, guild_id: 'G0FAKE', type: 0 },
          })
        }
        const added = await callServerFn(api, 'addNotificationChannelFn', {
          ...channel,
          events: ['post.created'],
          boardIds: [board.id],
        })
        expect(added.ok, added.error).toBe(true)

        const page = await asPerson('admin')
        await page.goto(`/admin/settings/integrations/${type}`)
        const region = page.getByRole('region', { name: 'Notification channel routing' })
        const add = region.getByRole('button', { name: 'Add channel', exact: true })
        await waitForHydration(add)
        await add.click()
        const dialog = page.getByRole('dialog', { name: 'Add notification channel' })
        await expect(dialog).toContainText('Route events to a channel.')
        const filter = dialog.getByRole('combobox', { name: 'Board filter' })
        await expect(filter).toHaveCount(0)
        await dialog.getByRole('checkbox', { name: 'New post submitted' }).click()
        await expect(dialog.getByText('Board filter', { exact: true })).toBeVisible()
        await expect(filter).toHaveText('All boards')
        await filter.click()
        await page.getByRole('option', { name: marker, exact: true }).click()
        await page.keyboard.press('Escape')
        await expect(filter).toHaveText(marker)
        await dialog.getByRole('button', { name: 'Cancel' }).click()
        await expect(dialog).toBeHidden()

        const event = (name: string) =>
          region.getByRole('checkbox', { name: `${name} for #${channelId}`, exact: true })
        await expect(event('New post submitted')).toBeChecked()
        await expect(event('New comment posted')).not.toBeChecked()
        const changelog = region.getByRole('button', { name: 'Changelog', exact: true })
        if (type === 'slack') {
          await expect(region.getByText('AI assistant in Slack', { exact: true })).toBeVisible()
          await changelog.click()
          await expect(event('Changelog published')).toBeVisible()
        } else {
          await expect(changelog).toHaveCount(0)
        }

        const status = event('Post status changed')
        await expect(status).toHaveAttribute('title', marker)
        await expect(status).not.toBeChecked()
        for (const checked of [true, false]) {
          await waitForHydration(status)
          await status.click()
          await expect(status).toBeChecked({ checked })
          await expect(status).toBeEnabled()
          await page.reload()
          await expect(status).toHaveAttribute('title', marker)
          await expect(status).toBeChecked({ checked })
          await expect(event('New post submitted')).toBeChecked()
          await expect(event('New comment posted')).not.toBeChecked()
        }
      } finally {
        try {
          const removed = await callServerFn(api, 'removeNotificationChannelFn', channel)
          expect(removed.ok, removed.error).toBe(true)
        } finally {
          await api.dispose()
          if (type === 'discord') await fakeProvider.clear(`/channels/${channelId}`)
        }
      }
    }
  )
}
