import { expect, test } from '../../support/fixtures'
import { adminPage } from '../../support/languages-admin'
import { uuidOf } from '../../support/api-client'
import { createRole } from '../../support/access'
import { supportDb } from '../../support/db'
import { callServerFn, personApi } from '../../support/server-fns'
import { removeIntegration, seedIntegration } from '../../product/integrations'
import { waitForHydration } from '../../utils/helpers'

// One workspace-wide GitHub install. Its local status choices let us exercise
// a draft without a provider token, a webhook registration or a remote write.
test(
  'Feedback status rules fit a phone and keep the draft when resized',
  { tag: '@core' },
  async ({ browser, newTeammate }) => {
    const { context, page } = await adminPage(browser, newTeammate, {
      chosen: 'en',
      viewport: { width: 390, height: 844 },
    })
    const tracker = await seedIntegration('github', {
      channelId: 'demo/example',
      statusSyncEnabled: true,
    })
    try {
      await page.goto('/admin/settings/integrations/github')
      const add = page.getByRole('button', { name: 'Add rule', exact: true })
      await waitForHydration(add)
      await add.click()
      const row = page.getByRole('group', { name: '1', exact: true })
      const post = row.getByRole('combobox', { name: 'Post status' })
      const trackerStatus = row.getByRole('combobox', { name: 'GitHub status' })
      const board = row.getByRole('combobox', { name: 'Board' })
      const notify = row.getByRole('switch', { name: 'Notify voters' })
      const remove = row.getByRole('button', { name: 'Remove rule' })
      await expect(notify).toHaveAttribute('aria-checked', 'false')
      await expect(board).toHaveText('Any board')
      const rect = (control: typeof row) =>
        control.evaluate((el) => {
          const { top, height } = el.getBoundingClientRect()
          return Math.round(top + height / 2)
        })
      expect(await rect(post)).toBe(await rect(trackerStatus))
      expect(await rect(board)).toBeGreaterThan(await rect(post))
      expect(await rect(board)).toBe(await rect(notify))
      expect(await rect(board)).toBe(await rect(remove))
      expect(
        await row.evaluate(
          (el) =>
            el.scrollWidth <= el.clientWidth &&
            el.getBoundingClientRect().right <= window.innerWidth
        )
      ).toBe(true)
      await row.getByRole('button', { name: 'Both ways' }).click()
      await expect(notify).toBeDisabled()
      await page.setViewportSize({ width: 1440, height: 900 })
      await expect.poll(async () => (await rect(board)) - (await rect(post))).toBe(0)
      await row.getByRole('button', { name: 'Posts to GitHub only' }).click()
      await expect(notify).toBeEnabled()
      await remove.click()
      await expect(row).toHaveCount(0)
    } finally {
      await context.close()
      await removeIntegration(tracker)
    }
  }
)

test(
  'INT-I-55 changing a destination or resuming delivery requires access to its events',
  { tag: '@core' },
  async ({ marker, newTeammate, playwright }) => {
    const roleKey = await createRole(marker, ['integration.manage', 'conversation.view'])
    const manager = await newTeammate({ roleKey })
    const api = await manager.api(playwright)
    const admin = await personApi(playwright, 'admin')
    const installation = await seedIntegration(marker, { channelId: 'original' })
    const id = installation.id
    const eventMappings = [{ eventType: 'message.created', enabled: true }]
    try {
      const setup = await callServerFn(admin, 'updateIntegrationFn', {
        id,
        enabled: false,
        eventMappings,
      })
      expect(setup.ok, setup.error).toBe(true)

      for (const change of [
        { enabled: true },
        { config: { channelId: 'elsewhere' } },
        { eventMappings: [{ eventType: 'message.note_created', enabled: true }] },
      ]) {
        const result = await callServerFn(api, 'updateIntegrationFn', { id, ...change })
        expect(result.ok).toBe(false)
        expect(result.code).toBe('WEBHOOK_EVENT_NOT_ALLOWED')
      }
      const rows = await supportDb()`SELECT status, config, event_type, enabled
        FROM integrations i JOIN integration_event_mappings m ON m.integration_id = i.id
        WHERE i.id = ${installation.uuid}`
      expect(rows).toEqual([
        {
          status: 'paused',
          config: installation.config,
          event_type: 'message.created',
          enabled: true,
        },
      ])
    } finally {
      await removeIntegration(installation)
      await supportDb()`DELETE FROM principal WHERE id = ${uuidOf(installation.principalId)}`
      await admin.dispose()
      await api.dispose()
    }
  }
)
