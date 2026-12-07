/**
 * Real-Postgres proof that a widget config save made by a teammate leaves an
 * audit row naming what changed, written with the save or not at all.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { auditLog, eq, settings } from '@/lib/server/db'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/cache', async (original) => ({
  ...(await original<typeof import('@/lib/server/cache')>()),
  cacheDel: vi.fn(async () => {}),
}))

import { updateWidgetConfig } from '../settings.widget'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: auditLog.id }).from(auditLog).limit(0)
  },
})

const auditActor = { email: 'ada@example.com', role: 'admin', type: 'user' as const }

beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
  await testDb.delete(auditLog)
  await testDb.delete(settings)
  await testDb.insert(settings).values({
    name: 'Audit',
    slug: 'audit',
    createdAt: new Date(),
    widgetSecret: 'wgt_do_not_log',
    widgetConfig: JSON.stringify({
      enabled: true,
      position: 'bottom-right',
      tabs: { feedback: true, help: false },
      translations: { de: { welcomeMessage: 'Hallo' } },
    }),
  })
})
afterEach(fixture.rollback)
afterAll(fixture.close)

const events = () =>
  testDb.select().from(auditLog).where(eq(auditLog.eventType, 'widget.config.changed'))

describe('widget config audit', () => {
  it('records the changed paths with their old and new values', async () => {
    await updateWidgetConfig(
      { position: 'bottom-left', tabs: { feedback: true, help: true } },
      { auditActor }
    )

    const [row, ...others] = await events()
    expect(others).toEqual([])
    expect(row).toMatchObject({ actorEmail: 'ada@example.com', targetType: 'settings' })
    expect(row!.metadata).toEqual({
      changedPaths: ['widget.position', 'widget.tabs.help'],
      transitions: [
        { path: 'widget.position', from: 'bottom-right', to: 'bottom-left' },
        { path: 'widget.tabs.help', from: false, to: true },
      ],
    })
    expect(JSON.stringify(row)).not.toContain('wgt_do_not_log')
  })

  it('records a removed value and a newly set one against null', async () => {
    await updateWidgetConfig({ translations: {}, launcherLabel: 'Help' }, { auditActor })

    const [row] = await events()
    expect(row!.metadata).toMatchObject({
      transitions: [
        { path: 'widget.launcherLabel', from: null, to: 'Help' },
        { path: 'widget.translations.de', from: { welcomeMessage: 'Hallo' }, to: null },
      ],
    })
  })

  it('records nothing when a save changes nothing', async () => {
    await updateWidgetConfig({ position: 'bottom-right' }, { auditActor })

    expect(await events()).toEqual([])
  })

  it('records nothing for a save without an actor', async () => {
    await updateWidgetConfig({ position: 'bottom-left' })

    expect(await events()).toEqual([])
  })

  it('does not save when the audit row cannot be written', async () => {
    await expect(
      updateWidgetConfig(
        { position: 'bottom-left' },
        { auditActor: { ...auditActor, userId: 'not-a-user-id' as never } }
      )
    ).rejects.toThrow()

    const [row] = await testDb.select({ widgetConfig: settings.widgetConfig }).from(settings)
    expect(JSON.parse(row!.widgetConfig!).position).toBe('bottom-right')
  })
})
