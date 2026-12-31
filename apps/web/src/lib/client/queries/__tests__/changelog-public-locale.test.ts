/**
 * The portal's changelog list and entry are cached per reader language: a
 * person who switches their language reads the entries again in the new one
 * instead of the cached versions in the old one, and a team edit still drops
 * every language's copy.
 */
import { QueryClient } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChangelogId } from '@quackback/ids'

const mockGetPublic = vi.fn()
const mockListPublic = vi.fn()
vi.mock('@/lib/server/functions/changelog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/functions/changelog')>()),
  getPublicChangelogFn: (...args: unknown[]) => mockGetPublic(...args),
  listPublicChangelogsFn: (...args: unknown[]) => mockListPublic(...args),
}))

const { changelogKeys, publicChangelogQueries } = await import('../changelog')

const ENTRY = 'changelog_01h00000000000000000000000' as ChangelogId

describe('public changelog queries', () => {
  beforeEach(() => {
    mockGetPublic.mockReset().mockImplementation(async () => ({ id: ENTRY, title: 'x' }))
    mockListPublic
      .mockReset()
      .mockImplementation(async () => ({ items: [], nextCursor: null, hasMore: false }))
  })

  it('fetches an entry again when the reader language changes', async () => {
    const client = new QueryClient()
    await client.ensureQueryData(publicChangelogQueries.detail(ENTRY, 'en'))
    await client.ensureQueryData(publicChangelogQueries.detail(ENTRY, 'de'))
    expect(mockGetPublic).toHaveBeenCalledTimes(2)
    await client.ensureQueryData(publicChangelogQueries.detail(ENTRY, 'de'))
    expect(mockGetPublic).toHaveBeenCalledTimes(2)
  })

  it('fetches the list again when the reader language changes', async () => {
    const client = new QueryClient()
    await client.fetchInfiniteQuery(publicChangelogQueries.list('en'))
    await client.fetchInfiniteQuery(publicChangelogQueries.list('fr'))
    expect(mockListPublic).toHaveBeenCalledTimes(2)
  })

  it('keeps every language under the public prefix that team edits invalidate', () => {
    const prefix = changelogKeys.public()
    for (const key of [changelogKeys.publicList('de'), changelogKeys.publicDetail(ENTRY, 'ar')]) {
      expect(key.slice(0, prefix.length)).toEqual([...prefix])
    }
  })
})
