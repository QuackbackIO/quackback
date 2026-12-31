import { randomUUID } from 'node:crypto'
import { test, expect } from '../../support/fixtures'
import { supportDb } from '../../support/db'
import { seedIntegration, removeIntegration } from '../../product/integrations'
import { waitForHydration } from '../../utils/helpers'
import * as catalog from '../../../src/lib/shared/integration-catalog'

// Every case uses the real provider form. No OAuth token is installed. These
// controls save on change, so disclosure alone must never persist a change.
test.describe.configure({ mode: 'serial' })
for (const entry of Object.values(catalog)) {
  test(`${entry.name} groups connected settings without changing the saved routes`, async ({
    asPerson,
  }) => {
    const sql = supportDb()
    const page = await asPerson('admin')
    const seed = await seedIntegration(entry.id, {
      workspaceName: 'Demo',
      statusSyncEnabled: false,
    })
    const snapshot = async () =>
      JSON.stringify(
        await sql`
      SELECT i.config,i.status, (SELECT json_agg(m ORDER BY m.id) FROM integration_event_mappings m WHERE m.integration_id=i.id) AS routes
      FROM integrations i WHERE i.id=${seed.uuid}`
      )
    try {
      const chat = ['slack', 'discord'].includes(entry.id)
      if (chat) {
        for (const [event, channel, enabled] of [
          ['post.created', 'feedback', true],
          ['message.created', 'inbox', true],
          ['status.monitor_down', 'inbox', false],
        ] as const) {
          await sql`INSERT INTO integration_event_mappings (id, integration_id,event_type,action_type,action_config,filters,target_key,enabled)
          VALUES (${randomUUID()},${seed.uuid},${event},'send_message',${sql.json({ channelId: channel })},${sql.json({ boardIds: ['board-a'] })},${channel},${enabled})`
        }
      }
      const before = await snapshot()
      await page.goto(entry.settingsPath)
      const sections = page.locator('[data-integration-area]')
      const connection = sections
        .locator('button[aria-controls]')
        .filter({ hasText: 'Connection settings' })
        .first()
      await waitForHydration(connection)
      const order = await sections.evaluateAll((elements) =>
        elements.map((el) => el.getAttribute('data-integration-area'))
      )
      const areas =
        entry.category === 'notifications'
          ? [
              ...(entry.id === 'ntfy' ? [] : ['destination']),
              'feedback',
              ...(chat ? ['support'] : []),
              'status',
              ...(entry.id === 'slack' ? ['changelog'] : []),
            ]
          : entry.category === 'issue_tracking'
            ? ['destination', 'feedback', ...(entry.id === 'github' ? ['support'] : [])]
            : entry.category === 'automation'
              ? ['feedback']
              : [...(entry.id === 'zendesk' ? ['feedback'] : []), 'users']
      expect(order).toEqual([...areas, 'about', 'connection'])
      for (const section of await sections.all()) {
        const button = section.locator('h2 > button').first()
        const initial = await button.getAttribute('aria-expanded')
        await button.click()
        await expect(button).toHaveAttribute('aria-expanded', String(initial !== 'true'))
        await button.click()
      }
      expect(await snapshot()).toEqual(before)
    } finally {
      await removeIntegration(seed)
    }
  })
}
