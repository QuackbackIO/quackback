import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { PrincipalId } from '@quackback/ids'
import { randomUUID } from 'node:crypto'
import { RateLimitError } from '@/lib/shared/errors'
import {
  cleanupWorkspaces,
  closeHarness,
  ensureKvSchema,
  testDb,
  withRealWorkspace,
  workspacePair,
} from '@/lib/server/kv/__tests__/harness'

// --- Mock: capture handlers registered via createServerFn ---

type AnyHandler = (args: { data: Record<string, unknown> }) => Promise<unknown>

const publicPostsHandlers: AnyHandler[] = []
const commentsHandlers: AnyHandler[] = []

// Track which module is being imported to route handlers correctly
let currentHandlerTarget: AnyHandler[] = publicPostsHandlers

vi.mock('@tanstack/react-start', () => ({
  createServerOnlyFn: <T>(fn: T) => fn,
  createServerFn: () => {
    const chain = {
      validator() {
        return chain
      },
      handler(fn: AnyHandler) {
        currentHandlerTarget.push(fn)
        return chain
      },
    }
    return chain
  },
}))

// --- Mock: auth helpers ---

const mockRequireAuth = vi.fn()

vi.mock('@/lib/server/functions/auth-helpers', () => ({
  requireAuth: (...args: unknown[]) => mockRequireAuth(...args),
  getOptionalAuth: vi.fn(),
  hasAuthCredentials: vi.fn().mockReturnValue(false),
  hasSessionCookie: vi.fn().mockReturnValue(false),
  policyActorFromAuth: vi.fn(async () => ({
    principalId: null,
    role: null,
    principalType: 'anonymous' as const,
    segmentIds: new Set(),
  })),
}))

// --- Mock: settings service (dynamic import target for toggleVoteFn and createCommentFn) ---

const mockGetPortalConfig = vi.fn()

vi.mock('@/lib/server/domains/settings/settings.service', () => ({
  getPortalConfig: () => mockGetPortalConfig(),
}))

// --- Mock: portal-access resolver ---
// public-posts.ts imports `./portal-access`, which itself registers
// `createServerFn` handlers. Without this mock those registrations would land
// in the shared handler array and shift the hard-coded indices below. The
// resolver defaults to `granted: true` so the guarded functions behave as on
// a public portal.

vi.mock('@/lib/server/functions/portal-access', () => ({
  resolvePortalAccessForRequest: vi.fn(async () => ({ granted: true, reason: 'public' })),
}))

// --- Mock: dependencies for toggleVoteFn ---

const mockVoteOnPost = vi.fn()
const mockCheckAnonVoteRateLimit = vi.fn().mockResolvedValue(true)
const mockChargePost = vi.fn().mockResolvedValue(undefined)
const mockPrepareAnonPostCharge = vi.fn().mockResolvedValue(mockChargePost)
const mockAnonVoteRetryAfter = vi.fn().mockResolvedValue(900)

vi.mock('@/lib/server/domains/posts/post.voting', () => ({
  voteOnPost: (...args: unknown[]) => mockVoteOnPost(...args),
  blockedVoteToggle: async () => null,
}))

// The per-post audience gate inside toggleVoteFn dynamically imports
// post.access (which reaches into the DB). Stub it so the existing
// anonymous-feature-flag tests stay focused on what they assert.
vi.mock('@/lib/server/domains/posts/post.access', () => ({
  assertPostViewable: vi.fn().mockResolvedValue(undefined),
  assertPostVotable: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/lib/server/utils/anon-rate-limit', () => ({
  checkAnonVoteRateLimit: (...args: unknown[]) => mockCheckAnonVoteRateLimit(...args),
  prepareAnonPostCharge: (...args: unknown[]) => mockPrepareAnonPostCharge(...args),
  anonVoteRetryAfter: (...args: unknown[]) => mockAnonVoteRetryAfter(...args),
}))

// The forwarding header is client-supplied and must not decide the address the
// anonymous limits key on; the socket peer does (no trusted proxy hops here).
vi.mock('@tanstack/react-start/server', () => ({
  getRequestHeaders: () => new Headers({ 'x-forwarded-for': '1.2.3.4' }),
  getRequestIP: () => '203.0.113.5',
}))

// --- Mock: dependencies for createPublicPostFn ---

