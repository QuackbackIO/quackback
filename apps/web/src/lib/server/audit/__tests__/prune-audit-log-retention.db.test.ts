/**
 * The audit-log retention window against the real settings row and audit_log
 * table (rolled back). The daily prune reads `auditLogRetentionDays` from the
 * workspace settings: absent or null means the default, 0 keeps every row, a value
 * below the floor is raised to it, and a value that is not a whole number of
 * days keeps every row.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { createId } from '@quackback/ids'
import { auditLog, inArray, settings, sql } from '@/lib/server/db'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

const { pruneAuditLog } = await import('../log')

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.execute(sql`SELECT metadata FROM settings LIMIT 0`)
    await db.execute(sql`SELECT occurred_at FROM audit_log LIMIT 0`)
  },
})

const AGES = [10, 40, 400, 4000] as const

async function settingsRow(metadata: string | null) {
  const [row] = await testDb.select({ id: settings.id }).from(settings).limit(1)
  if (row) await testDb.update(settings).set({ metadata })
  else
    await testDb.insert(settings).values({
      name: 'Acme',
      slug: `acme-${createId('user')}`,
      createdAt: new Date(),
      metadata,
    })
}

/** One audit row per age in days, tagged so the suite reads back only its own. */
async function seedRows(): Promise<void> {
  const now = Date.now()
  await testDb.insert(auditLog).values(
    AGES.map((days) => ({
      eventType: `test.retention.${days}`,
      occurredAt: new Date(now - days * 24 * 60 * 60 * 1000),
    }))
  )
}

async function survivingAges(): Promise<number[]> {
  const rows = await testDb
    .select({ eventType: auditLog.eventType })
    .from(auditLog)
    .where(
      inArray(
        auditLog.eventType,
        AGES.map((days) => `test.retention.${days}`)
      )
    )
  return rows.map((r) => Number(r.eventType.split('.').pop())).sort((a, b) => a - b)
}

describe.skipIf(!fixture.available)('audit-log retention window', () => {
  beforeEach(async () => {
    await fixture.begin()
    await seedRows()
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('keeps a year of rows when the workspace has not set a window', async () => {
    await settingsRow(JSON.stringify({ other: { keep: 1 } }))
    await pruneAuditLog()
    expect(await survivingAges()).toEqual([10, 40])
  })

  it('keeps a year of rows when nothing is stored at all', async () => {
    await settingsRow(null)
    await pruneAuditLog()
    expect(await survivingAges()).toEqual([10, 40])
  })

  it('prunes to the window the workspace set', async () => {
    await settingsRow(JSON.stringify({ auditLogRetentionDays: 30 }))
    await pruneAuditLog()
    expect(await survivingAges()).toEqual([10])
  })

  it('keeps rows longer than a year when the window says so', async () => {
    await settingsRow(JSON.stringify({ auditLogRetentionDays: 1000 }))
    await pruneAuditLog()
    expect(await survivingAges()).toEqual([10, 40, 400])
  })

  it('keeps every row when the window is 0', async () => {
    await settingsRow(JSON.stringify({ auditLogRetentionDays: 0 }))
    expect(await pruneAuditLog()).toBe(0)
    expect(await survivingAges()).toEqual([10, 40, 400, 4000])
  })

  it('raises a window below the floor to the floor', async () => {
    await settingsRow(JSON.stringify({ auditLogRetentionDays: 1 }))
    await pruneAuditLog()
    expect(await survivingAges()).toEqual([10])
  })

  it('keeps every row when the stored window is not a whole number of days', async () => {
    for (const stored of ['"90"', '-5', '12.5', '{}']) {
      await settingsRow(`{"auditLogRetentionDays": ${stored}}`)
      expect(await pruneAuditLog(), stored).toBe(0)
    }
    await settingsRow('not json')
    expect(await pruneAuditLog()).toBe(0)
    expect(await survivingAges()).toEqual([10, 40, 400, 4000])
  })

  it('lets an explicit window win over the stored one', async () => {
    await settingsRow(JSON.stringify({ auditLogRetentionDays: 0 }))
    await pruneAuditLog({ retentionDays: 365 })
    expect(await survivingAges()).toEqual([10, 40])
  })
})
