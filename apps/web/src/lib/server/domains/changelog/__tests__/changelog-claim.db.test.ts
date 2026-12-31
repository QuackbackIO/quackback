import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { changelogEntries, eq, events } from '@/lib/server/db'
import { embedChangelogEntryOnPublish } from '../changelog-embedding.service'
import { notifyChangelogPublished, updateChangelog } from '../changelog.service'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))
vi.mock('../changelog-embedding.service', () => ({ embedChangelogEntryOnPublish: vi.fn() }))
vi.mock('../changelog-upkeep', () => ({ queueChangelogDrafts: vi.fn() }))

// Fail after the real outbox writes. Both the event and the publication
// claim must roll back, before another editor can change the choice.
const fail = vi.hoisted(() => ({ afterWrite: false }))
vi.mock('@/lib/server/events/outbox-dispatch', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/server/events/outbox-dispatch')>()
  return {
    ...original,
    async writeEventToOutbox(...args: Parameters<typeof original.writeEventToOutbox>) {
      const written = await original.writeEventToOutbox(...args)
      if (fail.afterWrite) throw new Error('simulated failure after write')
      return written
    },
  }
})

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ notify: changelogEntries.notifyOnPublish }).from(changelogEntries).limit(0)
  },
})
const actor = { type: 'service', displayName: 'scheduler' } as const

describe.skipIf(!fixture.available)('changelog first publication', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it.each([true, false])(
    'a text edit reindexes a legacy entry only after publication was claimed, claimed=%s',
    async (claimed) => {
      const [{ id }] = await testDb
        .insert(changelogEntries)
        .values({
          title: 'Release',
          content: 'Body',
          publishedAt: new Date(0),
          notifiedAt: claimed ? new Date(0) : null,
          notifyOnPublish: null,
        })
        .returning({ id: changelogEntries.id })

      vi.mocked(embedChangelogEntryOnPublish).mockClear()
      await updateChangelog(id, { title: 'Corrected title' })
      expect(embedChangelogEntryOnPublish).toHaveBeenCalledTimes(Number(claimed))
      if (claimed) expect(embedChangelogEntryOnPublish).toHaveBeenCalledWith(id)
      const announcements = await testDb.select().from(events).where(eq(events.entityId, id))
      expect(announcements).toHaveLength(0)
    }
  )

  it.each([true, false])(
    'resolves a live hold without resubmitting the date, notify=%s',
    async (notify) => {
      const publishedAt = new Date(0)
      const [{ id }] = await testDb
        .insert(changelogEntries)
        .values({ title: 'Release', content: 'Body', publishedAt, notifyOnPublish: null })
        .returning({ id: changelogEntries.id })
      await updateChangelog(id, { expectedNotify: null, notify })
      // This fixture shares a connection with the nested transaction. A read
      // can see the provisional claim, so wait for the post-commit callback.
      await vi.waitFor(() => expect(embedChangelogEntryOnPublish).toHaveBeenCalledWith(id), {
        timeout: 10_000,
      })
      const row = await testDb.query.changelogEntries.findFirst({
        where: eq(changelogEntries.id, id),
      })
      expect(row).toMatchObject({
        publishedAt,
        notifyOnPublish: notify,
        notifiedAt: expect.any(Date),
      })
      const announcements = await testDb.select().from(events).where(eq(events.entityId, id))
      expect(announcements).toHaveLength(Number(notify))
    }
  )

  it.each([true, false])(
    'rolls back the failed event and retries with notify=%s',
    async (notify) => {
      const [{ id }] = await testDb
        .insert(changelogEntries)
        .values({
          title: 'Release',
          content: 'Body',
          publishedAt: new Date(0),
          notifyOnPublish: true,
        })
        .returning({ id: changelogEntries.id })
      const announcements = () => testDb.select().from(events).where(eq(events.entityId, id))
      fail.afterWrite = true
      try {
        expect(await notifyChangelogPublished(id, actor)).toBeNull()
      } finally {
        fail.afterWrite = false
      }
      expect(await announcements()).toHaveLength(0)
      const row = await testDb.query.changelogEntries.findFirst({
        where: eq(changelogEntries.id, id),
      })
      expect(row?.notifiedAt).toBeNull()
      await updateChangelog(id, { expectedNotify: true, notify })
      expect(await notifyChangelogPublished(id, actor)).toBe(notify ? 'announced' : 'quiet')
      expect(await notifyChangelogPublished(id, actor)).toBeNull()
      expect(await announcements()).toHaveLength(Number(notify))
    }
  )
})