const mockGetPublicBoardById = vi.fn()
const mockGetMemberByUser = vi.fn()
const mockGetDefaultStatus = vi.fn()
const mockGetSettings = vi.fn()
const mockCreatePost = vi.fn()

vi.mock('@/lib/server/domains/boards/board.public', () => ({
  getPublicBoardById: (...args: unknown[]) => mockGetPublicBoardById(...args),
}))

vi.mock('@/lib/server/domains/principals/principal.service', () => ({
  getMemberByUser: (...args: unknown[]) => mockGetMemberByUser(...args),
}))

// No one here is blocked; blocked-person-actions.db.test.ts drives the guard.
vi.mock('@/lib/server/domains/principals/blocking', () => ({
  assertNotBlocked: async () => undefined,
}))

vi.mock('@/lib/server/domains/statuses/status.service', () => ({
  getDefaultStatus: () => mockGetDefaultStatus(),
}))

vi.mock('@/lib/server/functions/workspace', () => ({
  getSettings: () => mockGetSettings(),
}))

vi.mock('@/lib/server/domains/posts/post.service', () => ({
  createPost: (...args: unknown[]) => mockCreatePost(...args),
}))

// Reporter snapshot: no snapshot keys unless a test sets them; the merge is real.
const snapshot = vi.hoisted(() => ({
  targets: [] as { key: string; fieldType: string; options: null }[],
  userMetadata: null as string | null,
}))
vi.mock('@/lib/server/domains/users/reporter-snapshot', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/server/domains/users/reporter-snapshot')>()
  return {
    ...actual,
    loadSnapshotTargets: async () => snapshot.targets,
    loadPrincipalMetadata: async () => snapshot.userMetadata,
  }
})

vi.mock('@/lib/server/sanitize-tiptap', () => ({
  sanitizeTiptapContent: (v: unknown) => v,
}))

// Settles a search's word mode with a probe query; a pass-through here.
vi.mock('@/lib/server/domains/posts/post.public.search', () => ({
  withPublicSearchMode: async <T>(params: T) => ({ ...params, searchMode: 'all' }),
}))
vi.mock('@/lib/server/domains/posts/post.public', () => ({
  listPublicPosts: vi.fn(),
  getAllUserVotedPostIds: vi.fn(),
  getPublicRoadmapPostsPaginated: vi.fn(),
  getVoteAndSubscriptionStatus: vi.fn(),
}))

vi.mock('@/lib/server/domains/posts/post.permissions', () => ({
  getPostPermissions: vi.fn(),
}))

vi.mock('@/lib/server/domains/posts/post.user-actions', () => ({
  userEditPost: vi.fn(),
  softDeletePost: vi.fn(),
}))

vi.mock('@/lib/server/domains/roadmaps/roadmap.service', () => ({
  listPublicRoadmaps: vi.fn(),
  getPublicRoadmapPosts: vi.fn(),
}))

// --- Mock: dependencies for createCommentFn ---

const mockCreateComment = vi.fn()

vi.mock('@/lib/server/domains/comments/comment.service', () => ({
  createComment: (...args: unknown[]) => mockCreateComment(...args),
  deleteComment: vi.fn(),
}))

vi.mock('@/lib/server/domains/comments/comment.reactions', () => ({
  addReaction: vi.fn(),
  removeReaction: vi.fn(),
}))

vi.mock('@/lib/server/domains/comments/comment.permissions', () => ({
  canDeleteComment: vi.fn(),
  canEditComment: vi.fn(),
  softDeleteComment: vi.fn(),
  userEditComment: vi.fn(),
}))

vi.mock('@/lib/server/domains/comments/comment.pin', () => ({
  canPinComment: vi.fn(),
  pinComment: vi.fn(),
  restoreComment: vi.fn(),
  unpinComment: vi.fn(),
}))

vi.mock('@/lib/server/domains/activity/activity.service', () => ({
  createActivity: vi.fn(),
}))

vi.mock('@/lib/shared/roles', () => ({
  isTeamMember: vi.fn(),
}))

// --- Handler indices ---
// public-posts.ts: 0=listPublicPosts, 1=getPostPermissions, 2=userEditPost,
//   3=userDeletePost, 4=toggleVote, 5=createPublicPost, ...
const TOGGLE_VOTE = 4
const CREATE_PUBLIC_POST = 5

// comments.ts: 0=createComment, ...
const CREATE_COMMENT = 0

let toggleVoteHandler: AnyHandler
let createPublicPostHandler: AnyHandler
let createCommentHandler: AnyHandler

