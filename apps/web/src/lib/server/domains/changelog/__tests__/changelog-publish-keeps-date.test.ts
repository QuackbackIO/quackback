/**
 * Publishing an entry that is already live keeps its publish date. Only a
 * draft or scheduled entry is stamped with the moment it goes live.
 *
 * Real DB end to end through updateChangelog.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type PrincipalId, type UserId } from '@quackback/ids'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/events/dispatch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/events/dispatch')>()),
  dispatchChangelogPublished: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@/lib/server/events/scheduler', () => ({
  scheduleDispatch: vi.fn().mockResolvedValue(undefined),
  cancelScheduledDispatch: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@/lib/server/content/rehost-images', () => ({
  rehostExternalImages: vi.fn(async (json: unknown) => json),
}))
vi.mock('../changelog-embedding.service', () => ({
  embedChangelogEntryOnPublish: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@/lib/server/domains/settings/settings.changelog', () => ({
  getChangelogSettings: vi.fn().mockResolvedValue({
    audience: 'public',
    showInNav: true,
    allowComments: true,
    autoSubscribe: false,
    emailsDisabled: false,
  }),
}))
vi.mock('@/lib/server/domains/channel-accounts/sender-resolver', () => ({
  resolveSender: vi.fn().mockResolvedValue(null),
}))

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { changelogSubscriptions, principal, user } from '@/lib/server/db'
import { createChangelog, updateChangelog } from '../changelog.service'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: changelogSubscriptions.id }).from(changelogSubscriptions).limit(0)
  },
})

const DAY = 24 * 60 * 60 * 1000

async function seedAuthor(): Promise<{ principalId: PrincipalId; name: string }> {
  const userId = createId('user') as UserId
  const principalId = createId('principal') as PrincipalId
  await testDb.insert(user).values({
    id: userId,
    name: 'Author',
    email: `cl-author-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}@example.com`,
  })
  await testDb.insert(principal).values({
    id: principalId,
    userId,
    role: 'admin',
    type: 'user',
    displayName: 'Author',
    createdAt: new Date(),
  })
  return { principalId, name: 'Author' }
}

describe.skipIf(!fixture.available)('changelog publish keeps the date (real DB)', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('a published state without a date leaves an already published entry on its date', async () => {
    const past = new Date(Date.now() - 30 * DAY)
    const entry = await createChangelog(
      { title: 'Old', content: 'x', publishState: { type: 'published', publishAt: past } },
      await seedAuthor()
    )

    const updated = await updateChangelog(entry.id, {
      title: 'Renamed',
      publishState: { type: 'published' },
    })

    expect(updated.publishedAt?.getTime()).toBe(past.getTime())
  })

  it('a published state without a date stamps a draft with now', async () => {
    const draft = await createChangelog(
      { title: 'Draft', content: 'x', publishState: { type: 'draft' } },
      await seedAuthor()
    )
    const before = Date.now()

    const updated = await updateChangelog(draft.id, { publishState: { type: 'published' } })

    expect(updated.publishedAt!.getTime()).toBeGreaterThanOrEqual(before)
  })

  it('a published state without a date publishes a scheduled entry now', async () => {
    const future = new Date(Date.now() + 30 * DAY)
    const entry = await createChangelog(
      { title: 'Soon', content: 'x', publishState: { type: 'scheduled', publishAt: future } },
      await seedAuthor()
    )
    const before = Date.now()

    const updated = await updateChangelog(entry.id, { publishState: { type: 'published' } })

    expect(updated.publishedAt!.getTime()).toBeGreaterThanOrEqual(before)
  })

  it('an explicit publish date still replaces the date of a published entry', async () => {
    const past = new Date(Date.now() - 30 * DAY)
    const earlier = new Date(Date.now() - 60 * DAY)
    const entry = await createChangelog(
      { title: 'Old', content: 'x', publishState: { type: 'published', publishAt: past } },
      await seedAuthor()
    )

    const updated = await updateChangelog(entry.id, {
      publishState: { type: 'published', publishAt: earlier },
    })

    expect(updated.publishedAt?.getTime()).toBe(earlier.getTime())
  })
})
