/**
 * Tests for the CSV import batch pipeline (§I1/§I2): the auto-tag wiring
 * (every post a commit run creates also carries the run's batch tag) and
 * source-id idempotence (a matched external link updates instead of
 * duplicating).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createId, type PrincipalId } from '@quackback/ids'
import { PgDialect } from 'drizzle-orm/pg-core'

const hoisted = vi.hoisted(() => ({
  findFirstPostStatuses: vi.fn(),
  findManyPostStatuses: vi.fn(),
  findManyPostTags: vi.fn(),
  findManyBoards: vi.fn(),
  findManyPostExternalLinks: vi.fn(),
  insertValues: vi.fn(),
  onConflictDoNothing: vi.fn(),
  transaction: vi.fn(),
  execute: vi.fn(),
  deleteWhere: vi.fn(),
  deletedPosts: vi.fn(),
}))

vi.mock('@/lib/server/db', async () => ({
  sql: (await import('drizzle-orm')).sql,
  db: {
    query: {
      postStatuses: {
        findFirst: hoisted.findFirstPostStatuses,
        findMany: hoisted.findManyPostStatuses,
      },
      postTags: {
        findMany: hoisted.findManyPostTags,
      },
      boards: {
        findMany: hoisted.findManyBoards,
      },
      postExternalLinks: {
        findMany: hoisted.findManyPostExternalLinks,
      },
    },
    insert: (_table: unknown) => ({
      values: (...args: unknown[]) => {
        hoisted.insertValues(...args)
        return { onConflictDoNothing: hoisted.onConflictDoNothing }
      },
    }),
    transaction(fn: (tx: unknown) => Promise<void>) {
      hoisted.transaction()
      return fn({ ...this, execute: hoisted.execute })
    },
    delete: (_table: unknown) => ({
      where: hoisted.deleteWhere,
    }),
    // Which matched posts are deleted: the only plain select in a batch.
    select: () => ({ from: () => ({ where: hoisted.deletedPosts }) }),
  },
  posts: { id: 'posts.id' },
  principal: { id: 'principal.id' },
  boards: {},
  postTags: {},
  postTagAssignments: { postId: 'post_tag_assignments.post_id' },
  postStatuses: { isDefault: 'is_default', slug: 'slug' },
  postExternalLinks: { integrationType: 'integration_type', externalId: 'external_id' },
  postVotes: { postId: 'post_votes.post_id', sourceType: 'post_votes.source_type' },
  eq: (...args: unknown[]) => ({ eq: args }),
  and: (...args: unknown[]) => ({ and: args }),
  inArray: (...args: unknown[]) => ({ inArray: args }),
  isNull: (...args: unknown[]) => ({ isNull: args }),
  isNotNull: (...args: unknown[]) => ({ isNotNull: args }),
}))

import { processBatch } from '../import-service'
import type { ImportUserResolver } from '../user-resolver'

function postUpdates() {
  const dialect = new PgDialect()
  return hoisted.execute.mock.calls
    .map(([statement]) => dialect.sqlToQuery(statement))
    .filter((query) => /^\s*update\b/i.test(query.sql))
}

function fakeResolver(principalId: PrincipalId): ImportUserResolver {
  return {
    preload: vi.fn(),
    resolve: vi.fn().mockResolvedValue(principalId),
    flushPendingCreates: vi.fn().mockResolvedValue(0),
    get pendingCount() {
      return 0
    },
  } as unknown as ImportUserResolver
}

/** Resolves each distinct email to its own principal id, for voter tests. */
function emailKeyedResolver(fallback: PrincipalId): ImportUserResolver {
  const byEmail = new Map<string, PrincipalId>()
  return {
    preload: vi.fn(),
    resolve: vi.fn(async (email: string | null) => {
      if (!email) return fallback
      if (!byEmail.has(email)) byEmail.set(email, `principal_${email}` as PrincipalId)
      return byEmail.get(email)!
    }),
    flushPendingCreates: vi.fn().mockResolvedValue(0),
    get pendingCount() {
      return 0
    },
  } as unknown as ImportUserResolver
}

/** Resolves each distinct author name (when email is empty) to its own principal. */
function nameKeyedResolver(fallback: PrincipalId): ImportUserResolver {
  const byName = new Map<string, PrincipalId>()
  return {
    preload: vi.fn(),
    resolve: vi.fn(async (email: string | null, name: string | null) => {
      if (email) return fallback
      const trimmed = name?.trim()
      if (!trimmed) return fallback
      const key = trimmed.toLowerCase()
      if (!byName.has(key)) byName.set(key, `principal_${key}` as PrincipalId)
      return byName.get(key)!
    }),
    flushPendingCreates: vi.fn().mockResolvedValue(0),
    get pendingCount() {
      return byName.size
    },
  } as unknown as ImportUserResolver
}