beforeEach(async () => {
  vi.clearAllMocks()
  mockCheckAnonVoteRateLimit.mockResolvedValue(true)
  mockPrepareAnonPostCharge.mockResolvedValue(mockChargePost)

  if (publicPostsHandlers.length === 0) {
    currentHandlerTarget = publicPostsHandlers
    await import('../public-posts')
  }
  if (commentsHandlers.length === 0) {
    currentHandlerTarget = commentsHandlers
    await import('../comments')
  }

  toggleVoteHandler = publicPostsHandlers[TOGGLE_VOTE]
  createPublicPostHandler = publicPostsHandlers[CREATE_PUBLIC_POST]
  createCommentHandler = commentsHandlers[CREATE_COMMENT]
})

// --- Shared fixtures ---

const ANON_PRINCIPAL = {
  id: 'principal_anon123' as PrincipalId,
  type: 'anonymous' as const,
  role: 'user' as const,
}

const ANON_AUTH = {
  principal: ANON_PRINCIPAL,
  user: { id: 'user_anon123', email: 'anon@anon.quackback.io', name: null, image: null },
}

const USER_PRINCIPAL = {
  id: 'principal_user456' as PrincipalId,
  type: 'user' as const,
  role: 'user' as const,
}

const USER_AUTH = {
  principal: USER_PRINCIPAL,
  user: { id: 'user_456', email: 'test@example.com', name: 'Test User', image: null },
}

// ============================================
// toggleVoteFn — anonymous voting feature flag
// ============================================

describe('toggleVoteFn anonymous feature flag', () => {
  it('allows anonymous vote when allowAnonymous is enabled', async () => {
    mockRequireAuth.mockResolvedValue(ANON_AUTH)
    mockGetSettings.mockResolvedValue({ portalConfig: { features: { allowAnonymous: true } } })
    mockVoteOnPost.mockResolvedValue({ voted: true, voteCount: 5 })

    const result = await toggleVoteHandler({ data: { postId: 'post_123' } })

    expect(result).toEqual({ voted: true, voteCount: 5 })
    expect(mockVoteOnPost).toHaveBeenCalledWith('post_123', ANON_PRINCIPAL.id, undefined)
  })

  it('blocks anonymous vote when allowAnonymous is disabled', async () => {
    mockRequireAuth.mockResolvedValue(ANON_AUTH)
    mockGetSettings.mockResolvedValue({ portalConfig: { features: { allowAnonymous: false } } })

    await expect(toggleVoteHandler({ data: { postId: 'post_123' } })).rejects.toThrow(
      'Anonymous interaction is not enabled'
    )
    expect(mockVoteOnPost).not.toHaveBeenCalled()
  })

  it('blocks anonymous vote when features config is missing (fail closed)', async () => {
    mockRequireAuth.mockResolvedValue(ANON_AUTH)
    mockGetSettings.mockResolvedValue({ portalConfig: {} })

    await expect(toggleVoteHandler({ data: { postId: 'post_123' } })).rejects.toThrow(
      'Anonymous interaction is not enabled'
    )
    expect(mockVoteOnPost).not.toHaveBeenCalled()
  })

  it('allows non-anonymous users to vote regardless of feature flag', async () => {
    mockRequireAuth.mockResolvedValue(USER_AUTH)
    mockVoteOnPost.mockResolvedValue({ voted: true, voteCount: 3 })

    const result = await toggleVoteHandler({ data: { postId: 'post_123' } })

    expect(result).toEqual({ voted: true, voteCount: 3 })
    expect(mockGetSettings).not.toHaveBeenCalled()
  })
})

// ============================================
// createPublicPostFn — anonymous posting feature flag
// ============================================

