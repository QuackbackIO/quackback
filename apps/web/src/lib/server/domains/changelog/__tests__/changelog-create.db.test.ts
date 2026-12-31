// @vitest-environment node
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, toUuid } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { changelogEntries, eq, principal } from '@/lib/server/db'
import * as settings from '@/lib/server/domains/settings/settings.service'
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

const uploadImageBuffer = vi.hoisted(() => vi.fn())
const deleteObject = vi.hoisted(() => vi.fn())
vi.mock('@/lib/server/storage/s3', async (original) => ({
  ...(await original<typeof import('@/lib/server/storage/s3')>()),
  isS3Usable: () => true,
  uploadImageBuffer,
  deleteObject,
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
    let image = 0
    uploadImageBuffer.mockReset().mockImplementation(async () => {
      const key = `changelog-images/${++image}`
      return { key, url: `/${key}` }
    })
    deleteObject.mockReset()
    await fixture.begin()
    await testDb.insert(principal).values({ id: author.principalId, createdAt: new Date() })
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  const withImages = {
    ...draft,
    contentJson: {
      type: 'doc' as const,
      content: [
        { type: 'image', attrs: { src: 'data:image/png;base64,AQID' } },
        { type: 'image', attrs: { src: 'data:image/png;base64,BAUG' } },
        { type: 'image', attrs: { src: 'data:image/png;base64,AQID' } },
      ],
    },
  }

  it('discards only the uploads from the losing save of an illustrated draft', async () => {
    const first = await createChangelog(withImages, author)
    expect(deleteObject).not.toHaveBeenCalled()
    // Both copies read before either transaction committed. Let the second
    // insert lose its claim in Postgres, then read the saved entry normally.
    const read = vi.spyOn(receipts, 'kvGet').mockResolvedValueOnce(null)
    try {
      const duplicate = await createChangelog(withImages, author)
      expect(duplicate.id).toBe(first.id)
      expect((await createChangelog(withImages, author)).id).toBe(first.id)
      expect(uploadImageBuffer).toHaveBeenCalledTimes(4)
      expect(deleteObject.mock.calls).toEqual([['changelog-images/3'], ['changelog-images/4']])
    } finally {
      read.mockRestore()
    }
  })

  it('keeps the original save error and tries every cleanup if one deletion fails', async () => {
    const failure = new Error('settings temporarily unavailable')
    const language = vi.spyOn(settings, 'getMainLanguage').mockRejectedValueOnce(failure)
    deleteObject.mockRejectedValueOnce(new Error('storage unavailable'))
    try {
      await expect(createChangelog(withImages, author)).rejects.toBe(failure)
      expect(deleteObject.mock.calls).toEqual([['changelog-images/1'], ['changelog-images/2']])
    } finally {
      language.mockRestore()
    }
  })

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
