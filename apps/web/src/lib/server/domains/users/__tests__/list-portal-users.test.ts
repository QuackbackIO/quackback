/**
 * Tests for listPortalUsers filter handling.
 *
 * Covers:
 * - Basic pagination and default behavior
 * - Email domain filter
 * - Activity count filters (postCount, voteCount, commentCount)
 * - Custom attribute filters
 * - Segment membership filter
 * - Combination of multiple filters
 * - Sort options
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { PrincipalId } from '@quackback/ids'

// --- Hoisted mock state (available inside vi.mock factories) ---

const { mockIlike, mockEq, mockInArray, mockSql, mockOr, mockAnd, selectCallCount } = vi.hoisted(
  () => ({
    mockIlike: vi.fn(() => 'ilike_result'),
    mockEq: vi.fn(() => 'eq_result'),
    mockInArray: vi.fn(() => 'inArray_result'),
    mockSql: Object.assign(
      vi.fn(() => ({
        as: vi.fn().mockReturnValue('mock_sql_result'),
        mapWith: vi.fn().mockReturnValue('activity_id'),
      })),
      { join: vi.fn(() => ({ kind: 'joined' })), param: vi.fn((value: unknown) => value) }
    ),
    mockOr: vi.fn((...args: unknown[]) => args),
    mockAnd: vi.fn((...args: unknown[]) => args),
    selectCallCount: { count: 0 },
  })
)

// Mock user data that the query chain resolves to
const mockUserRows = [
  {
    principalId: 'principal_1' as PrincipalId,
    userId: 'user_1',
    name: 'Alice',
    email: 'alice@example.com',
    image: null,
    imageKey: null,
    emailVerified: true,
    metadata: null,
    joinedAt: new Date('2024-01-01'),
    postCount: 3,
    commentCount: 5,
    voteCount: 10,
    country: 'US',
    language: { chosen: null, detected: null, identityProvider: null },
  },
]

const mockCountResult = [{ count: 1 }]

// Universal chainable mock for Drizzle query builder
function createChain(resolveValue: unknown = []) {
  const chain: Record<string, unknown> = {}
  for (const m of [
    'select',
    'from',
    'innerJoin',
    'leftJoin',
    'where',
    'orderBy',
    'limit',
    'offset',
    'groupBy',
  ]) {
    chain[m] = vi.fn().mockReturnValue(chain)
  }
  chain.as = vi.fn().mockReturnValue({
    principalId: 'mock_col',
    postCount: 'post_count',
    commentCount: 'comment_count',
    voteCount: 'vote_count',
    userId: 'mock_user_col',
    lastSessionAt: 'last_session_at',
    lastDeviceAt: 'last_device_at',
  })
  chain.then = (resolve: (v: unknown) => void) => {
    resolve(resolveValue)
    return Promise.resolve(resolveValue)
  }
  return chain
}

// The separate activity query returns different counts so the assertion
// below catches a result that accidentally falls back to the first SELECT.
function selectQuery(fields?: unknown) {
  selectCallCount.count++
  if (fields && typeof fields === 'object' && 'id' in fields && 'voteCount' in fields) {
    return createChain([{ id: 'principal_1', postCount: 4, commentCount: 6, voteCount: 11 }])
  }
  if (selectCallCount.count === 1) return createChain(mockUserRows)
  if (selectCallCount.count === 2) return createChain(mockCountResult)
  return createChain([])
}

// Spread the real module first so every table the users domain transitively
// pulls in stays defined, then override the handful this suite asserts on.
vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: {
    select: vi.fn(selectQuery),
    query: {
      user: { findFirst: vi.fn() },
      principal: { findFirst: vi.fn() },
    },
    insert: vi.fn(),
    update: vi.fn(),
  },
  eq: mockEq,
  and: mockAnd,
  or: mockOr,
  ilike: mockIlike,
  inArray: mockInArray,
  isNull: vi.fn(),
  desc: vi.fn(),
  asc: vi.fn(),
  sql: mockSql,
  principal: {
    id: 'principal.id',
    userId: 'principal.user_id',
    role: 'principal.role',
    type: 'principal.type',
    contactEmail: 'principal.contact_email',
    createdAt: 'principal.created_at',
  },
  user: {
    id: 'user.id',
    name: 'user.name',
    email: 'user.email',
    image: 'user.image',
    imageKey: 'user.image_key',
    emailVerified: 'user.email_verified',
    metadata: 'user.metadata',
    createdAt: 'user.created_at',
    updatedAt: 'user.updated_at',
    country: 'user.country',
  },
  posts: { principalId: 'posts.principal_id', deletedAt: 'posts.deleted_at' },
  postComments: {
    principalId: 'post_comments.principal_id',
    deletedAt: 'post_comments.deleted_at',
  },
  postVotes: { principalId: 'post_votes.principal_id' },
  postCommentReactions: { principalId: 'post_comment_reactions.principal_id' },
  conversationMessages: { principalId: 'conversation_messages.principal_id' },
  postStatuses: {},
  boards: {},
  userSegments: {
    principalId: 'user_segments.principal_id',
    segmentId: 'user_segments.segment_id',
  },
  segments: {
    id: 'segments.id',
    name: 'segments.name',
    color: 'segments.color',
    type: 'segments.type',
    deletedAt: 'segments.deleted_at',
  },
  userAttributeDefinitions: 'user_attribute_definitions',
  session: { userId: 'session.user_id', updatedAt: 'session.updated_at' },
  visitorDevices: {
    principalId: 'visitor_devices.principal_id',
    lastSeenAt: 'visitor_devices.last_seen_at',
  },
  isNotNull: () => 'is_not_null_result',
}))

vi.mock('@quackback/ids', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@quackback/ids')>()),
  generateId: vi.fn((p: string) => `${p}_generated123`),
}))

vi.mock('@/lib/shared/errors', () => ({
  NotFoundError: class extends Error {
    code: string
    constructor(c: string, m: string) {
      super(m)
      this.code = c
    }
  },
  ValidationError: class extends Error {
    code: string
    constructor(c: string, m: string) {
      super(m)
      this.code = c
    }
  },
  InternalError: class extends Error {
    code: string
    constructor(c: string, m: string) {
      super(m)
      this.code = c
    }
  },
}))

describe('listPortalUsers', () => {
  beforeEach(async () => {
    selectCallCount.count = 0
    vi.clearAllMocks()

    // Re-wire db.select after clearAllMocks
    const { db } = await import('@/lib/server/db')
    vi.mocked(db.select).mockImplementation((fields) => selectQuery(fields) as never)
  })

  it.each(['users', 'leads'] as const)(
    'uses a single count for the %s badge',
    async (lifecycle) => {
      const { listPortalUsers } = await import('../user.service')
      const { db } = await import('@/lib/server/db')
      vi.mocked(db.select).mockImplementation(() => createChain(mockCountResult) as never)
      const result = await listPortalUsers({ lifecycle }, [], { countOnly: true })
      expect(result).toEqual({ items: [], total: 1, hasMore: false })
      expect(db.select).toHaveBeenCalledTimes(1)
    }
  )

  it('should return paginated results with default params', async () => {
    const { listPortalUsers } = await import('../user.service')
    const result = await listPortalUsers({}, [])

    expect(result).toHaveProperty('items')
    expect(result).toHaveProperty('total')
    expect(result).toHaveProperty('hasMore')
    expect(Array.isArray(result.items)).toBe(true)
  })

  it('should include activity counts in results', async () => {
    const { listPortalUsers } = await import('../user.service')
    const result = await listPortalUsers({}, [])

    const item = result.items[0]
    expect(item).toBeDefined()
    expect(item).toMatchObject({ postCount: 4, commentCount: 6, voteCount: 11 })
  })

  it('should include country in results', async () => {
    const { listPortalUsers } = await import('../user.service')
    const result = await listPortalUsers({}, [])

    expect(result.items[0]?.country).toBe('US')
  })

  it('should include segments array in results', async () => {
    const { listPortalUsers } = await import('../user.service')
    const result = await listPortalUsers({}, [])

    expect(result.items[0]).toBeDefined()
    expect(Array.isArray(result.items[0].segments)).toBe(true)
  })

  it('should filter by email domain using ilike', async () => {
    const { listPortalUsers } = await import('../user.service')
    await listPortalUsers({ emailDomain: 'example.com' }, [])

    expect(mockIlike).toHaveBeenCalledWith('user.email', '%@example.com')
  })

  it('should use sql for activity count filters', async () => {
    const { listPortalUsers } = await import('../user.service')
    await listPortalUsers({ postCount: { op: 'gte', value: 5 } }, [])

    // sql is called for COALESCE and comparison expressions
    expect(mockSql).toHaveBeenCalled()
  })

  it('should accept all activity count operators', async () => {
    const { listPortalUsers } = await import('../user.service')

    for (const op of ['gt', 'gte', 'lt', 'lte', 'eq'] as const) {
      selectCallCount.count = 0
      await expect(listPortalUsers({ postCount: { op, value: 3 } }, [])).resolves.toBeDefined()
    }
  })

  it('should filter by segment membership using inArray', async () => {
    const { listPortalUsers } = await import('../user.service')
    // The segment filter's subquery is built with a select of its own first.
    selectCallCount.count = -1
    await listPortalUsers(
      {
        segmentIds: ['seg_123' as unknown as import('@quackback/ids').SegmentId],
      },
      ['segment.view']
    )

    expect(mockInArray).toHaveBeenCalled()
  })

  it('should use sql for custom attribute eq filter', async () => {
    const { listPortalUsers } = await import('../user.service')
    await listPortalUsers(
      {
        customAttrs: [{ key: 'plan', op: 'eq', value: 'enterprise' }],
      },
      []
    )

    expect(mockSql).toHaveBeenCalled()
  })

  it('should handle all custom attribute operators', async () => {
    const { listPortalUsers } = await import('../user.service')

    for (const op of [
      'eq',
      'neq',
      'contains',
      'starts_with',
      'ends_with',
      'gt',
      'gte',
      'lt',
      'lte',
      'is_set',
      'is_not_set',
    ]) {
      selectCallCount.count = 0
      await expect(
        listPortalUsers({ customAttrs: [{ key: 'test', op, value: 'val' }] }, [])
      ).resolves.toBeDefined()
    }
  })

  it('should handle multiple custom attribute filters', async () => {
    const { listPortalUsers } = await import('../user.service')
    const result = await listPortalUsers(
      {
        customAttrs: [
          { key: 'plan', op: 'eq', value: 'enterprise' },
          { key: 'mrr', op: 'gt', value: '500' },
          { key: 'active', op: 'is_set', value: '' },
        ],
      },
      []
    )

    expect(result.items).toBeDefined()
  })

  it('should filter by verified status', async () => {
    const { listPortalUsers } = await import('../user.service')
    await listPortalUsers({ verified: true }, [])

    expect(mockEq).toHaveBeenCalledWith('user.email_verified', true)
  })

  it('should filter by search term on name and email', async () => {
    const { listPortalUsers } = await import('../user.service')
    await listPortalUsers({ search: 'alice' }, [])

    expect(mockIlike).toHaveBeenCalledWith('user.name', '%alice%')
    expect(mockIlike).toHaveBeenCalledWith('user.email', '%alice%')
    expect(mockOr).toHaveBeenCalled()
  })

  it('should handle all sort options without error', async () => {
    const { listPortalUsers } = await import('../user.service')

    for (const sort of [
      'newest',
      'oldest',
      'most_active',
      'most_posts',
      'most_comments',
      'most_votes',
      'name',
    ] as const) {
      selectCallCount.count = 0
      await expect(listPortalUsers({ sort }, [])).resolves.toBeDefined()
    }
  })

  it('should use sql for date range filters', async () => {
    const { listPortalUsers } = await import('../user.service')
    await listPortalUsers(
      {
        dateFrom: new Date('2024-01-01'),
        dateTo: new Date('2024-12-31'),
      },
      []
    )

    expect(mockSql).toHaveBeenCalled()
  })

  it('should compute hasMore correctly', async () => {
    const { listPortalUsers } = await import('../user.service')
    const result = await listPortalUsers({ page: 1, limit: 20 }, [])

    // total=1, page=1, limit=20 → 1*20=20 > 1 → hasMore=false
    expect(result.hasMore).toBe(false)
  })

  it('should combine multiple filter types', async () => {
    const { listPortalUsers } = await import('../user.service')
    await listPortalUsers(
      {
        search: 'test',
        emailDomain: 'example.com',
        verified: true,
        postCount: { op: 'gte', value: 3 },
      },
      []
    )

    expect(mockIlike).toHaveBeenCalled()
    expect(mockEq).toHaveBeenCalled()
    expect(mockSql).toHaveBeenCalled()
  })

  it('should default to page 1 with limit 20', async () => {
    const { listPortalUsers } = await import('../user.service')
    const result = await listPortalUsers({}, [])

    expect(result.total).toBe(1)
    expect(result.items).toHaveLength(1)
  })
})

describe('listPortalUsers lifecycle filter', () => {
  beforeEach(() => {
    selectCallCount.count = 0
    mockEq.mockClear()
  })

  it('defaults to identified users (type=user)', async () => {
    const { listPortalUsers } = await import('../user.service')
    await listPortalUsers({}, [])
    expect(mockEq).toHaveBeenCalledWith('principal.type', 'user')
    expect(mockEq).not.toHaveBeenCalledWith('principal.type', 'anonymous')
  })

  it('selects engaged anonymous principals for leads', async () => {
    const { listPortalUsers } = await import('../user.service')
    await listPortalUsers({ lifecycle: 'leads' }, [])
    expect(mockEq).toHaveBeenCalledWith('principal.type', 'anonymous')
    expect(mockEq).not.toHaveBeenCalledWith('principal.type', 'user')
  })

  // A lead is engaged, not merely anonymous: the leads view must carry the
  // engagement predicate (authored content or a volunteered contact email)
  // so idle minted sessions (visitors) never appear in the directory.
  // The tagged-template mock receives (strings, ...values); collect the
  // literal SQL skeletons so assertions can probe for the predicate shape.
  function sqlSkeletons(): string[] {
    return (mockSql.mock.calls as unknown as unknown[][])
      .map((call) => (Array.isArray(call[0]) ? (call[0] as string[]).join('') : ''))
      .filter((skeleton) => skeleton.includes('EXISTS (SELECT 1 FROM'))
  }

  it('gates the leads view on engagement, not mere anonymity', async () => {
    mockSql.mockClear()
    const { listPortalUsers } = await import('../user.service')
    await listPortalUsers({ lifecycle: 'leads' }, [])
    const skeletons = sqlSkeletons()
    expect(skeletons).toHaveLength(1)
    expect(skeletons[0]).toContain('IS NOT NULL')
    // one probe per authored-content table: messages, posts, votes, comments, reactions
    expect(skeletons[0].match(/EXISTS \(SELECT 1 FROM/g)).toHaveLength(5)
  })

  it('does not apply the engagement predicate to the users view', async () => {
    mockSql.mockClear()
    const { listPortalUsers } = await import('../user.service')
    await listPortalUsers({}, [])
    expect(sqlSkeletons()).toHaveLength(0)
  })
})