describe('createPublicPostFn anonymous feature flag', () => {
  const POST_DATA = {
    boardId: 'board_123',
    title: 'Test Post',
    content: 'Some content',
  }

  const MOCK_BOARD = {
    id: 'board_123',
    name: 'General',
    slug: 'general',
  }
  const MOCK_STATUS = { id: 'post_status_123' }
  const MOCK_POST = {
    id: 'post_new',
    title: 'Test Post',
    content: 'Some content',
    statusId: 'post_status_123',
    voteCount: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
  }

  function setupPostMocks(portalConfig: Record<string, unknown>) {
    mockGetPublicBoardById.mockResolvedValue(MOCK_BOARD)
    mockGetMemberByUser.mockResolvedValue(null)
    mockGetDefaultStatus.mockResolvedValue(MOCK_STATUS)
    mockGetSettings.mockResolvedValue({
      id: 'ws_1',
      portalConfig,
    })
    mockCreatePost.mockResolvedValue(MOCK_POST)
  }

  it('allows anonymous post when allowAnonymous is enabled', async () => {
    mockRequireAuth.mockResolvedValue(ANON_AUTH)
    setupPostMocks({ features: { allowAnonymous: true } })

    const result = (await createPublicPostHandler({ data: POST_DATA })) as Record<string, unknown>

    expect(result).toHaveProperty('id', 'post_new')
    expect(mockCreatePost).toHaveBeenCalled()
  })

  it('blocks anonymous post when allowAnonymous is disabled', async () => {
    mockRequireAuth.mockResolvedValue(ANON_AUTH)
    setupPostMocks({ features: { allowAnonymous: false } })

    await expect(createPublicPostHandler({ data: POST_DATA })).rejects.toThrow(
      'Anonymous interaction is not enabled'
    )
    expect(mockCreatePost).not.toHaveBeenCalled()
  })

  it('blocks anonymous post when features config is missing', async () => {
    mockRequireAuth.mockResolvedValue(ANON_AUTH)
    setupPostMocks({})

    await expect(createPublicPostHandler({ data: POST_DATA })).rejects.toThrow(
      'Anonymous interaction is not enabled'
    )
    expect(mockCreatePost).not.toHaveBeenCalled()
  })

  it('allows non-anonymous users to post regardless of feature flag', async () => {
    mockRequireAuth.mockResolvedValue(USER_AUTH)
    setupPostMocks({ features: { allowAnonymous: false } })
    mockGetMemberByUser.mockResolvedValue({ id: USER_PRINCIPAL.id })

    const result = (await createPublicPostHandler({ data: POST_DATA })) as Record<string, unknown>

    expect(result).toHaveProperty('id', 'post_new')
    expect(mockPrepareAnonPostCharge).not.toHaveBeenCalled()
  })

  it("snapshots the author's attributes into widget metadata; client copies cannot forge them", async () => {
    mockRequireAuth.mockResolvedValue(USER_AUTH)
    setupPostMocks({ features: { allowAnonymous: false } })
    mockGetMemberByUser.mockResolvedValue({ id: USER_PRINCIPAL.id })
    snapshot.targets = [
      { key: 'ipc_station', fieldType: 'text', options: null },
      { key: 'ipc_cafe_name', fieldType: 'text', options: null },
    ]
    snapshot.userMetadata = JSON.stringify({ ipc_station: 'PC-07' })
    try {
      await createPublicPostHandler({
        data: {
          ...POST_DATA,
          metadata: { ipc_station: 'PC-99', ipc_cafe_name: 'Forged Branch', page: '/help' },
        },
      })
      expect(mockCreatePost.mock.calls.at(-1)![0]).toMatchObject({
        widgetMetadata: { ipc_station: 'PC-07', page: '/help' },
      })
      expect(mockCreatePost.mock.calls.at(-1)![0].widgetMetadata).not.toHaveProperty(
        'ipc_cafe_name'
      )
    } finally {
      snapshot.targets = []
      snapshot.userMetadata = null
    }
  })

  it('tells the author when their new post is held for review', async () => {
    mockRequireAuth.mockResolvedValue(USER_AUTH)
    setupPostMocks({ features: { allowAnonymous: false } })
    mockGetMemberByUser.mockResolvedValue({ id: USER_PRINCIPAL.id })

    mockCreatePost.mockResolvedValue({ ...MOCK_POST, moderationState: 'pending' })
    const held = (await createPublicPostHandler({ data: POST_DATA })) as Record<string, unknown>
    expect(held).toHaveProperty('pendingReview', true)

    mockCreatePost.mockResolvedValue({ ...MOCK_POST, moderationState: 'published' })
    const live = (await createPublicPostHandler({ data: POST_DATA })) as Record<string, unknown>
    expect(live).toHaveProperty('pendingReview', false)
  })

  it('returns the saved post on an identical retry without charging the address twice', async () => {
    mockRequireAuth.mockResolvedValue(ANON_AUTH)
    setupPostMocks({ features: { allowAnonymous: true } })
    const [workspace] = workspacePair()
    const data = { ...POST_DATA, attemptId: randomUUID() }
    const send = () => withRealWorkspace(workspace, () => createPublicPostHandler({ data }))
    try {
      await ensureKvSchema()
      mockCreatePost.mockImplementation(async (_input, _author, options) => {
        if (options.receipt.savedId) return { ...MOCK_POST, id: options.receipt.savedId }
        await testDb().transaction(async (tx) => {
          await options.receipt.remember(tx, MOCK_POST.id)
          await options.afterInsert(tx, MOCK_POST.id)
        })
        return MOCK_POST
      })
      await send()
      await send()
      const receipts = mockCreatePost.mock.calls.map(([, , options]) => options.receipt)
      expect(receipts).toEqual([{ remember: expect.any(Function) }, { savedId: MOCK_POST.id }])
      expect(mockChargePost).toHaveBeenCalledTimes(1)
      expect(mockPrepareAnonPostCharge).toHaveBeenCalledTimes(1)
      expect(mockPrepareAnonPostCharge).toHaveBeenCalledWith('203.0.113.5')
    } finally {
      await cleanupWorkspaces(workspace)
      await closeHarness()
    }
  })

  it('charges one post when two copies both miss the receipt', async () => {
    const real = await vi.importActual<typeof import('@/lib/server/utils/anon-rate-limit')>(
      '@/lib/server/utils/anon-rate-limit'
    )
    mockPrepareAnonPostCharge.mockImplementation(real.prepareAnonPostCharge)
    mockRequireAuth.mockResolvedValue(ANON_AUTH)
    setupPostMocks({ features: { allowAnonymous: true } })
    const [workspace] = workspacePair()
    const data = { ...POST_DATA, attemptId: randomUUID() }
    const send = () => withRealWorkspace(workspace, () => createPublicPostHandler({ data }))
    const ready = Promise.withResolvers<void>()
    let fresh = 0
    try {
      await ensureKvSchema()
      mockCreatePost.mockImplementation(async (_input, _author, options) => {
        if (options.receipt.savedId) return { ...MOCK_POST, id: options.receipt.savedId }
        // Neither transaction may publish its receipt before the other copy arrives.
        if (++fresh === 2) ready.resolve()
        await ready.promise
        await testDb().transaction(async (tx) => {
          await options.receipt.remember(tx, MOCK_POST.id)
          await options.afterInsert?.(tx, MOCK_POST.id)
        })
        return MOCK_POST
      })
      const results = await Promise.all([send(), send()])
      for (const post of results) expect(post).toMatchObject({ id: MOCK_POST.id })
      expect(fresh).toBe(2)
      const { rateBucketCount } = await import('@/lib/server/kv/pg-kv')
      expect(
        await withRealWorkspace(workspace, () => rateBucketCount('anon:post:ip:203.0.113.5'))
      ).toBe(1)
    } finally {
      await cleanupWorkspaces(workspace)
      await closeHarness()
    }
  })

  it('refuses an anonymous idea once the address has posted too many this hour', async () => {
    mockRequireAuth.mockResolvedValue(ANON_AUTH)
    setupPostMocks({ features: { allowAnonymous: true } })
    mockPrepareAnonPostCharge.mockRejectedValueOnce(new RateLimitError(1200))

    // A rate-limit refusal (429) carrying how long to wait, not a 400.
    await expect(createPublicPostHandler({ data: POST_DATA })).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      statusCode: 429,
      retryAfter: 1200,
    })
    expect(mockPrepareAnonPostCharge).toHaveBeenCalledWith('203.0.113.5')
    expect(mockCreatePost).not.toHaveBeenCalled()
  })

  it('refuses an anonymous vote over the limit with a rate-limit refusal and the wait', async () => {
    mockRequireAuth.mockResolvedValue(ANON_AUTH)
    mockGetSettings.mockResolvedValue({ portalConfig: { features: { allowAnonymous: true } } })
    mockCheckAnonVoteRateLimit.mockResolvedValueOnce(false)

    await expect(toggleVoteHandler({ data: { postId: 'post_123' } })).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      statusCode: 429,
      retryAfter: 900,
    })
    expect(mockVoteOnPost).not.toHaveBeenCalled()
  })

  it('keys the anonymous vote limit on the resolved peer address, not the forwarding header', async () => {
    mockRequireAuth.mockResolvedValue(ANON_AUTH)
    mockGetSettings.mockResolvedValue({ portalConfig: { features: { allowAnonymous: true } } })
    mockVoteOnPost.mockResolvedValue({ voted: true, voteCount: 1 })

    await toggleVoteHandler({ data: { postId: 'post_123' } })
    expect(mockCheckAnonVoteRateLimit).toHaveBeenCalledWith('203.0.113.5')
  })
})

