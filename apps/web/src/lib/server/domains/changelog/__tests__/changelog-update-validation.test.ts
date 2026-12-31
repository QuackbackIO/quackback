/**
 * CHG-A-33: updateChangelog should refuse an empty body the way
 * createChangelog does, rather than blanking a saved entry.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type ChangelogId, type PrincipalId, type UserId } from '@quackback/ids'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/content/rehost-images', () => ({
  rehostExternalImages: vi.fn(async (json: unknown) => json),
}))
vi.mock('@/lib/server/events/dispatch', () => ({
  buildEventActor: vi.fn(() => ({ type: 'user' })),
  dispatchChangelogPublished: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@/lib/server/events/scheduler', () => ({
  scheduleDispatch: vi.fn().mockResolvedValue(undefined),
  cancelScheduledDispatch: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('../changelog-embedding.service', () => ({
  embedChangelogEntryOnPublish: vi.fn().mockResolvedValue(undefined),
}))

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { changelogEntries, eq, principal, user } from '@/lib/server/db'
import { rehostExternalImages } from '@/lib/server/content/rehost-images'
import { dispatchChangelogPublished } from '@/lib/server/events/dispatch'
import { scheduleDispatch } from '@/lib/server/events/scheduler'
import { createChangelog, notifyChangelogPublished, updateChangelog } from '../changelog.service'
import { embedChangelogEntryOnPublish } from '../changelog-embedding.service'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: changelogEntries.id }).from(changelogEntries).limit(0)
  },
})

async function seedEntry(): Promise<ChangelogId> {
  const userId = createId('user') as UserId
  const principalId = createId('principal') as PrincipalId
  await testDb.insert(user).values({ id: userId, name: 'Author' })
  await testDb.insert(principal).values({
    id: principalId,
    userId,
    role: 'admin',
    type: 'user',
    displayName: 'Author',
    createdAt: new Date(),
  })
  const entry = await createChangelog(
    { title: 'Release', content: 'The original body', publishState: { type: 'draft' } },
    { principalId, name: 'Author' }
  )
  return entry.id
}

async function storedEntry(id: ChangelogId) {
  const [row] = await testDb
    .select({ content: changelogEntries.content, notifiedAt: changelogEntries.notifiedAt })
    .from(changelogEntries)
    .where(eq(changelogEntries.id, id))
  return row
}

describe.skipIf(!fixture.available)('changelog update validation (real DB)', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('CHG-A-33 create refuses an empty body', async () => {
    await expect(
      createChangelog(
        { title: 'Release', content: '   ', publishState: { type: 'draft' } },
        { principalId: createId('principal') as PrincipalId, name: 'Author' }
      )
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR', message: 'Content is required' })
  })

  it('CHG-A-33 update still saves a non-empty body', async () => {
    const id = await seedEntry()

    await updateChangelog(id, { content: 'A new body' })

    expect((await storedEntry(id)).content).toBe('A new body')
  })
  it('CHG-A-33 update refuses an empty body like create does', async () => {
    const id = await seedEntry()

    await expect(updateChangelog(id, { content: '   ' })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'Content is required',
    })
    expect((await storedEntry(id)).content).toBe('The original body')
  })

  it.each([
    { title: 'A new title', content: 'The original body' },
    { title: 'Release', content: 'A new body' },
  ])(
    'refreshes search without announcing a published edit again ($title, $content)',
    async (text) => {
      const id = await seedEntry()
      const published = { type: 'published', publishAt: new Date('2025-06-01T12:00:00Z') } as const
      vi.mocked(embedChangelogEntryOnPublish).mockClear()
      vi.mocked(dispatchChangelogPublished).mockClear()
      await updateChangelog(id, { publishState: published })
      await vi.waitFor(() => expect(dispatchChangelogPublished).toHaveBeenCalledOnce())
      expect(embedChangelogEntryOnPublish).toHaveBeenCalledExactlyOnceWith(id)

      const { notifiedAt } = await storedEntry(id)
      expect(notifiedAt).not.toBeNull()

      // The editor includes the publication date even when it hasn't changed.
      await updateChangelog(id, { ...text, publishState: published })
      expect(await storedEntry(id)).toEqual({ content: text.content, notifiedAt })
      expect(embedChangelogEntryOnPublish).toHaveBeenCalledTimes(2)

      await updateChangelog(id, { ...text, publishState: published, announceOnLauncher: true })
      expect((await storedEntry(id)).notifiedAt).toEqual(notifiedAt)
      expect(embedChangelogEntryOnPublish).toHaveBeenCalledTimes(2)
      expect(dispatchChangelogPublished).toHaveBeenCalledOnce()
    }
  )

  it.each(['before', 'during'])(
    'refreshes search if a scheduled entry goes live %s an edit from an open tab',
    async (timing) => {
      const id = await seedEntry()
      const publishAt = new Date(Date.now() - 60_000)
      const publishState = { type: 'scheduled', publishAt } as const
      await testDb
        .update(changelogEntries)
        .set({ publishedAt: publishAt })
        .where(eq(changelogEntries.id, id))
      vi.mocked(embedChangelogEntryOnPublish).mockClear()
      vi.mocked(dispatchChangelogPublished).mockClear()
      vi.mocked(scheduleDispatch).mockClear()

      const publish = () =>
        notifyChangelogPublished(id, { type: 'service', displayName: 'scheduler' })
      if (timing === 'before') {
        await publish()
      } else {
        // The job runs after the edit reads the entry but before it writes the new body.
        vi.mocked(rehostExternalImages).mockImplementationOnce(async (json) => {
          await publish()
          return json
        })
      }

      // The editor opened before publication and still submits the original schedule.
      const edit = { publishState, content: 'An edit from the open tab' }
      await updateChangelog(id, edit)
      const { content, notifiedAt } = await storedEntry(id)
      expect(content).toBe(edit.content)
      expect(notifiedAt).not.toBeNull()
      expect(vi.mocked(embedChangelogEntryOnPublish).mock.calls).toEqual([[id], [id]])

      await updateChangelog(id, edit)
      expect((await storedEntry(id)).notifiedAt).toEqual(notifiedAt)
      expect(embedChangelogEntryOnPublish).toHaveBeenCalledTimes(2)
      expect(scheduleDispatch).not.toHaveBeenCalled()
      expect(dispatchChangelogPublished).toHaveBeenCalledOnce()
    }
  )

  it('indexes a silently published entry again after edits made as a draft', async () => {
    const id = await seedEntry()
    const publish = { publishState: { type: 'published' }, notify: false } as const
    vi.mocked(embedChangelogEntryOnPublish).mockClear()
    vi.mocked(dispatchChangelogPublished).mockClear()
    await updateChangelog(id, publish)
    await vi.waitFor(() => expect(embedChangelogEntryOnPublish).toHaveBeenCalledExactlyOnceWith(id))

    const { notifiedAt } = await storedEntry(id)
    expect(notifiedAt).not.toBeNull()
    await updateChangelog(id, { publishState: { type: 'draft' }, content: 'Revised as a draft' })
    expect(embedChangelogEntryOnPublish).toHaveBeenCalledTimes(1)
    await updateChangelog(id, publish)
    expect(await storedEntry(id)).toEqual({ content: 'Revised as a draft', notifiedAt })
    expect(embedChangelogEntryOnPublish).toHaveBeenCalledTimes(2)
    expect(dispatchChangelogPublished).not.toHaveBeenCalled()
  })

  it('CHG-A-45 an edit to the title or body re-embeds the entry; other edits do not', async () => {
    const id = await seedEntry()
    vi.mocked(embedChangelogEntryOnPublish).mockClear()

    await updateChangelog(id, { featuredImageUrl: 'https://cdn.example.com/a.png' })
    expect(embedChangelogEntryOnPublish).not.toHaveBeenCalled()

    await updateChangelog(id, { content: 'An edited body' })
    expect(embedChangelogEntryOnPublish).toHaveBeenCalledWith(id)

    vi.mocked(embedChangelogEntryOnPublish).mockClear()
    await updateChangelog(id, { title: 'An edited title' })
    expect(embedChangelogEntryOnPublish).toHaveBeenCalledWith(id)
  })
})