describe('processBatch', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    hoisted.findFirstPostStatuses.mockResolvedValue(undefined)
    hoisted.findManyPostStatuses.mockResolvedValue([])
    hoisted.findManyPostTags.mockResolvedValue([])
    hoisted.findManyBoards.mockResolvedValue([])
    hoisted.findManyPostExternalLinks.mockResolvedValue([])
    hoisted.onConflictDoNothing.mockResolvedValue(undefined)
    hoisted.execute.mockResolvedValue(undefined)
    hoisted.deleteWhere.mockResolvedValue(undefined)
    hoisted.deletedPosts.mockResolvedValue([])
  })

  describe('name-only authors', () => {
    it('attributes a name-only row to the resolved author, not the importer', async () => {
      const rows = [{ title: 'Row one', content: 'Body one', author_name: 'Jane Doe' }]

      await processBatch(
        rows,
        'board_1' as never,
        0,
        nameKeyedResolver('principal_fallback' as PrincipalId)
      )

      const postsInsert = hoisted.insertValues.mock.calls[0][0] as { principalId: string }[]
      expect(postsInsert[0].principalId).toBe('principal_jane doe')
    })

    it('skips a row with neither author_name nor author_email', async () => {
      const result = await processBatch(
        [{ title: 'Row one', content: 'Body one' }],
        'board_1' as never,
        0,
        fakeResolver('principal_fallback' as PrincipalId)
      )

      expect(result.imported).toBe(0)
      expect(result.skipped).toBe(1)
      expect(result.errors).toEqual([
        { row: 1, message: 'Author name or email is required', field: 'author_name' },
      ])
      expect(hoisted.insertValues).not.toHaveBeenCalled()
    })
  })

  describe('batch auto-tag', () => {
    it('applies the batch tag to every created post alongside its own tags', async () => {
      const rows = [{ title: 'Row one', content: 'Body one', tags: 'feature', author_name: 'Jane' }]

      await processBatch(
        rows,
        'board_1' as never,
        0,
        fakeResolver('principal_fallback' as PrincipalId),
        'post_tag_batch' as never
      )

      // First insert() call is the new tag ("feature"); the assignments insert
      // is the last insert() call and must include the batch tag for the post.
      const assignmentsCall = hoisted.insertValues.mock.calls.at(-1)![0] as {
        postId: string
        tagId: string
      }[]
      expect(assignmentsCall).toEqual(
        expect.arrayContaining([expect.objectContaining({ tagId: 'post_tag_batch' })])
      )
    })

    it('omits the batch tag entirely when none is passed (dry-run / legacy path)', async () => {
      const rows = [{ title: 'Row one', content: 'Body one', author_name: 'Jane' }]

      await processBatch(
        rows,
        'board_1' as never,
        0,
        fakeResolver('principal_fallback' as PrincipalId)
      )

      // No row tags and no batch tag: the assignments insert never runs, so
      // only the posts insert happens (no tags to create either).
      expect(hoisted.insertValues).toHaveBeenCalledTimes(1)
    })
  })

  describe('taxonomy auto-creation (template CSV flow)', () => {
    it('creates unknown statuses and boards, then points rows at them', async () => {
      hoisted.findManyBoards.mockResolvedValue([
        { id: 'board_default', slug: 'default', name: 'Default' },
      ])
      const rows = [
        {
          title: 'Row one',
          content: 'Body one',
          status: 'In Progress',
          board: 'Feature Requests',
          author_name: 'Jane',
        },
      ]

      const result = await processBatch(
        rows,
        'board_default' as never,
        0,
        fakeResolver('principal_fallback' as PrincipalId)
      )

      expect(result.createdStatuses).toEqual(['In Progress'])
      expect(result.createdBoards).toEqual(['Feature Requests'])

      // Board insert happens first, then the status insert, then the post.
      const boardInsert = hoisted.insertValues.mock.calls[0][0]
      expect(boardInsert).toMatchObject({ name: 'Feature Requests', slug: 'feature-requests' })
      const statusInsert = hoisted.insertValues.mock.calls[1][0]
      expect(statusInsert).toMatchObject({
        name: 'In Progress',
        slug: 'in-progress',
        category: 'active',
      })
      const postInsert = hoisted.insertValues.mock.calls[2][0][0]
      expect(postInsert.boardId).toBe(boardInsert.id)
      expect(postInsert.statusId).toBe(statusInsert.id)
    })

    it('matches existing taxonomy by name or slugified value instead of creating', async () => {
      hoisted.findManyPostStatuses.mockResolvedValue([
        { id: 'status_open', slug: 'open', category: 'active', name: 'Open', position: 0 },
      ])
      hoisted.findManyBoards.mockResolvedValue([{ id: 'board_bugs', slug: 'bugs', name: 'Bugs' }])
      const rows = [
        { title: 'A', content: 'Body', status: 'Open', board: 'Bugs', author_name: 'Jane' },
        { title: 'B', content: 'Body', status: 'open', board: 'bugs', author_name: 'Jane' },
      ]

      const result = await processBatch(
        rows,
        'board_bugs' as never,
        0,
        fakeResolver('principal_fallback' as PrincipalId)
      )

      expect(result.createdStatuses).toEqual([])
      expect(result.createdBoards).toEqual([])
      // Both posts inserted, no board/status inserts.
      const [first, second] = hoisted.insertValues.mock.calls[0][0]
      expect(first.statusId).toBe('status_open')
      expect(second.statusId).toBe('status_open')
      expect(first.boardId).toBe('board_bugs')
      expect(second.boardId).toBe('board_bugs')
    })
  })

  describe('source-id idempotence', () => {
    it('creates a new post and an external link when the source_id has not been seen before', async () => {
      hoisted.findManyPostExternalLinks.mockResolvedValue([])
      const rows = [
        { title: 'Row one', content: 'Body one', source_id: 'ext-1', author_name: 'Jane' },
      ]

      const result = await processBatch(
        rows,
        'board_1' as never,
        0,
        fakeResolver('principal_fallback' as PrincipalId)
      )

      expect(result.imported).toBe(1)
      expect(result.updated).toBe(0)
      // posts insert + post_external_links insert
      const postExternalLinkCall = hoisted.insertValues.mock.calls.find((call) => {
        const arg = call[0] as { integrationType?: string }[] | { integrationType?: string }
        return Array.isArray(arg)
          ? arg.some((row) => row.integrationType === 'import')
          : arg.integrationType === 'import'
      })
      expect(postExternalLinkCall).toBeDefined()
    })

    it.each(['40P01', '55P03'])(
      'retries a replacement after %s without inserting the new post twice',
      async (code) => {
        hoisted.findManyPostExternalLinks.mockResolvedValue([
          { externalId: 'a', postId: createId('post') },
          { externalId: 'b', postId: createId('post') },
        ])
        // The tag delete fails after the update. Both belong to the aborted transaction.
        hoisted.deleteWhere.mockRejectedValueOnce({ cause: { code } })

        const result = await processBatch(
          [
            { title: 'New post', content: 'New', author_name: 'Jane' },
            { title: 'Update A', content: 'A', source_id: 'a', author_name: 'Jane' },
            { title: 'Update B', content: 'B', source_id: 'b', author_name: 'Jane' },
          ],
          'board_1' as never,
          0,
          fakeResolver('principal_fallback' as PrincipalId)
        )

        expect(result).toMatchObject({ imported: 1, updated: 2, errors: [] })
        expect(hoisted.insertValues).toHaveBeenCalledTimes(1)
        expect(hoisted.transaction).toHaveBeenCalledTimes(2)
        expect(postUpdates()).toHaveLength(2)
        expect(hoisted.deleteWhere).toHaveBeenCalledTimes(2)
      }
    )

    it('updates the existing post instead of creating a duplicate when source_id matches', async () => {
      hoisted.findManyPostExternalLinks.mockResolvedValue([
        { externalId: 'ext-1', postId: createId('post') },
      ])
      const rows = [
        {
          title: 'Updated title',
          content: 'Updated body',
          source_id: 'ext-1',
          author_name: 'Jane',
        },
      ]

      const result = await processBatch(
        rows,
        'board_1' as never,
        0,
        fakeResolver('principal_fallback' as PrincipalId)
      )

      expect(result.imported).toBe(0)
      expect(result.updated).toBe(1)
      const [query] = postUpdates()
      expect(query.params).toEqual(expect.arrayContaining(['Updated title', 'Updated body']))
      expect(hoisted.deleteWhere).toHaveBeenCalled()
    })
  })

  describe('real voter import (§I3)', () => {
    it('creates real post_votes rows and sets voteCount from the deduped voter count', async () => {
      hoisted.findManyPostExternalLinks.mockResolvedValue([])
      const rows = [
        {
          title: 'Dark mode',
          content: 'Please',
          source_id: 'idea-1',
          vote_count: '99',
          author_name: 'Jane',
        },
      ]
      const voters = {
        'idea-1': [
          { email: 'alice@example.com' },
          { email: 'bob@example.com' },
          { email: 'alice@example.com' }, // duplicate email, deduped
        ],
      }

      const result = await processBatch(
        rows,
        'board_1' as never,
        0,
        emailKeyedResolver('principal_fallback' as PrincipalId),
        undefined,
        voters
      )

      expect(result.imported).toBe(1)
      // vote_count column (99) is ignored in favor of the real, deduped count.
      const postInsertCall = hoisted.insertValues.mock.calls.find((call) => {
        const arg = call[0] as { title?: string }[]
        return Array.isArray(arg) && arg[0]?.title === 'Dark mode'
      })!
      expect((postInsertCall[0] as { voteCount: number }[])[0].voteCount).toBe(2)

      const voteInsertCall = hoisted.insertValues.mock.calls.find((call) => {
        const arg = call[0] as { sourceType?: string }[]
        return Array.isArray(arg) && arg[0]?.sourceType === 'import'
      })
      expect(voteInsertCall).toBeDefined()
      const voteRows = voteInsertCall![0] as { principalId: string }[]
      expect(voteRows).toHaveLength(2)
    })

    it('falls back to vote-count backfill when no voters entry exists for the row', async () => {
      hoisted.findManyPostExternalLinks.mockResolvedValue([])
      const rows = [
        {
          title: 'No voters here',
          content: 'Body',
          source_id: 'idea-2',
          vote_count: '5',
          author_name: 'Jane',
        },
      ]

      await processBatch(
        rows,
        'board_1' as never,
        0,
        emailKeyedResolver('principal_fallback' as PrincipalId),
        undefined,
        { 'idea-1': [{ email: 'alice@example.com' }] } // keyed to a different row
      )

      const postInsertCall = hoisted.insertValues.mock.calls.find((call) => {
        const arg = call[0] as { title?: string }[]
        return Array.isArray(arg) && arg[0]?.title === 'No voters here'
      })!
      expect((postInsertCall[0] as { voteCount: number }[])[0].voteCount).toBe(5)
    })

    it('replaces prior import-sourced votes when updating a matched row', async () => {
      hoisted.findManyPostExternalLinks.mockResolvedValue([
        { externalId: 'idea-1', postId: createId('post') },
      ])
      const rows = [
        { title: 'Dark mode v2', content: 'Please', source_id: 'idea-1', author_name: 'Jane' },
      ]
      const voters = { 'idea-1': [{ email: 'carol@example.com' }] }

      const result = await processBatch(
        rows,
        'board_1' as never,
        0,
        emailKeyedResolver('principal_fallback' as PrincipalId),
        undefined,
        voters
      )

      expect(result.updated).toBe(1)
      const [query] = postUpdates()
      expect(query.params).toContain(1)
      expect(hoisted.deleteWhere).toHaveBeenCalled()
      const voteInsertCall = hoisted.insertValues.mock.calls.find((call) => {
        const arg = call[0] as { sourceType?: string }[]
        return Array.isArray(arg) && arg[0]?.sourceType === 'import'
      })
      expect(voteInsertCall).toBeDefined()
    })

    it('skips voters that have neither email nor name rather than attributing them to the importer', async () => {
      hoisted.findManyPostExternalLinks.mockResolvedValue([])
      const rows = [
        { title: 'Dark mode', content: 'Please', source_id: 'idea-1', author_name: 'Jane' },
      ]
      const voters = {
        'idea-1': [{ email: 'alice@example.com' }, { email: '', name: '' }],
      }

      await processBatch(
        rows,
        'board_1' as never,
        0,
        emailKeyedResolver('principal_fallback' as PrincipalId),
        undefined,
        voters
      )

      const voteInsertCall = hoisted.insertValues.mock.calls.find((call) => {
        const arg = call[0] as { sourceType?: string }[]
        return Array.isArray(arg) && arg[0]?.sourceType === 'import'
      })
      const voteRows = voteInsertCall![0] as { principalId: string }[]
      expect(voteRows).toHaveLength(1)
      expect(voteRows[0].principalId).toBe('principal_alice@example.com')
    })
  })
})