// ============================================
// createCommentFn — anonymous commenting feature flag
// ============================================

describe('createCommentFn anonymous feature flag', () => {
  const COMMENT_DATA = {
    postId: 'post_123',
    content: 'Great idea!',
  }

  it('allows anonymous comment when allowAnonymous is enabled', async () => {
    mockRequireAuth.mockResolvedValue(ANON_AUTH)
    mockGetSettings.mockResolvedValue({ portalConfig: { features: { allowAnonymous: true } } })
    mockCreateComment.mockResolvedValue({
      comment: { id: 'comment_new', content: 'Great idea!' },
    })

    const result = await createCommentHandler({ data: COMMENT_DATA })

    expect(result).toHaveProperty('comment')
    expect(mockCreateComment).toHaveBeenCalled()
  })

  it('blocks anonymous comment when allowAnonymous is disabled', async () => {
    mockRequireAuth.mockResolvedValue(ANON_AUTH)
    mockGetSettings.mockResolvedValue({ portalConfig: { features: { allowAnonymous: false } } })

    // The same refusal code as anonymous votes and posts.
    await expect(createCommentHandler({ data: COMMENT_DATA })).rejects.toMatchObject({
      code: 'ANONYMOUS_NOT_ALLOWED',
      message: 'Anonymous interaction is not enabled',
    })
    expect(mockCreateComment).not.toHaveBeenCalled()
  })

  it('blocks anonymous comment when features config is missing (fail closed)', async () => {
    mockRequireAuth.mockResolvedValue(ANON_AUTH)
    mockGetSettings.mockResolvedValue({ portalConfig: {} })

    await expect(createCommentHandler({ data: COMMENT_DATA })).rejects.toThrow(
      'Anonymous interaction is not enabled'
    )
    expect(mockCreateComment).not.toHaveBeenCalled()
  })

  it('allows non-anonymous users to comment regardless of feature flag', async () => {
    mockRequireAuth.mockResolvedValue(USER_AUTH)
    mockCreateComment.mockResolvedValue({
      comment: { id: 'comment_new', content: 'Great idea!' },
    })

    const result = await createCommentHandler({ data: COMMENT_DATA })

    expect(result).toHaveProperty('comment')
    expect(mockGetSettings).not.toHaveBeenCalled()
  })
})

