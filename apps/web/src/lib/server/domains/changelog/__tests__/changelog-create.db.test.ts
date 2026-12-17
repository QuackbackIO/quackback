// @vitest-environment node
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, toUuid } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { changelogEntries, eq, principal } from '@/lib/server/db'
import * as receipts from '@/lib/server/kv/pg-kv'
import { createChangelog } from '../changelog.service'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/domains/settings/settings.service', async (original) => ({
  ...(await original<typeof import('@/lib/server/domains/settings/settings.service')>()),
  getMainLanguage: async () => 'en',
}))

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: changelogEntries.id }).from(changelogEntries).limit(0)
  },
})

describe.skipIf(!fixture.available)('saving a new changelog entry', () => {
  const author = { principalId: createId('principal'), name: 'Author' }
  const draft = {
    attemptId: toUuid(createId('changelog')),
    title: 'Recovered draft',
    content: 'Release notes',
    publishState: { type: 'draft' as const },
  }

  beforeEach(async () => {
    await fixture.begin()
    await testDb.insert(principal).values({ id: author.principalId, createdAt: new Date() })
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('recovers the committed entry after a lost response, even after it has been edited', async () => {
    const first = await createChangelog(draft, author)
    await testDb
      .update(changelogEntries)
      .set({ title: 'Newer title' })
      .where(eq(changelogEntries.id, first.id))
    const retry = await createChangelog(draft, author)
    expect(retry.id).toBe(first.id)
    expect(retry.title).toBe('Newer title')
  })

  it('rolls back the losing insert when another save wins after the initial read', async () => {
    const first = await createChangelog(draft, author)
    // Simulate the read just before the other request committed. Keep the
    // claim, rollback and subsequent read on the real Postgres transaction.
    const initialRead = vi.spyOn(receipts, 'kvGet').mockResolvedValueOnce(null)
    try {
      const duplicate = await createChangelog(draft, author)
      expect(duplicate.id).toBe(first.id)
      expect(initialRead).toHaveBeenCalledTimes(2)
      const entries = await testDb
        .select({ id: changelogEntries.id })
        .from(changelogEntries)
        .where(eq(changelogEntries.principalId, author.principalId))
      expect(entries).toEqual([{ id: first.id }])
    } finally {
      initialRead.mockRestore()
    }
  })

  it('keeps separate submissions, changed drafts and different teammates distinct', async () => {
    const other = { principalId: createId('principal'), name: 'Teammate' }
    await testDb.insert(principal).values({ id: other.principalId, createdAt: new Date() })
    const entries = [
      await createChangelog(draft, author),
      await createChangelog({ ...draft, attemptId: toUuid(createId('changelog')) }, author),
      await createChangelog({ ...draft, content: 'Release notes, revised' }, author),
      await createChangelog(draft, other),
    ]
    expect(new Set(entries.map((entry) => entry.id)).size).toBe(4)
  })
})