// ============================================
// runAddReaction: the workspace anonymous ceiling
// ============================================

describe('adding a reaction as an anonymous visitor', () => {
  const REACTION = { commentId: 'post_comment_123', emoji: '👍' }

  it('is refused while the workspace does not allow anonymous interaction', async () => {
    const { runAddReaction } = await import('../comments')
    const { addReaction } = await import('@/lib/server/domains/comments/comment.reactions')
    mockGetSettings.mockResolvedValue({ portalConfig: { features: { allowAnonymous: false } } })

    await expect(runAddReaction(ANON_AUTH as never, REACTION as never)).rejects.toMatchObject({
      code: 'ANONYMOUS_NOT_ALLOWED',
      statusCode: 403,
    })
    expect(addReaction).not.toHaveBeenCalled()
  })

  it('goes through when the workspace allows it', async () => {
    const { runAddReaction } = await import('../comments')
    const { addReaction } = await import('@/lib/server/domains/comments/comment.reactions')
    vi.mocked(addReaction).mockResolvedValue({ added: true, reactions: [] })
    mockGetSettings.mockResolvedValue({ portalConfig: { features: { allowAnonymous: true } } })

    await expect(runAddReaction(ANON_AUTH as never, REACTION as never)).resolves.toMatchObject({
      added: true,
    })
  })

  it('never asks the workspace switch for a signed-in person', async () => {
    const { runAddReaction } = await import('../comments')
    const { addReaction } = await import('@/lib/server/domains/comments/comment.reactions')
    vi.mocked(addReaction).mockResolvedValue({ added: true, reactions: [] })

    await runAddReaction(USER_AUTH as never, REACTION as never)
    expect(mockGetSettings).not.toHaveBeenCalled()
  })
})
