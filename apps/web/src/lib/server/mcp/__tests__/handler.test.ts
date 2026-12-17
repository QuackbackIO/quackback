import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { ApiKey } from '@/lib/server/domains/api-keys'
import type { PrincipalId, ApiKeyId, UserId } from '@quackback/ids'

/** DeveloperConfig for the mocked getDeveloperConfig (everything enabled). */
const devConfig = (overrides = {}) => ({
  mcpEnabled: true,
  mcpPortalAccessEnabled: true,
  oauthDynamicClientRegistrationEnabled: true,
  personalApiKeysEnabled: true,
  ...overrides,
})

// ── Mocks ──────────────────────────────────────────────────────────────────────

vi.mock('@/lib/server/domains/api-keys/api-key.service', () => ({
  verifyApiKey: vi.fn(),
}))

vi.mock('better-auth/oauth2', () => ({
  verifyAccessTokenRequest: vi.fn(),
  requestToResourceInput: vi.fn((request: Request) => ({
    authorizationHeader: request.headers.get('authorization'),
    method: request.method,
    url: request.url,
  })),
}))

const mockFindFirst = vi.fn()

// The plan gate runs after auth and before any tool, so it sees what anything
// recorded in that window would be attributed to.
const entitlementGate = vi.hoisted(() => ({ seen: [] as unknown[] }))
vi.mock('@/lib/server/domains/plan-limits/plan-limits.service', async () => {
  const { getAuditAttribution } = await import('@/lib/server/audit/attribution')
  const { planLimitsServiceDouble } =
    await import('@/lib/server/domains/plan-limits/__tests__/feature-states')
  return {
    ...planLimitsServiceDouble,
    isFeatureLive: async (key: Parameters<typeof planLimitsServiceDouble.isFeatureLive>[0]) => {
      entitlementGate.seen.push(getAuditAttribution())
      return planLimitsServiceDouble.isFeatureLive(key)
    },
  }
})
const mockAuditInsertValues = vi.fn(async () => undefined)

// The key's authority (resolveApiKeyAuthority) is covered against real Postgres
// in api-key-owner-access.db.test.ts. Here it is driven off the same principal
// row mockFindFirst serves: the mock key is a legacy human-backed key, so that
// row is both the key's principal and the creator it acts for.
const mockAuthority = vi.fn(async (_key: unknown) => {
  const record = (await mockFindFirst()) as { id?: string; role?: string } | null
  if (!record || (record.role !== 'admin' && record.role !== 'member')) return null
  const { resolveActorPermissions } = await import('@/lib/server/policy/permissions')
  return {
    principal: record,
    owner: record,
    role: record.role,
    permissions: resolveActorPermissions(record.role),
    scopePrincipalId: record.id ?? null,
  }
})
vi.mock('@/lib/server/domains/api-keys/api-key-authority', () => ({
  resolveApiKeyAuthority: (key: unknown) => mockAuthority(key),
}))

// An OAuth caller's assignment-derived permissions; here the preset of the
// role mockFindFirst serves, as for a principal with no custom role.
vi.mock('@/lib/server/policy/permissions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/server/policy/permissions')>()
  return {
    ...actual,
    permissionsForPrincipal: async (_id: unknown, role: 'admin' | 'member' | 'user') =>
      actual.permissionsForLegacyRole(role),
  }
})

vi.mock('@/lib/server/db', async (importOriginal) => ({
  // Spread the real db module so tables/operators stay current; override only what this suite drives.
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: {
    query: {
      principal: { findFirst: (...args: unknown[]) => mockFindFirst(...args) },
    },
    // The only insert this suite reaches is the tool-call audit row.
    insert: () => ({ values: (...args: unknown[]) => mockAuditInsertValues(...(args as [])) }),
  },
  eq: vi.fn((_a: unknown, _b: unknown) => 'eq-condition'),
}))

// Mock getTypeIdPrefix from @quackback/ids — extract everything before the last
// underscore, matching the real TypeID split (the suffix is a fixed base32
// block with no underscores, so this also works for compound prefixes like
// kb_article).
vi.mock('@quackback/ids', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>
  return {
    ...actual,
    getTypeIdPrefix: vi.fn((id: string) => {
      const underscoreIndex = id.lastIndexOf('_')
      if (underscoreIndex === -1) throw new Error(`Invalid TypeID: ${id}`)
      return id.substring(0, underscoreIndex)
    }),
  }
})

// Mock rate limiting to always allow
vi.mock('@/lib/server/domains/api/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, remaining: 100 })),
  getClientIp: vi.fn(() => '127.0.0.1'),
}))

// Mock settings service so getDeveloperConfig doesn't hit the real DB.
// `getWorkspaceSettings` is consumed lazily by the suspension guard (which the
// API auth chokepoint invokes); returning `null` keeps the workspace 'active'.
vi.mock('@/lib/server/domains/settings/settings.service', () => ({
  getDeveloperConfig: vi.fn().mockResolvedValue(devConfig({ mcpPortalAccessEnabled: false })),
  getWorkspaceSettings: vi.fn().mockResolvedValue(null),
  isFeatureEnabled: vi.fn().mockResolvedValue(true),
}))

// Mock config so baseUrl is available (used in WWW-Authenticate header)
vi.mock('@/lib/server/config', () => ({
  config: { baseUrl: 'https://example.com' },
  getBaseUrl: () => 'https://example.com',
}))

// Mock all domain services called by tools/resources
vi.mock('@/lib/server/domains/posts/post.inbox', () => ({
  listInboxPosts: vi.fn().mockResolvedValue({ items: [], nextCursor: null, hasMore: false }),
}))

vi.mock('@/lib/server/domains/posts/post.query', () => ({
  getPostWithDetails: vi.fn().mockResolvedValue({
    id: 'post_test',
    title: 'Test Post',
    content: 'Test content',
    voteCount: 5,
    commentCount: 0,
    boardId: 'board_test',
    board: { id: 'board_test', name: 'Bugs', slug: 'bugs' },
    statusId: 'post_status_test',
    authorName: 'Jane',
    authorEmail: 'jane@example.com',
    ownerPrincipalId: null,
    tags: [],
    pinnedComment: null,
    summaryJson: null,
    summaryUpdatedAt: null,
    canonicalPostId: null,
    mergedAt: null,
    isCommentsLocked: false,
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
  }),
  getCommentsWithReplies: vi.fn().mockResolvedValue([]),
}))

vi.mock('@/lib/server/domains/segments/segment-membership.service', () => ({
  segmentIdsForPrincipal: vi.fn(async () => new Set()),
}))

vi.mock('@/lib/server/domains/posts/post.service', () => ({
  createPost: vi.fn().mockResolvedValue({
    id: 'post_new',
    title: 'New Post',
    boardId: 'board_test',
    statusId: 'post_status_test',
    createdAt: new Date('2026-01-01'),
  }),
  updatePost: vi.fn().mockResolvedValue({
    id: 'post_test',
    title: 'Test Post',
    statusId: 'post_status_updated',
    ownerPrincipalId: null,
    updatedAt: new Date('2026-01-01'),
  }),
}))

vi.mock('@/lib/server/domains/posts/post.voting', () => ({
  voteOnPost: vi.fn().mockResolvedValue({ voted: true, voteCount: 6 }),
  addVoteOnBehalf: vi.fn().mockResolvedValue({ voted: true, voteCount: 7 }),
  removeVote: vi.fn().mockResolvedValue({ removed: true, voteCount: 4 }),
  // No one here is blocked; blocked-person-tools.db.test.ts drives the guard.
  blockedVoteToggle: vi.fn().mockResolvedValue(null),
}))

vi.mock('@/lib/server/domains/principals/blocking', () => ({
  assertNotBlocked: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/lib/server/domains/posts/post.access', () => ({
  assertPostViewable: vi.fn().mockResolvedValue(undefined),
  assertPostVotable: vi.fn().mockResolvedValue(undefined),
  assertCommentViewable: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/lib/server/domains/posts/post.merge', () => ({
  mergePost: vi.fn().mockResolvedValue({
    canonicalPost: { id: 'post_canon', voteCount: 10 },
    duplicatePost: { id: 'post_dup' },
  }),
  unmergePost: vi.fn().mockResolvedValue({
    post: { id: 'post_dup' },
    canonicalPost: { id: 'post_canon', voteCount: 5 },
  }),
  getMergedPosts: vi.fn().mockResolvedValue([]),
}))

vi.mock('@/lib/server/domains/activity/activity.service', () => ({
  getActivityForPost: vi.fn().mockResolvedValue([]),
  createActivity: vi.fn(),
}))

vi.mock('@/lib/server/domains/merge-suggestions/merge-suggestion.service', () => ({
  acceptMergeSuggestion: vi.fn().mockResolvedValue(undefined),
  dismissMergeSuggestion: vi.fn().mockResolvedValue(undefined),
  restoreMergeSuggestion: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/lib/server/domains/posts/post.user-actions', () => ({
  softDeletePost: vi.fn().mockResolvedValue(undefined),
  restorePost: vi.fn().mockResolvedValue({
    id: 'post_test',
    title: 'Restored Post',
    deletedAt: null,
    deletedByPrincipalId: null,
  }),
}))

vi.mock('@/lib/server/domains/comments/comment.service', () => ({
  createComment: vi.fn().mockResolvedValue({
    comment: {
      id: 'comment_new',
      postId: 'post_test',
      content: 'Great feedback!',
      parentId: null,
      principalId: 'principal_test',
      isTeamMember: true,
      isPrivate: false,
      createdAt: new Date('2026-01-01'),
    },
    post: { id: 'post_test', title: 'Test Post', boardSlug: 'bugs' },
  }),
  deleteComment: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/lib/server/domains/comments/comment.permissions', () => ({
  userEditComment: vi.fn().mockResolvedValue({
    id: 'comment_new',
    postId: 'post_test',
    content: 'Updated comment',
    updatedAt: new Date('2026-01-02'),
  }),
  softDeleteComment: vi.fn().mockResolvedValue(undefined),
  canEditComment: vi.fn().mockResolvedValue({ allowed: true }),
  canDeleteComment: vi.fn().mockResolvedValue({ allowed: true }),
}))

vi.mock('@/lib/server/domains/comments/comment.reactions', () => ({
  addReaction: vi.fn().mockResolvedValue({
    added: true,
    reactions: [{ emoji: '👍', count: 1, hasReacted: true }],
  }),
  removeReaction: vi.fn().mockResolvedValue({
    added: false,
    reactions: [],
  }),
}))

vi.mock('@/lib/server/domains/changelog/changelog.query', () => ({
  listChangelogs: vi.fn().mockResolvedValue({
    items: [
      {
        id: 'changelog_01test',
        title: 'v1.0 Release',
        content: 'New features and improvements.',
        status: 'published',
        author: { name: 'Jane Admin' },
        linkedPosts: [{ id: 'post_test', title: 'Test Post', voteCount: 5 }],
        publishedAt: new Date('2026-01-15'),
        createdAt: new Date('2026-01-10'),
      },
    ],
    nextCursor: null,
    hasMore: false,
  }),
}))

vi.mock('@/lib/server/domains/changelog/changelog.service', () => ({
  createChangelog: vi.fn().mockResolvedValue({
    id: 'changelog_new',
    title: 'v1.0',
    status: 'draft',
    publishedAt: null,
    createdAt: new Date('2026-01-01'),
  }),
  updateChangelog: vi.fn().mockResolvedValue({
    id: 'changelog_01test',
    title: 'Updated Release',
    status: 'published',
    publishedAt: new Date('2026-01-15'),
    updatedAt: new Date('2026-01-20'),
  }),
  deleteChangelog: vi.fn().mockResolvedValue(undefined),
  getChangelogById: vi.fn().mockResolvedValue({
    id: 'changelog_01test',
    title: 'v1.0 Release',
    content: 'New features and improvements.',
    status: 'published',
    author: { name: 'Jane Admin' },
    linkedPosts: [{ id: 'post_test', title: 'Test Post', voteCount: 5, status: 'shipped' }],
    publishedAt: new Date('2026-01-15'),
    createdAt: new Date('2026-01-10'),
    updatedAt: new Date('2026-01-15'),
  }),
}))

vi.mock('@/lib/server/domains/boards/board.service', () => ({
  listBoards: vi
    .fn()
    .mockResolvedValue([{ id: 'board_test', name: 'Bugs', slug: 'bugs', description: '' }]),
}))

vi.mock('@/lib/server/domains/statuses/status.service', () => ({
  listStatuses: vi
    .fn()
    .mockResolvedValue([{ id: 'post_status_test', name: 'Open', slug: 'open', color: '#22c55e' }]),
}))

vi.mock('@/lib/server/domains/post-tags/post-tag.service', () => ({
  listPostTags: vi.fn().mockResolvedValue([{ id: 'tag_test', name: 'Bug', color: '#ef4444' }]),
}))

vi.mock('@/lib/server/domains/roadmaps/roadmap.service', () => ({
  listRoadmaps: vi
    .fn()
    .mockResolvedValue([{ id: 'roadmap_test', name: 'Q1 2026', slug: 'q1-2026' }]),
}))

vi.mock('@/lib/server/domains/principals/principal.service', () => ({
  listTeamMembers: vi
    .fn()
    .mockResolvedValue([{ id: 'principal_test', name: 'Jane', role: 'admin' }]),
}))

vi.mock('@/lib/server/domains/conversation/conversation.query', () => ({
  listConversationsForAgent: vi.fn(),
  listMessages: vi.fn(),
  conversationToDTO: vi.fn(),
}))
vi.mock('@/lib/server/domains/conversation/conversation.service', () => ({
  sendAgentMessage: vi.fn(),
  setConversationStatus: vi.fn(),
}))
vi.mock('@/lib/server/domains/conversation/conversation-visibility', () => ({
  assertConversationVisible: vi.fn(),
}))
vi.mock('@/lib/server/domains/conversation/conversation.cards', () => ({
  suggestPost: vi.fn(),
  sharePost: vi.fn(),
}))

// ── Test Constants ─────────────────────────────────────────────────────────────

const MOCK_MEMBER_ID = 'principal_01h455vb4pex5vsknk084sn02r' as PrincipalId
const MOCK_USER_ID = 'user_01h455vb4pex5vsknk084sn02s' as UserId

const MOCK_API_KEY: ApiKey = {
  id: 'apikey_01h455vb4pex5vsknk084sn02q' as ApiKeyId,
  name: 'Test Key',
  kind: 'personal' as const,
  keyPrefix: 'qb_test',
  principalId: MOCK_MEMBER_ID,
  createdById: MOCK_MEMBER_ID,
  createdAt: new Date(),
  lastUsedAt: null,
  expiresAt: null,
  revokedAt: null,
  scopes: null,
}

const MOCK_MEMBER_RECORD = {
  id: MOCK_MEMBER_ID,
  role: 'admin',
  user: {
    id: MOCK_USER_ID,
    name: 'Jane Admin',
    email: 'jane@example.com',
  },
}

// Load the handler after its mocks are initialized. Otherwise whichever test runs
// first spends its request timeout importing the entire MCP tool registry.
await import('../handler')

// ── Helpers ────────────────────────────────────────────────────────────────────

function jsonRpcRequest(method: string, params?: Record<string, unknown>, id?: number) {
  return {
    jsonrpc: '2.0',
    id: id ?? 1,
    method,
    params: params ?? {},
  }
}

function mcpRequest(body: unknown, apiKey = 'qb_valid_key'): Request {
  return new Request('https://example.com/api/mcp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
  })
}

async function setupValidAuth() {
  const { verifyApiKey } = await import('@/lib/server/domains/api-keys/api-key.service')
  vi.mocked(verifyApiKey).mockResolvedValue(MOCK_API_KEY)
  mockFindFirst.mockResolvedValue(MOCK_MEMBER_RECORD)
}

/** Initialize an MCP session and re-setup auth for the next call. */
async function initializeSession() {
  const { handleMcpRequest } = await import('../handler')
  await handleMcpRequest(
    mcpRequest(
      jsonRpcRequest('initialize', {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'test', version: '1.0' },
      })
    )
  )
  await setupValidAuth()
  return handleMcpRequest
}

/** Build a request with an OAuth-style bearer token (non-qb_ prefix). */
function oauthRequest(body: unknown, token = 'oauth_test_token_abc123'): Request {
  return new Request('https://example.com/api/mcp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  })
}

/** Set up mocks for a valid OAuth JWT verification. */
async function setupValidOAuth(overrides?: { role?: string; scopes?: string[] }) {
  const role = overrides?.role ?? 'admin'
  const { verifyAccessTokenRequest } = await import('better-auth/oauth2')
  vi.mocked(verifyAccessTokenRequest).mockResolvedValue({
    sub: MOCK_USER_ID,
    principalId: MOCK_MEMBER_ID,
    role,
    scope: (overrides?.scopes ?? ['read:feedback', 'write:feedback', 'write:changelog']).join(' '),
    name: 'Jane Admin',
    email: 'jane@example.com',
  })
  // resolveOAuthContext re-reads the principal's current role from DB
  mockFindFirst.mockResolvedValue({ role })
}

// ── Tests ──────────────────────────────────────────────────────────────────────

describe('MCP HTTP Handler', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  // ===========================================================================
  // Request size
  // ===========================================================================

  describe('Request size', () => {
    it('refuses a request over the cap with a 413 that names the upload limit', async () => {
      const { handleMcpRequest } = await import('../handler')
      const { MCP_MAX_REQUEST_BYTES } = await import('../tools/files')
      await setupValidAuth()

      const request = mcpRequest(jsonRpcRequest('tools/list'))
      request.headers.set('content-length', String(MCP_MAX_REQUEST_BYTES + 1))
      const response = await handleMcpRequest(request)

      expect(response.status).toBe(413)
      const body = (await response.json()) as { error: { message: string } }
      expect(body.error.message).toContain('upload_file accepts files up to 3 MB')
      expect(body.error.message).toContain('/api/v1/files')
    })

    it.each([
      ['an API key', () => setupValidAuth(), 'qb_valid_key'],
      ['an OAuth token', () => setupValidOAuth(), 'oauth_test_token_abc123'],
    ])(
      'stops reading a body with no Content-Length at the cap (%s)',
      async (_label, setup, token) => {
        const { handleMcpRequest } = await import('../handler')
        const { MCP_MAX_REQUEST_BYTES } = await import('../tools/files')
        await setup()

        // A streamed body declares no length, so the Content-Length pre-check
        // cannot catch it. It is valid JSON-RPC padded far past the cap, and
        // counts how much of it the server pulls.
        const chunk = new TextEncoder().encode(' '.repeat(64 * 1024))
        const head = new TextEncoder().encode(JSON.stringify(jsonRpcRequest('tools/list')))
        const total = MCP_MAX_REQUEST_BYTES * 8
        let pulled = 0
        const body = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (pulled === 0) {
              pulled += head.byteLength
              controller.enqueue(head)
            } else if (pulled < total) {
              pulled += chunk.byteLength
              controller.enqueue(chunk)
            } else {
              controller.close()
            }
          },
        })
        const request = new Request('https://example.com/api/mcp', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            Authorization: `Bearer ${token}`,
          },
          body,
          duplex: 'half',
        } as RequestInit)

        const response = await handleMcpRequest(request)

        expect(response.status).toBe(413)
        const answer = (await response.json()) as { error: { message: string } }
        expect(answer.error.message).toContain('upload_file accepts files up to 3 MB')
        // Read up to the cap plus a chunk of stream lookahead, never the rest.
        expect(pulled).toBeLessThan(MCP_MAX_REQUEST_BYTES + 4 * chunk.byteLength)
      }
    )
  })

  // ===========================================================================
  // Auth Flow
  // ===========================================================================

  describe('HTTP methods', () => {
    it.each(['GET', 'DELETE'])(
      'answers %s with 405 and Allow: POST before any auth runs',
      async (method) => {
        const { verifyAccessTokenRequest } = await import('better-auth/oauth2')
        const { handleMcpRequest } = await import('../handler')
        const response = await handleMcpRequest(
          new Request('https://example.com/api/mcp', {
            method,
            headers: { authorization: 'Bearer some.jwt.token', accept: 'text/event-stream' },
          })
        )

        expect(response.status).toBe(405)
        expect(response.headers.get('allow')).toBe('POST')
        // No event stream for a client to reconnect to, and no auth paid for.
        expect(response.headers.get('content-type')).toBe('application/json')
        expect(verifyAccessTokenRequest).not.toHaveBeenCalled()
        expect(mockFindFirst).not.toHaveBeenCalled()
      }
    )
  })

  describe('Authentication', () => {
    it('should return 401 with WWW-Authenticate when no Authorization header is provided', async () => {
      const { handleMcpRequest } = await import('../handler')

      const request = new Request('https://example.com/api/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(jsonRpcRequest('initialize')),
      })

      const response = await handleMcpRequest(request)
      expect(response.status).toBe(401)
      const challenge = response.headers.get('www-authenticate') ?? ''
      expect(challenge).toContain('resource_metadata=')
      expect(challenge).toContain('scope="read:feedback write:feedback ')
      expect(challenge).toContain('write:settings"')
    })

    it('should return 401 when API key is invalid', async () => {
      const { verifyApiKey } = await import('@/lib/server/domains/api-keys/api-key.service')
      vi.mocked(verifyApiKey).mockResolvedValue(null)

      const { handleMcpRequest } = await import('../handler')
      const response = await handleMcpRequest(mcpRequest(jsonRpcRequest('initialize'), 'qb_bad'))

      expect(response.status).toBe(401)
    })

    it('should return 401 with WWW-Authenticate when API key auth fails', async () => {
      const { verifyApiKey } = await import('@/lib/server/domains/api-keys/api-key.service')
      vi.mocked(verifyApiKey).mockResolvedValue(null)

      const { handleMcpRequest } = await import('../handler')
      const response = await handleMcpRequest(mcpRequest(jsonRpcRequest('initialize'), 'qb_bad'))

      expect(response.status).toBe(401)
      expect(response.headers.get('www-authenticate')).toContain('resource_metadata=')
    })

    it('should return 401 when the key creator is no longer a team member', async () => {
      const { verifyApiKey } = await import('@/lib/server/domains/api-keys/api-key.service')
      vi.mocked(verifyApiKey).mockResolvedValue(MOCK_API_KEY)
      // The creator is now a portal user, so the key is refused like an unknown key.
      mockFindFirst.mockResolvedValue({ role: 'user' })

      const { handleMcpRequest } = await import('../handler')
      const response = await handleMcpRequest(mcpRequest(jsonRpcRequest('initialize')))

      expect(response.status).toBe(401)
      expect(response.headers.get('www-authenticate')).toContain('resource_metadata=')
    })

    it('should return 401 when member record not found', async () => {
      const { verifyApiKey } = await import('@/lib/server/domains/api-keys/api-key.service')
      vi.mocked(verifyApiKey).mockResolvedValue(MOCK_API_KEY)
      // The single principal lookup in withApiKeyAuth finds no key principal;
      // the MCP handler rejects the request off that same (reused) result.
      mockAuthority.mockResolvedValueOnce({
        principal: null,
        owner: null,
        role: 'user',
        permissions: new Set(),
      } as never)

      const { handleMcpRequest } = await import('../handler')
      const response = await handleMcpRequest(mcpRequest(jsonRpcRequest('initialize')))

      expect(response.status).toBe(401)
      const body = (await response.json()) as { error: string }
      expect(body.error).toBe('Principal not found')
    })

    it('should succeed with valid API key and team member', async () => {
      await setupValidAuth()

      const { handleMcpRequest } = await import('../handler')
      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('initialize', {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'test', version: '1.0' },
          })
        )
      )

      expect(response.status).toBe(200)
    })

    it('should succeed with valid OAuth token', async () => {
      await setupValidOAuth()

      const { handleMcpRequest } = await import('../handler')
      const response = await handleMcpRequest(
        oauthRequest(
          jsonRpcRequest('initialize', {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'test', version: '1.0' },
          })
        )
      )

      expect(response.status).toBe(200)
    })

    it('should drop scopes the MCP server does not recognize', async () => {
      // Tokens can carry scopes outside the MCP set (e.g. openid/profile, or
      // names from older releases); only known scopes survive parsing.
      await setupValidOAuth({ scopes: ['openid', 'read:everything', 'read:feedback'] })

      const { resolveAuthContext } = await import('../handler')
      const auth = await resolveAuthContext(oauthRequest(jsonRpcRequest('initialize')))

      expect(auth).not.toBeInstanceOf(Response)
      expect((auth as { scopes: string[] }).scopes).toEqual(['read:feedback'])
    })

    it('should return 401 for expired OAuth token', async () => {
      const { verifyAccessTokenRequest } = await import('better-auth/oauth2')
      vi.mocked(verifyAccessTokenRequest).mockRejectedValue(new Error('token expired'))

      const { handleMcpRequest } = await import('../handler')
      const response = await handleMcpRequest(oauthRequest(jsonRpcRequest('initialize')))

      expect(response.status).toBe(401)
    })

    it('should return 401 for invalid OAuth token', async () => {
      const { verifyAccessTokenRequest } = await import('better-auth/oauth2')
      vi.mocked(verifyAccessTokenRequest).mockRejectedValue(new Error('token invalid'))

      const { handleMcpRequest } = await import('../handler')
      const response = await handleMcpRequest(oauthRequest(jsonRpcRequest('initialize')))

      expect(response.status).toBe(401)
    })

    it('should return 403 for OAuth portal user when portal access disabled', async () => {
      await setupValidOAuth({ role: 'user' })

      const { handleMcpRequest } = await import('../handler')
      const response = await handleMcpRequest(
        oauthRequest(
          jsonRpcRequest('initialize', {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'test', version: '1.0' },
          })
        )
      )

      expect(response.status).toBe(403)
    })

    it('should return 429 with Retry-After header when rate limit is exceeded', async () => {
      const { verifyApiKey } = await import('@/lib/server/domains/api-keys/api-key.service')
      vi.mocked(verifyApiKey).mockResolvedValue(MOCK_API_KEY)
      const { checkRateLimit } = await import('@/lib/server/domains/api/rate-limit')
      vi.mocked(checkRateLimit).mockResolvedValueOnce({
        allowed: false,
        remaining: 0,
        retryAfter: 30,
      })

      const { handleMcpRequest } = await import('../handler')
      const response = await handleMcpRequest(mcpRequest(jsonRpcRequest('initialize')))

      expect(response.status).toBe(429)
      expect(response.headers.get('retry-after')).toBe('30')
    })

    it('carries the creator row scope on a legacy human-backed key context', async () => {
      await setupValidAuth()

      const { resolveAuthContext } = await import('../handler')
      const auth = await resolveAuthContext(mcpRequest(jsonRpcRequest('initialize')))

      expect(auth).not.toBeInstanceOf(Response)
      expect((auth as { scopePrincipalId?: string }).scopePrincipalId).toBe(MOCK_MEMBER_RECORD.id)
    })

    it('should propagate unexpected errors from withApiKeyAuth instead of swallowing as 401', async () => {
      const { verifyApiKey } = await import('@/lib/server/domains/api-keys/api-key.service')
      vi.mocked(verifyApiKey).mockResolvedValue(MOCK_API_KEY)
      mockFindFirst.mockRejectedValueOnce(new Error('DB connection lost'))

      const { resolveAuthContext } = await import('../handler')
      const request = mcpRequest(jsonRpcRequest('initialize'))

      await expect(resolveAuthContext(request)).rejects.toThrow('DB connection lost')
    })

    it('should succeed for OAuth portal user when portal access enabled', async () => {
      const { getDeveloperConfig } = await import('@/lib/server/domains/settings/settings.service')
      vi.mocked(getDeveloperConfig).mockResolvedValueOnce(devConfig())
      await setupValidOAuth({ role: 'user' })

      const { handleMcpRequest } = await import('../handler')
      const response = await handleMcpRequest(
        oauthRequest(
          jsonRpcRequest('initialize', {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'test', version: '1.0' },
          })
        )
      )

      expect(response.status).toBe(200)
    })
  })

  // ===========================================================================
  // JSON-RPC Message Handling
  // ===========================================================================

  describe('JSON-RPC Message Handling', () => {
    beforeEach(async () => {
      await setupValidAuth()
    })

    it('should handle initialize request', async () => {
      const { handleMcpRequest } = await import('../handler')

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('initialize', {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'test-client', version: '1.0.0' },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { serverInfo: { name: string }; capabilities: { tools: unknown } }
      }
      expect(body.result.serverInfo.name).toBe('quackback')
      expect(body.result.capabilities.tools).toBeDefined()
    })

    it('should handle tools/list request', async () => {
      const handleMcpRequest = await initializeSession()

      const response = await handleMcpRequest(mcpRequest(jsonRpcRequest('tools/list')))

      expect(response.status).toBe(200)
      const body = (await response.json()) as { result: { tools: Array<{ name: string }> } }
      const toolNames = body.result.tools.map((t) => t.name)
      expect(toolNames).toContain('search')
      expect(toolNames).toContain('get_details')
      expect(toolNames).toContain('triage_post')
      expect(toolNames).toContain('vote_post')
      expect(toolNames).toContain('proxy_vote')
      expect(toolNames).toContain('add_comment')
      expect(toolNames).toContain('create_post')
      expect(toolNames).toContain('create_changelog')
      expect(toolNames).toContain('update_changelog')
      expect(toolNames).toContain('delete_changelog')
      expect(toolNames).toContain('update_comment')
      expect(toolNames).toContain('delete_comment')
      expect(toolNames).toContain('react_to_comment')
      expect(toolNames).toContain('merge_post')
      expect(toolNames).toContain('unmerge_post')
      expect(toolNames).toContain('delete_post')
      expect(toolNames).toContain('restore_post')
      expect(toolNames).toContain('list_conversations')
      expect(toolNames).toContain('get_conversation')
      expect(toolNames).toContain('reply_to_conversation')
      expect(toolNames).toContain('suggest_post')
      expect(toolNames).toContain('share_post')
      expect(toolNames).toContain('set_conversation_status')
      expect(toolNames).toContain('set_person_language')
      expect(toolNames).toContain('list_tickets')
      expect(toolNames).toContain('get_ticket')
      expect(toolNames).toContain('create_ticket')
      expect(toolNames).toContain('reply_to_ticket')
      expect(toolNames).toContain('add_ticket_note')
      expect(toolNames).toContain('link_ticket')
      expect(toolNames).toContain('unlink_ticket')
      expect(toolNames).toContain('set_ticket_due_date')
      expect(toolNames).toContain('list_ticket_watchers')
      expect(toolNames).toContain('watch_ticket')
      expect(toolNames).toContain('unwatch_ticket')
      expect(toolNames).toContain('add_ticket_watcher')
      expect(toolNames).toContain('remove_ticket_watcher')
      expect(toolNames).toContain('list_ticket_participants')
      expect(toolNames).toContain('list_post_subscribers')
      expect(toolNames).toContain('subscribe_post')
      expect(toolNames).toContain('add_ticket_participant')
      expect(toolNames).toContain('remove_ticket_participant')
      expect(toolNames).toContain('upload_file')
      expect(toolNames).toContain('widget_install_status')
      expect(toolNames).toContain('get_settings')
      expect(toolNames).toContain('update_settings')
      expect(toolNames).toContain('navigate_workspace')
      // Settings change directly through update_settings; no tool files a settings card.
      expect(toolNames).not.toContain('propose_settings_change')
      expect(toolNames).toHaveLength(81)
    })

    it('should handle resources/list request', async () => {
      const handleMcpRequest = await initializeSession()

      const response = await handleMcpRequest(mcpRequest(jsonRpcRequest('resources/list')))

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { resources: Array<{ uri: string; name: string }> }
      }
      const uris = body.result.resources.map((r) => r.uri)
      expect(uris).toContain('quackback://boards')
      expect(uris).toContain('quackback://statuses')
      expect(uris).toContain('quackback://tags')
      expect(uris).toContain('quackback://roadmaps')
      expect(uris).toContain('quackback://members')
      expect(uris).toContain('quackback://help-center/categories')
      expect(uris).toHaveLength(6)
    })

    // ── search tool (posts) ─────────────────────────────────────────────────

    it('should handle tools/call for search (posts, default)', async () => {
      const handleMcpRequest = await initializeSession()

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'search',
            arguments: { query: 'bug', limit: 10 },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { content: Array<{ type: string; text: string }> }
      }
      const text = JSON.parse(body.result.content[0].text)
      expect(text.posts).toBeDefined()
      expect(text.nextCursor).toBeNull()
      expect(text.hasMore).toBe(false)
    })

    // ── search tool (showDeleted) ───────────────────────────────────────

    it('should pass showDeleted to listInboxPosts when showDeleted is true', async () => {
      const { listInboxPosts } = await import('@/lib/server/domains/posts/post.inbox')
      const handleMcpRequest = await initializeSession()

      await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'search',
            arguments: { query: 'deleted stuff', showDeleted: true },
          })
        )
      )

      expect(vi.mocked(listInboxPosts)).toHaveBeenCalledWith(
        expect.objectContaining({ showDeleted: true })
      )
    })

    it('should not pass showDeleted when showDeleted is false', async () => {
      const { listInboxPosts } = await import('@/lib/server/domains/posts/post.inbox')
      const handleMcpRequest = await initializeSession()

      await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'search',
            arguments: { query: 'test' },
          })
        )
      )

      expect(vi.mocked(listInboxPosts)).toHaveBeenCalledWith(
        expect.objectContaining({ showDeleted: undefined })
      )
    })

    // ── search tool (changelogs) ────────────────────────────────────────────

    it('should handle tools/call for search (changelogs)', async () => {
      const handleMcpRequest = await initializeSession()

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'search',
            arguments: { entity: 'changelogs', status: 'published' },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { content: Array<{ type: string; text: string }> }
      }
      const text = JSON.parse(body.result.content[0].text)
      expect(text.changelogs).toBeDefined()
      expect(text.changelogs).toHaveLength(1)
      expect(text.changelogs[0].title).toBe('v1.0 Release')
      expect(text.hasMore).toBe(false)
    })

    it('should handle tools/call for create_post without content', async () => {
      const { createPost } = await import('@/lib/server/domains/posts/post.service')
      const handleMcpRequest = await initializeSession()

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'create_post',
            arguments: { boardId: 'board_test', title: 'Title only post' },
          })
        )
      )

      expect(response.status).toBe(200)
      expect(vi.mocked(createPost)).toHaveBeenCalledWith(
        expect.objectContaining({
          boardId: 'board_test',
          title: 'Title only post',
          content: '',
        }),
        expect.any(Object),
        expect.objectContaining({ attachmentSender: expect.any(Object) })
      )
    })

    // ── get_details tool (post) ─────────────────────────────────────────────

    it('should handle tools/call for get_details with post TypeID', async () => {
      const handleMcpRequest = await initializeSession()

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'get_details',
            arguments: { id: 'post_test' },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { content: Array<{ type: string; text: string }> }
      }
      const text = JSON.parse(body.result.content[0].text)
      expect(text.id).toBe('post_test')
      expect(text.title).toBe('Test Post')
      expect(text.comments).toEqual([])
    })

    // ── get_details tool (changelog) ────────────────────────────────────────

    it('should handle tools/call for get_details with changelog TypeID', async () => {
      const handleMcpRequest = await initializeSession()

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'get_details',
            arguments: { id: 'changelog_01test' },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { content: Array<{ type: string; text: string }> }
      }
      const text = JSON.parse(body.result.content[0].text)
      expect(text.id).toBe('changelog_01test')
      expect(text.title).toBe('v1.0 Release')
      expect(text.status).toBe('published')
      expect(text.linkedPosts).toHaveLength(1)
    })

    // ── get_details tool (unsupported prefix) ───────────────────────────────

    it('should return error for get_details with unsupported TypeID prefix', async () => {
      const handleMcpRequest = await initializeSession()

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'get_details',
            arguments: { id: 'board_01test' },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { isError: boolean; content: Array<{ text: string }> }
      }
      expect(body.result.isError).toBe(true)
      expect(body.result.content[0].text).toContain('Unsupported entity type')
    })

    // ── triage_post tool ──────────────────────────────────────────────────

    it('should handle tools/call for triage_post', async () => {
      const handleMcpRequest = await initializeSession()

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'triage_post',
            arguments: { postId: 'post_test', statusId: 'post_status_updated' },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { content: Array<{ text: string }> }
      }
      const text = JSON.parse(body.result.content[0].text)
      expect(text.id).toBe('post_test')
      expect(text.statusId).toBe('post_status_updated')
    })

    // ── vote_post tool ──────────────────────────────────────────────────

    it('should handle tools/call for vote_post', async () => {
      const handleMcpRequest = await initializeSession()

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'vote_post',
            arguments: { postId: 'post_test' },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { content: Array<{ text: string }> }
      }
      const text = JSON.parse(body.result.content[0].text)
      expect(text.voted).toBe(true)
      expect(text.voteCount).toBe(6)
    })

    it('vote_post runs assertPostVotable (view+vote chokepoint) before recording the vote', async () => {
      // The existing happy-path test mocks assertPostVotable to resolve and
      // only checks the return value — a regression that dropped the call would
      // pass it. This pins that the chokepoint is invoked with the caller's
      // actor and runs BEFORE the mutation.
      const { assertPostVotable } = await import('@/lib/server/domains/posts/post.access')
      const { voteOnPost } = await import('@/lib/server/domains/posts/post.voting')
      const handleMcpRequest = await initializeSession()

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', { name: 'vote_post', arguments: { postId: 'post_test' } })
        )
      )

      expect(response.status).toBe(200)
      expect(vi.mocked(assertPostVotable)).toHaveBeenCalledWith(
        'post_test',
        expect.objectContaining({ principalId: MOCK_MEMBER_ID, principalType: 'user' })
      )
      expect(vi.mocked(voteOnPost)).toHaveBeenCalled()
      expect(vi.mocked(assertPostVotable).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(voteOnPost).mock.invocationCallOrder[0]
      )
    })

    it('vote_post fails closed when assertPostVotable denies (the mutation never runs)', async () => {
      const { assertPostVotable } = await import('@/lib/server/domains/posts/post.access')
      const { voteOnPost } = await import('@/lib/server/domains/posts/post.voting')
      const { ForbiddenError } = await import('@/lib/shared/errors')
      const handleMcpRequest = await initializeSession()
      vi.mocked(assertPostVotable).mockRejectedValueOnce(
        new ForbiddenError('VOTE_NOT_ALLOWED', 'Sign in to vote on this board')
      )

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', { name: 'vote_post', arguments: { postId: 'post_test' } })
        )
      )

      const body = (await response.json()) as {
        result: { isError: boolean; content: Array<{ text: string }> }
      }
      expect(body.result.isError).toBe(true)
      expect(body.result.content[0].text).toContain('Sign in to vote on this board')
      expect(vi.mocked(voteOnPost)).not.toHaveBeenCalled()
    })

    // ── proxy_vote tool ─────────────────────────────────────────────────

    it('should handle tools/call for proxy_vote (add)', async () => {
      const handleMcpRequest = await initializeSession()

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'proxy_vote',
            arguments: {
              postId: 'post_test',
              voterPrincipalId: 'principal_voter',
            },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { content: Array<{ text: string }> }
      }
      const text = JSON.parse(body.result.content[0].text)
      expect(text.voted).toBe(true)
      expect(text.voteCount).toBe(7)
      expect(text.voterPrincipalId).toBe('principal_voter')
    })

    it('should handle tools/call for proxy_vote (remove)', async () => {
      const handleMcpRequest = await initializeSession()

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'proxy_vote',
            arguments: {
              action: 'remove',
              postId: 'post_test',
              voterPrincipalId: 'principal_voter',
            },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { content: Array<{ text: string }> }
      }
      const text = JSON.parse(body.result.content[0].text)
      expect(text.removed).toBe(true)
      expect(text.voteCount).toBe(4)
      expect(text.voterPrincipalId).toBe('principal_voter')
    })

    it('should handle proxy_vote with source attribution', async () => {
      const handleMcpRequest = await initializeSession()

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'proxy_vote',
            arguments: {
              postId: 'post_test',
              voterPrincipalId: 'principal_voter',
              sourceType: 'zendesk',
              sourceExternalUrl: 'https://zendesk.com/ticket/123',
            },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { content: Array<{ text: string }> }
      }
      const text = JSON.parse(body.result.content[0].text)
      expect(text.voted).toBe(true)
      expect(text.voteCount).toBe(7)
    })

    it('proxy_vote does NOT enforce the target principal vote tier (intentional team-attributed bypass)', async () => {
      // proxy_vote is a team-authority tool (requireTeamRole) for recording a
      // vote on behalf of a customer (e.g. from a Zendesk ticket). It routes
      // straight to addVoteOnBehalf and deliberately skips assertPostVotable —
      // the per-board vote-tier gate applies to a user voting for THEMSELVES,
      // not to a trusted teammate attributing signal gathered elsewhere.
      // This pins that design: adding assertPostVotable here (which would
      // reject a target outside the board's vote tier) breaks this test on
      // purpose, forcing a conscious decision rather than a silent change.
      const { addVoteOnBehalf } = await import('@/lib/server/domains/posts/post.voting')
      const { assertPostVotable } = await import('@/lib/server/domains/posts/post.access')
      const handleMcpRequest = await initializeSession()

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'proxy_vote',
            arguments: { postId: 'post_test', voterPrincipalId: 'principal_voter' },
          })
        )
      )

      expect(response.status).toBe(200)
      // The vote is recorded for the target...
      expect(vi.mocked(addVoteOnBehalf)).toHaveBeenCalledWith(
        'post_test',
        'principal_voter',
        expect.any(Object),
        expect.any(String)
      )
      // ...without running the per-target vote-tier chokepoint.
      expect(vi.mocked(assertPostVotable)).not.toHaveBeenCalled()
    })

    // ── add_comment tool ────────────────────────────────────────────────

    it('should handle tools/call for add_comment', async () => {
      const handleMcpRequest = await initializeSession()

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'add_comment',
            arguments: { postId: 'post_test', content: 'Great feedback!' },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { content: Array<{ text: string }> }
      }
      const text = JSON.parse(body.result.content[0].text)
      expect(text.id).toBe('comment_new')
      expect(text.content).toBe('Great feedback!')
      expect(text.isPrivate).toBe(false)
    })

    it('should handle tools/call for add_comment with isPrivate', async () => {
      const { createComment } = await import('@/lib/server/domains/comments/comment.service')
      const mockCreateComment = createComment as ReturnType<typeof vi.fn>
      mockCreateComment.mockResolvedValueOnce({
        comment: {
          id: 'comment_private',
          postId: 'post_test',
          content: 'Internal discussion note',
          parentId: null,
          principalId: 'principal_test',
          isTeamMember: true,
          isPrivate: true,
          createdAt: new Date('2026-01-01'),
        },
        post: { id: 'post_test', title: 'Test Post', boardSlug: 'bugs' },
      })

      const handleMcpRequest = await initializeSession()

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'add_comment',
            arguments: {
              postId: 'post_test',
              content: 'Internal discussion note',
              isPrivate: true,
            },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { content: Array<{ text: string }> }
      }
      const text = JSON.parse(body.result.content[0].text)
      expect(text.id).toBe('comment_private')
      expect(text.isPrivate).toBe(true)

      // Verify isPrivate was passed through to the service
      expect(mockCreateComment).toHaveBeenCalledWith(
        expect.objectContaining({ isPrivate: true }),
        expect.any(Object),
        expect.any(Object),
        expect.objectContaining({ attachmentSender: expect.any(Object) })
      )
    })

    it('add_comment fails closed when createComment denies (comment tier / locked / private)', async () => {
      const { createComment } = await import('@/lib/server/domains/comments/comment.service')
      const { ForbiddenError } = await import('@/lib/shared/errors')
      const handleMcpRequest = await initializeSession()
      vi.mocked(createComment).mockRejectedValueOnce(
        new ForbiddenError('FORBIDDEN', 'Only specific groups can comment on this board')
      )

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'add_comment',
            arguments: { postId: 'post_test', content: 'hi' },
          })
        )
      )

      const body = (await response.json()) as {
        result: { isError: boolean; content: Array<{ text: string }> }
      }
      expect(body.result.isError).toBe(true)
      expect(body.result.content[0].text).toContain(
        'Only specific groups can comment on this board'
      )
    })

    // ── update_comment tool ─────────────────────────────────────────────

    it('should handle tools/call for update_comment', async () => {
      const handleMcpRequest = await initializeSession()

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'update_comment',
            arguments: { commentId: 'comment_new', content: 'Updated comment' },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { content: Array<{ text: string }> }
      }
      const text = JSON.parse(body.result.content[0].text)
      expect(text.id).toBe('comment_new')
      expect(text.content).toBe('Updated comment')
    })

    // ── delete_comment tool ─────────────────────────────────────────────

    it('should handle tools/call for delete_comment', async () => {
      const handleMcpRequest = await initializeSession()

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'delete_comment',
            arguments: { commentId: 'comment_new' },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { content: Array<{ text: string }> }
      }
      const text = JSON.parse(body.result.content[0].text)
      expect(text.deleted).toBe(true)
      expect(text.commentId).toBe('comment_new')
    })

    // ── react_to_comment tool ───────────────────────────────────────────

    it('should handle tools/call for react_to_comment', async () => {
      const handleMcpRequest = await initializeSession()

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'react_to_comment',
            arguments: { action: 'add', commentId: 'comment_new', emoji: '👍' },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { content: Array<{ text: string }> }
      }
      const text = JSON.parse(body.result.content[0].text)
      expect(text.added).toBe(true)
      expect(text.emoji).toBe('👍')
    })

    it('react_to_comment passes the caller real-role actor to addReaction (view + isPrivate gate)', async () => {
      // The 4th arg is the policy actor whose canViewPost + isPrivate gate must
      // reflect the reacting caller — only the happy path is pinned today.
      const { addReaction } = await import('@/lib/server/domains/comments/comment.reactions')
      const handleMcpRequest = await initializeSession()

      await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'react_to_comment',
            arguments: { action: 'add', commentId: 'comment_new', emoji: '👍' },
          })
        )
      )

      expect(vi.mocked(addReaction).mock.calls[0][3]).toEqual(
        expect.objectContaining({
          principalId: MOCK_MEMBER_ID,
          role: 'admin',
          principalType: 'user',
        })
      )
    })

    // ── merge_post tool ─────────────────────────────────────────────────

    it('should handle tools/call for merge_post', async () => {
      const handleMcpRequest = await initializeSession()

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'merge_post',
            arguments: { duplicatePostId: 'post_dup', canonicalPostId: 'post_canon' },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { content: Array<{ text: string }> }
      }
      const text = JSON.parse(body.result.content[0].text)
      expect(text.canonicalPost.id).toBe('post_canon')
      expect(text.duplicatePost.id).toBe('post_dup')
    })

    // ── unmerge_post tool ───────────────────────────────────────────────

    it('should handle tools/call for unmerge_post', async () => {
      const handleMcpRequest = await initializeSession()

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'unmerge_post',
            arguments: { postId: 'post_dup' },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { content: Array<{ text: string }> }
      }
      const text = JSON.parse(body.result.content[0].text)
      expect(text.post.id).toBe('post_dup')
      expect(text.canonicalPost.id).toBe('post_canon')
    })

    // ── delete_post tool ──────────────────────────────────────────────

    it('should handle tools/call for delete_post', async () => {
      const { softDeletePost } = await import('@/lib/server/domains/posts/post.user-actions')
      const handleMcpRequest = await initializeSession()

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'delete_post',
            arguments: { postId: 'post_test' },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { content: Array<{ text: string }> }
      }
      const text = JSON.parse(body.result.content[0].text)
      expect(text.deleted).toBe(true)
      expect(text.postId).toBe('post_test')
      expect(vi.mocked(softDeletePost)).toHaveBeenCalledWith(
        'post_test',
        expect.objectContaining({ principalId: MOCK_MEMBER_ID })
      )
    })

    // ── restore_post tool ─────────────────────────────────────────────

    it('should handle tools/call for restore_post', async () => {
      const { restorePost } = await import('@/lib/server/domains/posts/post.user-actions')
      const handleMcpRequest = await initializeSession()

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'restore_post',
            arguments: { postId: 'post_test' },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { content: Array<{ text: string }> }
      }
      const text = JSON.parse(body.result.content[0].text)
      expect(text.restored).toBe(true)
      expect(text.postId).toBe('post_test')
      expect(text.title).toBe('Restored Post')
      expect(vi.mocked(restorePost)).toHaveBeenCalledWith('post_test', expect.any(String))
    })

    // ── delete_post error handling ──────────────────────────────────

    it('should return error when delete_post fails', async () => {
      const { softDeletePost } = await import('@/lib/server/domains/posts/post.user-actions')
      vi.mocked(softDeletePost).mockRejectedValueOnce(new Error('Post has already been deleted'))
      const handleMcpRequest = await initializeSession()

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'delete_post',
            arguments: { postId: 'post_test' },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { isError: boolean; content: Array<{ text: string }> }
      }
      expect(body.result.isError).toBe(true)
      expect(body.result.content[0].text).toContain('Post has already been deleted')
    })

    // ── restore_post error handling ─────────────────────────────────

    it('should return error when restore_post fails (expired)', async () => {
      const { restorePost } = await import('@/lib/server/domains/posts/post.user-actions')
      vi.mocked(restorePost).mockRejectedValueOnce(
        new Error('Posts can only be restored within 30 days of deletion')
      )
      const handleMcpRequest = await initializeSession()

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'restore_post',
            arguments: { postId: 'post_old' },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { isError: boolean; content: Array<{ text: string }> }
      }
      expect(body.result.isError).toBe(true)
      expect(body.result.content[0].text).toContain('30 days')
    })

    // ── create_changelog tool ───────────────────────────────────────────

    it('should handle tools/call for create_changelog', async () => {
      const handleMcpRequest = await initializeSession()

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'create_changelog',
            arguments: { title: 'v1.0', content: 'New features' },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { content: Array<{ text: string }> }
      }
      const text = JSON.parse(body.result.content[0].text)
      expect(text.id).toBe('changelog_new')
      expect(text.status).toBe('draft')
    })

    // ── update_changelog tool ───────────────────────────────────────────

    it('should handle tools/call for update_changelog', async () => {
      const handleMcpRequest = await initializeSession()

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'update_changelog',
            arguments: { changelogId: 'changelog_01test', title: 'Updated Release', publish: true },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { content: Array<{ text: string }> }
      }
      const text = JSON.parse(body.result.content[0].text)
      expect(text.id).toBe('changelog_01test')
      expect(text.status).toBe('published')
    })

    it('passes announceOnLauncher through create_changelog and update_changelog', async () => {
      const { createChangelog, updateChangelog } =
        await import('@/lib/server/domains/changelog/changelog.service')
      const handleMcpRequest = await initializeSession()

      await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'create_changelog',
            arguments: { title: 'v1.0', content: 'New features', announceOnLauncher: false },
          })
        )
      )
      expect(vi.mocked(createChangelog).mock.lastCall?.[0]).toMatchObject({
        announceOnLauncher: false,
      })

      await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'update_changelog',
            arguments: { changelogId: 'changelog_01test', announceOnLauncher: true },
          })
        )
      )
      expect(vi.mocked(updateChangelog).mock.lastCall?.[1]).toMatchObject({
        announceOnLauncher: true,
      })

      await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'update_changelog',
            arguments: { changelogId: 'changelog_01test', title: 'Renamed' },
          })
        )
      )
      expect(vi.mocked(updateChangelog).mock.lastCall?.[1]).not.toHaveProperty('announceOnLauncher')
    })

    // ── delete_changelog tool ───────────────────────────────────────────

    it('should handle tools/call for delete_changelog', async () => {
      const handleMcpRequest = await initializeSession()

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'delete_changelog',
            arguments: { changelogId: 'changelog_01test' },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { content: Array<{ text: string }> }
      }
      const text = JSON.parse(body.result.content[0].text)
      expect(text.deleted).toBe(true)
      expect(text.changelogId).toBe('changelog_01test')
    })

    it('should handle resources/read for boards', async () => {
      const handleMcpRequest = await initializeSession()

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('resources/read', {
            uri: 'quackback://boards',
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { contents: Array<{ text: string }> }
      }
      const boards = JSON.parse(body.result.contents[0].text)
      expect(boards).toHaveLength(1)
      expect(boards[0].name).toBe('Bugs')
    })
  })

  // ===========================================================================
  // Error Responses
  // ===========================================================================

  describe('Error Responses', () => {
    beforeEach(async () => {
      await setupValidAuth()
    })

    it('should return tool error for domain NotFoundError', async () => {
      const { getPostWithDetails } = await import('@/lib/server/domains/posts/post.query')
      vi.mocked(getPostWithDetails).mockRejectedValueOnce(new Error('Post not found'))

      const handleMcpRequest = await initializeSession()

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'get_details',
            arguments: { id: 'post_nonexistent' },
          })
        )
      )

      expect(response.status).toBe(200) // JSON-RPC always returns 200
      const body = (await response.json()) as {
        result: { isError: boolean; content: Array<{ text: string }> }
      }
      expect(body.result.isError).toBe(true)
      expect(body.result.content[0].text).toContain('Post not found')
    })

    it('should handle JSON-RPC method not found', async () => {
      const handleMcpRequest = await initializeSession()

      const response = await handleMcpRequest(mcpRequest(jsonRpcRequest('nonexistent/method')))

      expect(response.status).toBe(200)
      const body = (await response.json()) as { error: { code: number } }
      expect(body.error).toBeDefined()
      expect(body.error.code).toBe(-32601) // Method not found
    })

    it('should handle tool call with unknown tool name', async () => {
      const handleMcpRequest = await initializeSession()

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'nonexistent_tool',
            arguments: {},
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result?: { isError: boolean }
        error?: { code: number }
      }
      // MCP SDK returns either a tool error or a JSON-RPC error for unknown tools
      expect(body.error || body.result?.isError).toBeTruthy()
    })
  })

  // ===========================================================================
  // Scope Enforcement
  // ===========================================================================

  describe('Scope Enforcement', () => {
    /** Initialize an OAuth session with limited scopes, return handleMcpRequest. */
    async function initializeOAuthSession(scopes: string[]) {
      await setupValidOAuth({ scopes })
      const { handleMcpRequest } = await import('../handler')
      await handleMcpRequest(
        oauthRequest(
          jsonRpcRequest('initialize', {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'test', version: '1.0' },
          })
        )
      )
      // Re-setup for next call
      await setupValidOAuth({ scopes })
      return handleMcpRequest
    }

    it('should allow search when the token holds write:feedback (write implies read)', async () => {
      const handleMcpRequest = await initializeOAuthSession(['write:feedback'])

      const response = await handleMcpRequest(
        oauthRequest(
          jsonRpcRequest('tools/call', {
            name: 'search',
            arguments: { query: 'test' },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { isError?: boolean; content: Array<{ text: string }> }
      }
      expect(body.result.isError).not.toBe(true)
      expect(body.result.content[0].text).toContain('posts')
    })

    it('should deny search when read:feedback scope missing', async () => {
      const handleMcpRequest = await initializeOAuthSession(['write:changelog'])

      const response = await handleMcpRequest(
        oauthRequest(
          jsonRpcRequest('tools/call', {
            name: 'search',
            arguments: { query: 'test' },
          })
        )
      )

      expect(response.status).toBe(403)
      expect(response.headers.get('www-authenticate') ?? '').toContain('error="insufficient_scope"')
      expect(response.headers.get('www-authenticate') ?? '').toMatch(
        /scope="[^"]*read:feedback[^"]*"/
      )
    })

    it('should deny create_post when write:feedback scope missing', async () => {
      const handleMcpRequest = await initializeOAuthSession(['read:feedback'])

      const response = await handleMcpRequest(
        oauthRequest(
          jsonRpcRequest('tools/call', {
            name: 'create_post',
            arguments: { boardId: 'board_test', title: 'Test' },
          })
        )
      )

      expect(response.status).toBe(403)
      expect(response.headers.get('www-authenticate') ?? '').toContain('error="insufficient_scope"')
      expect(response.headers.get('www-authenticate') ?? '').toMatch(
        /scope="[^"]*write:feedback[^"]*"/
      )
    })

    it('challenges with the scopes the token holds plus the missing one', async () => {
      const handleMcpRequest = await initializeOAuthSession(['read:feedback', 'read:chat'])

      const response = await handleMcpRequest(
        oauthRequest(
          jsonRpcRequest('tools/call', {
            name: 'create_post',
            arguments: { boardId: 'board_test', title: 'Test' },
          })
        )
      )

      expect(response.status).toBe(403)
      const header = response.headers.get('www-authenticate') ?? ''
      expect(header).toContain('scope="read:feedback write:feedback read:chat"')
      const body = (await response.json()) as {
        result: { isError: boolean; _meta: Record<string, string[]> }
      }
      expect(body.result.isError).toBe(true)
      expect(body.result._meta['mcp/www_authenticate']).toEqual([header])
    })

    it('declares the scope each tool needs in the tool listing', async () => {
      const handleMcpRequest = await initializeOAuthSession(['read:feedback', 'write:feedback'])

      const response = await handleMcpRequest(oauthRequest(jsonRpcRequest('tools/list', {})))
      const body = (await response.json()) as {
        result: { tools: { name: string; _meta?: { securitySchemes?: unknown } }[] }
      }
      const schemes = (name: string) =>
        body.result.tools.find((tool) => tool.name === name)?._meta?.securitySchemes

      expect(schemes('create_post')).toEqual([{ type: 'oauth2', scopes: ['write:feedback'] }])
      // A tool that picks its scope from its arguments declares every read
      // scope a branch can need.
      expect(schemes('search')).toEqual([
        { type: 'oauth2', scopes: ['read:feedback', 'read:article'] },
      ])
      // Every tool declares at least one scope and has a title.
      for (const tool of body.result.tools as {
        name: string
        title?: string
        _meta?: { securitySchemes?: { scopes: string[] }[] }
      }[]) {
        expect(tool.title, tool.name).toMatch(/\S/)
        expect(tool._meta?.securitySchemes?.[0]?.scopes.length, tool.name).toBeGreaterThan(0)
      }
    })

    it('should deny create_changelog when write:changelog scope missing', async () => {
      const handleMcpRequest = await initializeOAuthSession(['read:feedback', 'write:feedback'])

      const response = await handleMcpRequest(
        oauthRequest(
          jsonRpcRequest('tools/call', {
            name: 'create_changelog',
            arguments: { title: 'v1', content: 'New stuff' },
          })
        )
      )

      expect(response.status).toBe(403)
      expect(response.headers.get('www-authenticate') ?? '').toMatch(
        /scope="[^"]*write:changelog[^"]*"/
      )
    })

    it('should deny search(articles) when read:article scope missing', async () => {
      const handleMcpRequest = await initializeOAuthSession(['read:feedback'])

      const response = await handleMcpRequest(
        oauthRequest(
          jsonRpcRequest('tools/call', {
            name: 'search',
            arguments: { query: 'test', entity: 'articles' },
          })
        )
      )

      expect(response.status).toBe(403)
      expect(response.headers.get('www-authenticate') ?? '').toContain('error="insufficient_scope"')
      expect(response.headers.get('www-authenticate') ?? '').toMatch(
        /scope="[^"]*read:article[^"]*"/
      )
    })

    it('should allow search with read:feedback scope', async () => {
      const handleMcpRequest = await initializeOAuthSession(['read:feedback'])

      const response = await handleMcpRequest(
        oauthRequest(
          jsonRpcRequest('tools/call', {
            name: 'search',
            arguments: { query: 'test' },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { content: Array<{ text: string }> }
      }
      expect(body.result.content[0].text).toContain('posts')
    })

    it('should deny triage_post for OAuth portal user (role enforcement)', async () => {
      const { getDeveloperConfig } = await import('@/lib/server/domains/settings/settings.service')
      vi.mocked(getDeveloperConfig).mockResolvedValueOnce(devConfig())
      const handleMcpRequest = await initializeOAuthSession([
        'read:feedback',
        'write:feedback',
        'write:changelog',
      ])
      // Override the OAuth mock to return role: 'user' for the tool call
      await setupValidOAuth({
        role: 'user',
        scopes: ['read:feedback', 'write:feedback', 'write:changelog'],
      })
      // Also need portal access enabled for the tool call auth
      vi.mocked(getDeveloperConfig).mockResolvedValueOnce(devConfig())

      const response = await handleMcpRequest(
        oauthRequest(
          jsonRpcRequest('tools/call', {
            name: 'triage_post',
            arguments: { postId: 'post_test', statusId: 'post_status_updated' },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { isError: boolean; content: Array<{ text: string }> }
      }
      expect(body.result.isError).toBe(true)
      expect(body.result.content[0].text).toContain('team member')
    })

    it('should deny delete_post when write:feedback scope missing', async () => {
      const handleMcpRequest = await initializeOAuthSession(['read:feedback'])

      const response = await handleMcpRequest(
        oauthRequest(
          jsonRpcRequest('tools/call', {
            name: 'delete_post',
            arguments: { postId: 'post_test' },
          })
        )
      )

      expect(response.status).toBe(403)
      expect(response.headers.get('www-authenticate') ?? '').toMatch(
        /scope="[^"]*write:feedback[^"]*"/
      )
    })

    it('should deny restore_post when write:feedback scope missing', async () => {
      const handleMcpRequest = await initializeOAuthSession(['read:feedback'])

      const response = await handleMcpRequest(
        oauthRequest(
          jsonRpcRequest('tools/call', {
            name: 'restore_post',
            arguments: { postId: 'post_test' },
          })
        )
      )

      expect(response.status).toBe(403)
      expect(response.headers.get('www-authenticate') ?? '').toMatch(
        /scope="[^"]*write:feedback[^"]*"/
      )
    })

    it('should deny search posts for OAuth portal user (inbox is team-only)', async () => {
      const { getDeveloperConfig } = await import('@/lib/server/domains/settings/settings.service')
      vi.mocked(getDeveloperConfig).mockResolvedValueOnce(devConfig())
      const handleMcpRequest = await initializeOAuthSession(['read:feedback'])
      await setupValidOAuth({
        role: 'user',
        scopes: ['read:feedback'],
      })
      vi.mocked(getDeveloperConfig).mockResolvedValueOnce(devConfig())

      const response = await handleMcpRequest(
        oauthRequest(
          jsonRpcRequest('tools/call', {
            name: 'search',
            arguments: { query: 'test' },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { isError: boolean; content: Array<{ text: string }> }
      }
      expect(body.result.isError).toBe(true)
      expect(body.result.content[0].text).toContain('team member')
    })

    it('should deny get_details(post) for OAuth portal user (inbox is team-only)', async () => {
      const { getDeveloperConfig } = await import('@/lib/server/domains/settings/settings.service')
      vi.mocked(getDeveloperConfig).mockResolvedValueOnce(devConfig())
      const handleMcpRequest = await initializeOAuthSession(['read:feedback'])
      await setupValidOAuth({
        role: 'user',
        scopes: ['read:feedback'],
      })
      vi.mocked(getDeveloperConfig).mockResolvedValueOnce(devConfig())

      const response = await handleMcpRequest(
        oauthRequest(
          jsonRpcRequest('tools/call', {
            name: 'get_details',
            arguments: { id: 'post_01jx0p1q3rh0d8t5a8j4f7y3p9' },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { isError: boolean; content: Array<{ text: string }> }
      }
      expect(body.result.isError).toBe(true)
      expect(body.result.content[0].text).toContain('team member')
    })

    it('should deny search(articles) for OAuth portal user (help center MCP is team-only)', async () => {
      const { getDeveloperConfig } = await import('@/lib/server/domains/settings/settings.service')
      const { isFeatureEnabled } = await import('@/lib/server/domains/settings/settings.service')
      vi.mocked(isFeatureEnabled).mockResolvedValue(true)
      vi.mocked(getDeveloperConfig).mockResolvedValueOnce(devConfig())
      const handleMcpRequest = await initializeOAuthSession(['read:article'])
      await setupValidOAuth({
        role: 'user',
        scopes: ['read:article'],
      })
      vi.mocked(getDeveloperConfig).mockResolvedValueOnce(devConfig())

      const response = await handleMcpRequest(
        oauthRequest(
          jsonRpcRequest('tools/call', {
            name: 'search',
            arguments: { entity: 'articles', query: 'getting started' },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { isError: boolean; content: Array<{ text: string }> }
      }
      expect(body.result.isError).toBe(true)
      expect(body.result.content[0].text).toContain('team member')
    })

    it('should deny get_details(article) for OAuth portal user (help center MCP is team-only)', async () => {
      const { getDeveloperConfig } = await import('@/lib/server/domains/settings/settings.service')
      const { isFeatureEnabled } = await import('@/lib/server/domains/settings/settings.service')
      vi.mocked(isFeatureEnabled).mockResolvedValue(true)
      vi.mocked(getDeveloperConfig).mockResolvedValueOnce(devConfig())
      const handleMcpRequest = await initializeOAuthSession(['read:article'])
      await setupValidOAuth({
        role: 'user',
        scopes: ['read:article'],
      })
      vi.mocked(getDeveloperConfig).mockResolvedValueOnce(devConfig())

      const response = await handleMcpRequest(
        oauthRequest(
          jsonRpcRequest('tools/call', {
            name: 'get_details',
            arguments: { id: 'kb_article_01jx0p1q3rh0d8t5a8j4f7y3p9' },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { isError: boolean; content: Array<{ text: string }> }
      }
      expect(body.result.isError).toBe(true)
      expect(body.result.content[0].text).toContain('team member')
    })

    it('should deny get_details(changelog) for OAuth portal user (drafts/scheduled are team-only)', async () => {
      const { getDeveloperConfig } = await import('@/lib/server/domains/settings/settings.service')
      vi.mocked(getDeveloperConfig).mockResolvedValueOnce(devConfig())
      const handleMcpRequest = await initializeOAuthSession(['read:feedback'])
      await setupValidOAuth({
        role: 'user',
        scopes: ['read:feedback'],
      })
      vi.mocked(getDeveloperConfig).mockResolvedValueOnce(devConfig())

      const response = await handleMcpRequest(
        oauthRequest(
          jsonRpcRequest('tools/call', {
            name: 'get_details',
            arguments: { id: 'changelog_01jx0p1q3rh0d8t5a8j4f7y3p9' },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { isError: boolean; content: Array<{ text: string }> }
      }
      expect(body.result.isError).toBe(true)
      expect(body.result.content[0].text).toContain('team member')
    })

    it('should deny search showDeleted for OAuth portal user (role enforcement)', async () => {
      const { getDeveloperConfig } = await import('@/lib/server/domains/settings/settings.service')
      vi.mocked(getDeveloperConfig).mockResolvedValueOnce(devConfig())
      const handleMcpRequest = await initializeOAuthSession(['read:feedback', 'write:feedback'])
      await setupValidOAuth({
        role: 'user',
        scopes: ['read:feedback', 'write:feedback'],
      })
      vi.mocked(getDeveloperConfig).mockResolvedValueOnce(devConfig())

      const response = await handleMcpRequest(
        oauthRequest(
          jsonRpcRequest('tools/call', {
            name: 'search',
            arguments: { query: 'deleted', showDeleted: true },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { isError: boolean; content: Array<{ text: string }> }
      }
      expect(body.result.isError).toBe(true)
      expect(body.result.content[0].text).toContain('team member')
    })

    it('should deny delete_post for OAuth portal user (role enforcement)', async () => {
      const { getDeveloperConfig } = await import('@/lib/server/domains/settings/settings.service')
      vi.mocked(getDeveloperConfig).mockResolvedValueOnce(devConfig())
      const handleMcpRequest = await initializeOAuthSession(['read:feedback', 'write:feedback'])
      await setupValidOAuth({
        role: 'user',
        scopes: ['read:feedback', 'write:feedback'],
      })
      vi.mocked(getDeveloperConfig).mockResolvedValueOnce(devConfig())

      const response = await handleMcpRequest(
        oauthRequest(
          jsonRpcRequest('tools/call', {
            name: 'delete_post',
            arguments: { postId: 'post_test' },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { isError: boolean; content: Array<{ text: string }> }
      }
      expect(body.result.isError).toBe(true)
      expect(body.result.content[0].text).toContain('team member')
    })

    it('should grant all scopes to API key users', async () => {
      await setupValidAuth()
      const handleMcpRequest = await initializeSession()

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'create_changelog',
            arguments: { title: 'v1', content: 'New stuff' },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { content: Array<{ text: string }> }
      }
      // Should succeed (not isError) since API keys get all scopes
      expect(JSON.parse(body.result.content[0].text).id).toBe('changelog_new')
    })

    it('create_post builds the policy actor from the caller real role (not forced admin)', async () => {
      // Arrange: a portal user (role 'user') reaching create_post via MCP
      // portal access with the freely-consentable write:feedback scope. The
      // actor handed to createPost must carry the caller's REAL role so the
      // policy gate inside createPost (submit tier + moderation axis) applies
      // — forcing 'admin' would early-return tierAllows for every tier and
      // set requiresApproval:false, bypassing both gates.
      const { getDeveloperConfig } = await import('@/lib/server/domains/settings/settings.service')
      vi.mocked(getDeveloperConfig).mockResolvedValueOnce(devConfig())
      const handleMcpRequest = await initializeOAuthSession(['write:feedback'])
      await setupValidOAuth({ role: 'user', scopes: ['write:feedback'] })
      vi.mocked(getDeveloperConfig).mockResolvedValueOnce(devConfig())

      const { createPost } = await import('@/lib/server/domains/posts/post.service')

      await handleMcpRequest(
        oauthRequest(
          jsonRpcRequest('tools/call', {
            name: 'create_post',
            arguments: { boardId: 'board_test', title: 'X' },
          })
        )
      )

      // The second arg to createPost carries `actor`; its role must be the
      // caller's, so canCreatePost can apply the submit tier + moderation.
      const actor = vi.mocked(createPost).mock.calls[0][1].actor
      expect(actor?.role).toBe('user')
    })

    it('add_comment builds the policy actor from the caller real role (not forced admin)', async () => {
      // A portal user (role 'user') reaching add_comment via MCP portal access:
      // the actor handed to createComment must carry the caller's REAL role so
      // canCreateComment applies the comment tier + moderation axis — forcing
      // 'admin' would bypass both via the isTeamActor early-return.
      const { getDeveloperConfig } = await import('@/lib/server/domains/settings/settings.service')
      vi.mocked(getDeveloperConfig).mockResolvedValueOnce(devConfig())
      const handleMcpRequest = await initializeOAuthSession(['write:feedback'])
      await setupValidOAuth({ role: 'user', scopes: ['write:feedback'] })
      vi.mocked(getDeveloperConfig).mockResolvedValueOnce(devConfig())

      const { createComment } = await import('@/lib/server/domains/comments/comment.service')

      await handleMcpRequest(
        oauthRequest(
          jsonRpcRequest('tools/call', {
            name: 'add_comment',
            arguments: { postId: 'post_test', content: 'hi' },
          })
        )
      )

      // 3rd arg is the policy actor; its role must be the caller's.
      expect(vi.mocked(createComment).mock.calls[0][2]).toEqual(
        expect.objectContaining({ role: 'user', principalType: 'user' })
      )
    })

    it('update_comment runs assertCommentViewable before editing (view-gate on locked board)', async () => {
      // A portal author whose board view was tightened (dropped to team or out
      // of a segment) must not edit the comment via MCP. The view-gate runs
      // first; userEditComment is never reached.
      const { assertCommentViewable } = await import('@/lib/server/domains/posts/post.access')
      const { userEditComment } = await import('@/lib/server/domains/comments/comment.permissions')
      const { NotFoundError } = await import('@/lib/shared/errors')

      const { getDeveloperConfig } = await import('@/lib/server/domains/settings/settings.service')
      vi.mocked(getDeveloperConfig).mockResolvedValueOnce(devConfig())
      const handleMcpRequest = await initializeOAuthSession(['write:feedback'])
      await setupValidOAuth({ role: 'user', scopes: ['write:feedback'] })
      vi.mocked(getDeveloperConfig).mockResolvedValueOnce(devConfig())

      vi.mocked(assertCommentViewable).mockRejectedValueOnce(
        new NotFoundError('COMMENT_NOT_FOUND', 'Comment comment_1 not found')
      )

      const response = await handleMcpRequest(
        oauthRequest(
          jsonRpcRequest('tools/call', {
            name: 'update_comment',
            arguments: { commentId: 'comment_1', content: 'edit' },
          })
        )
      )

      expect(vi.mocked(assertCommentViewable)).toHaveBeenCalledWith(
        'comment_1',
        expect.objectContaining({ role: 'user' })
      )
      expect(vi.mocked(userEditComment)).not.toHaveBeenCalled()
      const body = (await response.json()) as { result: { isError: boolean } }
      expect(body.result.isError).toBe(true)
    })

    it('delete_comment runs assertCommentViewable before the hard cascade delete', async () => {
      // delete_comment runs the irreversible cascading delete. View-gate first,
      // matching the portal path + react_to_comment; deleteComment is never
      // reached when the actor can no longer view the comment's board.
      const { assertCommentViewable } = await import('@/lib/server/domains/posts/post.access')
      const { deleteComment } = await import('@/lib/server/domains/comments/comment.service')
      const { NotFoundError } = await import('@/lib/shared/errors')

      const { getDeveloperConfig } = await import('@/lib/server/domains/settings/settings.service')
      vi.mocked(getDeveloperConfig).mockResolvedValueOnce(devConfig())
      const handleMcpRequest = await initializeOAuthSession(['write:feedback'])
      await setupValidOAuth({ role: 'user', scopes: ['write:feedback'] })
      vi.mocked(getDeveloperConfig).mockResolvedValueOnce(devConfig())

      vi.mocked(assertCommentViewable).mockRejectedValueOnce(
        new NotFoundError('COMMENT_NOT_FOUND', 'Comment comment_1 not found')
      )

      const response = await handleMcpRequest(
        oauthRequest(
          jsonRpcRequest('tools/call', {
            name: 'delete_comment',
            arguments: { commentId: 'comment_1' },
          })
        )
      )

      expect(vi.mocked(assertCommentViewable)).toHaveBeenCalledWith(
        'comment_1',
        expect.objectContaining({ role: 'user' })
      )
      expect(vi.mocked(deleteComment)).not.toHaveBeenCalled()
      const body = (await response.json()) as { result: { isError: boolean } }
      expect(body.result.isError).toBe(true)
    })

    // ── API-key scope enforcement (stored scopes ∩ owner authority) ──────────

    /** Initialize a session authenticated by an API key carrying stored scopes. */
    async function initializeScopedKeySession(scopes: ApiKey['scopes']) {
      const scopedKey = { ...MOCK_API_KEY, scopes }
      const { verifyApiKey } = await import('@/lib/server/domains/api-keys/api-key.service')
      vi.mocked(verifyApiKey).mockResolvedValue(scopedKey)
      mockFindFirst.mockResolvedValue(MOCK_MEMBER_RECORD)
      const { handleMcpRequest } = await import('../handler')
      await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('initialize', {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'test', version: '1.0' },
          })
        )
      )
      vi.mocked(verifyApiKey).mockResolvedValue(scopedKey)
      mockFindFirst.mockResolvedValue(MOCK_MEMBER_RECORD)
      return handleMcpRequest
    }

    it('a read-only scoped API key is denied write tools', async () => {
      const handleMcpRequest = await initializeScopedKeySession(['read:feedback'])

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'create_changelog',
            arguments: { title: 'v1', content: 'New stuff' },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { isError: boolean; content: Array<{ text: string }> }
      }
      expect(body.result.isError).toBe(true)
      expect(body.result.content[0].text).toContain('write:changelog')
    })

    it('a write-only scoped API key can still invoke same-domain read tools', async () => {
      const handleMcpRequest = await initializeScopedKeySession(['write:feedback'])

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'search',
            arguments: { query: 'test' },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { isError?: boolean; content: Array<{ text: string }> }
      }
      expect(body.result.isError).not.toBe(true)
      expect(body.result.content[0].text).toContain('posts')
    })

    it('a read-only scoped API key can still invoke read tools', async () => {
      const handleMcpRequest = await initializeScopedKeySession(['read:feedback'])

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'search',
            arguments: { query: 'test' },
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { isError?: boolean; content: Array<{ text: string }> }
      }
      expect(body.result.isError).not.toBe(true)
      expect(body.result.content[0].text).toContain('posts')
    })

    it('a feedback-scoped API key is denied conversation tools (cross-domain)', async () => {
      const handleMcpRequest = await initializeScopedKeySession(['read:feedback', 'write:feedback'])

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'list_conversations',
            arguments: {},
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { isError: boolean; content: Array<{ text: string }> }
      }
      expect(body.result.isError).toBe(true)
      expect(body.result.content[0].text).toContain('read:chat')
    })
  })

  // ===========================================================================
  // Stateless Behavior
  // ===========================================================================

  describe('Stateless Behavior', () => {
    beforeEach(async () => {
      await setupValidAuth()
    })

    it('should not require a session header', async () => {
      const { handleMcpRequest } = await import('../handler')

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('initialize', {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'test', version: '1.0' },
          })
        )
      )

      expect(response.status).toBe(200)
      // Stateless mode: no Mcp-Session-Id header in response
      expect(response.headers.get('mcp-session-id')).toBeNull()
    })

    it('should handle requests independently (no shared state between calls)', async () => {
      const { handleMcpRequest } = await import('../handler')

      // First request: initialize
      const init1 = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('initialize', {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'client-a', version: '1.0' },
          })
        )
      )
      expect(init1.status).toBe(200)

      await setupValidAuth()

      // Second request: completely new initialize (no session continuity needed)
      const init2 = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('initialize', {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'client-b', version: '2.0' },
          })
        )
      )
      expect(init2.status).toBe(200)
    })

    it('should return JSON response (not SSE)', async () => {
      const { handleMcpRequest } = await import('../handler')

      const response = await handleMcpRequest(
        mcpRequest(
          jsonRpcRequest('initialize', {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'test', version: '1.0' },
          })
        )
      )

      expect(response.status).toBe(200)
      const contentType = response.headers.get('content-type')
      expect(contentType).toContain('application/json')
    })
  })

  // ===========================================================================
  // Conversation tools
  // ===========================================================================

  describe('conversation tools', () => {
    it('list_conversations returns conversations for a team API key', async () => {
      const handle = await initializeSession()
      const { listConversationsForAgent } =
        await import('@/lib/server/domains/conversation/conversation.query')
      vi.mocked(listConversationsForAgent).mockResolvedValue({
        conversations: [
          {
            id: 'conversation_1',
            status: 'open',
            priority: 'none',
            channel: 'messenger',
            subject: 'Hi',
            lastMessagePreview: 'Hi',
            lastMessageAt: '2026-06-05T00:00:00.000Z',
            createdAt: '2026-06-05T00:00:00.000Z',
            visitor: { principalId: 'principal_v', displayName: null, avatarUrl: null },
            assignedAgent: null,
            unreadCount: 0,
            visitorLastReadAt: null,
            agentLastReadAt: null,
            csatRating: null,
            visitorEmail: null,
            resolvedAt: null,
            tags: [],
          },
        ],
        hasMore: false,
        nextCursor: null,
      } as never)

      const res = await handle(
        mcpRequest(jsonRpcRequest('tools/call', { name: 'list_conversations', arguments: {} }))
      )
      const body = (await res.json()) as { result: { content: Array<{ text: string }> } }
      expect(body.result.content[0].text).toContain('conversation_1')
      expect(vi.mocked(listConversationsForAgent)).toHaveBeenCalled()
    })

    it('get_conversation excludes internal notes by default', async () => {
      const handle = await initializeSession()
      const { assertConversationVisible } =
        await import('@/lib/server/domains/conversation/conversation-visibility')
      const { conversationToDTO, listMessages } =
        await import('@/lib/server/domains/conversation/conversation.query')
      vi.mocked(assertConversationVisible).mockResolvedValue({ id: 'conversation_1' } as never)
      vi.mocked(conversationToDTO).mockResolvedValue({
        id: 'conversation_1',
        status: 'open',
        priority: 'none',
        channel: 'messenger',
        subject: null,
        lastMessageAt: '2026-06-05T00:00:00.000Z',
        createdAt: '2026-06-05T00:00:00.000Z',
        visitor: { principalId: 'principal_v', displayName: null, avatarUrl: null },
        assignedAgent: null,
        unreadCount: 0,
        visitorLastReadAt: null,
        agentLastReadAt: null,
        csatRating: null,
        visitorEmail: null,
        resolvedAt: null,
        tags: [],
      } as never)
      vi.mocked(listMessages).mockResolvedValue({
        messages: [],
        hasMore: false,
        nextCursor: null,
      } as never)

      await handle(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'get_conversation',
            arguments: { conversationId: 'conversation_1' },
          })
        )
      )
      expect(vi.mocked(listMessages)).toHaveBeenCalledWith(
        'conversation_1',
        expect.objectContaining({ includeInternal: false })
      )
    })

    it('reply_to_conversation calls sendAgentMessage with the caller as the agent', async () => {
      const handle = await initializeSession()
      const { sendAgentMessage } =
        await import('@/lib/server/domains/conversation/conversation.service')
      vi.mocked(sendAgentMessage).mockResolvedValue({
        message: {
          id: 'conversation_msg_1',
          conversationId: 'conversation_1',
          createdAt: '2026-06-05T00:00:00.000Z',
        },
        conversation: { id: 'conversation_1', status: 'open' },
      } as never)

      await handle(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'reply_to_conversation',
            arguments: { conversationId: 'conversation_1', content: 'On it!' },
          })
        )
      )
      expect(vi.mocked(sendAgentMessage)).toHaveBeenCalledWith(
        'conversation_1',
        'On it!',
        expect.objectContaining({ principalId: expect.any(String) }),
        expect.objectContaining({ role: 'admin' }),
        undefined
      )
    })

    it('set_conversation_status transitions the conversation', async () => {
      const handle = await initializeSession()
      const { setConversationStatus } =
        await import('@/lib/server/domains/conversation/conversation.service')
      vi.mocked(setConversationStatus).mockResolvedValue({
        id: 'conversation_1',
        status: 'closed',
      } as never)

      await handle(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'set_conversation_status',
            arguments: { conversationId: 'conversation_1', status: 'closed' },
          })
        )
      )
      expect(vi.mocked(setConversationStatus)).toHaveBeenCalledWith(
        'conversation_1',
        'closed',
        expect.any(Object)
      )
    })

    it('suggest_post calls suggestPost with the caller as agent', async () => {
      const handle = await initializeSession()
      const { suggestPost } = await import('@/lib/server/domains/conversation/conversation.cards')
      vi.mocked(suggestPost).mockResolvedValue({ messageId: 'conversation_msg_2' } as never)

      await handle(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'suggest_post',
            arguments: {
              conversationId: 'conversation_1',
              boardId: 'board_test',
              title: 'Add dark mode',
              content: 'Customer asked for a night theme.',
            },
          })
        )
      )
      expect(vi.mocked(suggestPost)).toHaveBeenCalledWith(
        expect.objectContaining({
          conversationId: 'conversation_1',
          boardId: 'board_test',
          title: 'Add dark mode',
          content: 'Customer asked for a night theme.',
        }),
        expect.objectContaining({
          agent: expect.objectContaining({ principalId: expect.any(String) }),
          agentActor: expect.objectContaining({ role: 'admin' }),
        })
      )
    })

    it('share_post calls sharePost with the caller as agent', async () => {
      const handle = await initializeSession()
      const { sharePost } = await import('@/lib/server/domains/conversation/conversation.cards')
      vi.mocked(sharePost).mockResolvedValue({
        message: { id: 'conversation_msg_3', conversationId: 'conversation_1' },
        conversation: { id: 'conversation_1', status: 'open' },
      } as never)

      await handle(
        mcpRequest(
          jsonRpcRequest('tools/call', {
            name: 'share_post',
            arguments: { conversationId: 'conversation_1', postId: 'post_test' },
          })
        )
      )
      expect(vi.mocked(sharePost)).toHaveBeenCalledWith(
        expect.objectContaining({ conversationId: 'conversation_1', postId: 'post_test' }),
        expect.objectContaining({
          agent: expect.objectContaining({ principalId: expect.any(String) }),
          agentActor: expect.objectContaining({ role: 'admin' }),
        })
      )
    })

    it('should deny suggest_post when write:chat scope missing', async () => {
      async function initializeOAuthSession(scopes: string[]) {
        await setupValidOAuth({ scopes })
        const { handleMcpRequest } = await import('../handler')
        await handleMcpRequest(
          oauthRequest(
            jsonRpcRequest('initialize', {
              protocolVersion: '2025-03-26',
              capabilities: {},
              clientInfo: { name: 'test', version: '1.0' },
            })
          )
        )
        await setupValidOAuth({ scopes })
        return handleMcpRequest
      }

      const handleMcpRequest = await initializeOAuthSession(['read:chat'])

      const response = await handleMcpRequest(
        oauthRequest(
          jsonRpcRequest('tools/call', {
            name: 'suggest_post',
            arguments: {
              conversationId: 'conversation_1',
              boardId: 'board_test',
              title: 'Add dark mode',
            },
          })
        )
      )

      expect(response.status).toBe(403)
      expect(response.headers.get('www-authenticate') ?? '').toContain('error="insufficient_scope"')
      expect(response.headers.get('www-authenticate') ?? '').toMatch(/scope="[^"]*write:chat[^"]*"/)
    })

    it('should deny share_post when write:chat scope missing', async () => {
      async function initializeOAuthSession(scopes: string[]) {
        await setupValidOAuth({ scopes })
        const { handleMcpRequest } = await import('../handler')
        await handleMcpRequest(
          oauthRequest(
            jsonRpcRequest('initialize', {
              protocolVersion: '2025-03-26',
              capabilities: {},
              clientInfo: { name: 'test', version: '1.0' },
            })
          )
        )
        await setupValidOAuth({ scopes })
        return handleMcpRequest
      }

      const handleMcpRequest = await initializeOAuthSession(['read:chat'])

      const response = await handleMcpRequest(
        oauthRequest(
          jsonRpcRequest('tools/call', {
            name: 'share_post',
            arguments: { conversationId: 'conversation_1', postId: 'post_test' },
          })
        )
      )

      expect(response.status).toBe(403)
      expect(response.headers.get('www-authenticate') ?? '').toMatch(/scope="[^"]*write:chat[^"]*"/)
    })

    it('should deny reply_to_conversation when write:chat scope missing', async () => {
      // Mirror the existing scope-denial tests: use initializeOAuthSession with limited scopes
      async function initializeOAuthSession(scopes: string[]) {
        await setupValidOAuth({ scopes })
        const { handleMcpRequest } = await import('../handler')
        await handleMcpRequest(
          oauthRequest(
            jsonRpcRequest('initialize', {
              protocolVersion: '2025-03-26',
              capabilities: {},
              clientInfo: { name: 'test', version: '1.0' },
            })
          )
        )
        await setupValidOAuth({ scopes })
        return handleMcpRequest
      }

      const handleMcpRequest = await initializeOAuthSession(['read:chat'])

      const response = await handleMcpRequest(
        oauthRequest(
          jsonRpcRequest('tools/call', {
            name: 'reply_to_conversation',
            arguments: { conversationId: 'conversation_1', content: 'Hi' },
          })
        )
      )

      expect(response.status).toBe(403)
      expect(response.headers.get('www-authenticate') ?? '').toMatch(/scope="[^"]*write:chat[^"]*"/)
    })

    it('should deny list_conversations for OAuth portal user (role enforcement)', async () => {
      // Mirror the triage_post role-denial test: a non-team (role: 'user')
      // principal must be rejected by requireTeamRole even with read:chat.
      const { getDeveloperConfig } = await import('@/lib/server/domains/settings/settings.service')
      vi.mocked(getDeveloperConfig).mockResolvedValueOnce(devConfig())
      await setupValidOAuth({ role: 'user', scopes: ['read:chat'] })
      const { handleMcpRequest } = await import('../handler')
      await handleMcpRequest(
        oauthRequest(
          jsonRpcRequest('initialize', {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'test', version: '1.0' },
          })
        )
      )
      await setupValidOAuth({ role: 'user', scopes: ['read:chat'] })
      vi.mocked(getDeveloperConfig).mockResolvedValueOnce(devConfig())

      const response = await handleMcpRequest(
        oauthRequest(
          jsonRpcRequest('tools/call', {
            name: 'list_conversations',
            arguments: {},
          })
        )
      )

      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        result: { isError: boolean; content: Array<{ text: string }> }
      }
      expect(body.result.isError).toBe(true)
      expect(body.result.content[0].text).toContain('team member')
    })
  })

  // ===========================================================================
  // GET and DELETE methods
  // ===========================================================================

  describe('HTTP Methods', () => {
    it('should reject GET without session (stateless mode)', async () => {
      await setupValidAuth()

      const { handleMcpRequest } = await import('../handler')

      const request = new Request('https://example.com/api/mcp', {
        method: 'GET',
        headers: {
          Accept: 'text/event-stream',
          Authorization: 'Bearer qb_valid_key',
        },
      })

      const response = await handleMcpRequest(request)
      // Transport handles GET; in stateless mode it's a no-op
      expect([200, 400, 405]).toContain(response.status)
    })

    it('should handle DELETE request in stateless mode', async () => {
      await setupValidAuth()

      const { handleMcpRequest } = await import('../handler')

      const request = new Request('https://example.com/api/mcp', {
        method: 'DELETE',
        headers: { Authorization: 'Bearer qb_valid_key' },
      })

      const response = await handleMcpRequest(request)
      // Stateless: DELETE either succeeds as no-op (200) or rejects (405)
      expect([200, 405]).toContain(response.status)
    })
  })

  // ===========================================================================
  // Audit attribution
  // ===========================================================================

  describe('Audit attribution', () => {
    const createPostCall = () =>
      jsonRpcRequest('tools/call', {
        name: 'create_post',
        arguments: { boardId: 'board_test', title: 'Attributed' },
      })

    /** Capture the attribution the write sees at the moment it runs. */
    async function attributionSeenByCreatePost() {
      const { createPost } = await import('@/lib/server/domains/posts/post.service')
      const { getAuditAttribution } = await import('@/lib/server/audit/attribution')
      const seen: unknown[] = []
      vi.mocked(createPost).mockImplementationOnce(async () => {
        seen.push(getAuditAttribution())
        return {
          id: 'post_new',
          title: 'Attributed',
          boardId: 'board_test',
          statusId: 'post_status_test',
          createdAt: new Date('2026-01-01'),
        } as never
      })
      return seen
    }

    it('runs an OAuth tool call as the client, on behalf of the user who granted it', async () => {
      const { verifyAccessTokenRequest } = await import('better-auth/oauth2')
      vi.mocked(verifyAccessTokenRequest).mockResolvedValue({
        sub: MOCK_USER_ID,
        principalId: MOCK_MEMBER_ID,
        scope: 'read:feedback write:feedback',
        name: 'Jane Admin',
        email: 'jane@example.com',
        client_id: 'client_desktop',
        azp: 'client_desktop',
      })
      // The client's registered name rides on the principal re-read.
      mockFindFirst.mockResolvedValue({ role: 'admin', clientName: 'Claude Desktop' })
      const seen = await attributionSeenByCreatePost()

      const { handleMcpRequest } = await import('../handler')
      const response = await handleMcpRequest(oauthRequest(createPostCall()))

      expect(response.status).toBe(200)
      expect(seen).toEqual([
        {
          channel: 'mcp',
          credentialKind: 'oauth_client',
          credentialId: 'client_desktop',
          clientName: 'Claude Desktop',
          onBehalfOfPrincipalId: MOCK_MEMBER_ID,
        },
      ])
      // One read for role and client name, never a second round-trip.
      expect(mockFindFirst).toHaveBeenCalledTimes(1)
      expect(mockFindFirst.mock.calls[0][0]).toHaveProperty('extras.clientName')
    })

    it('audits an OAuth write once, as the client, for the user', async () => {
      const { verifyAccessTokenRequest } = await import('better-auth/oauth2')
      vi.mocked(verifyAccessTokenRequest).mockResolvedValue({
        sub: MOCK_USER_ID,
        principalId: MOCK_MEMBER_ID,
        scope: 'read:feedback write:feedback',
        name: 'Jane Admin',
        email: 'jane@example.com',
        client_id: 'client_desktop',
      })
      mockFindFirst.mockResolvedValue({ role: 'admin', clientName: 'Claude Desktop' })

      const { handleMcpRequest } = await import('../handler')
      const response = await handleMcpRequest(oauthRequest(createPostCall()))

      expect(response.status).toBe(200)
      expect(mockAuditInsertValues).toHaveBeenCalledTimes(1)
      expect(mockAuditInsertValues.mock.calls[0]).toEqual([
        expect.objectContaining({
          eventType: 'mcp.tool_call',
          eventOutcome: 'success',
          actorUserId: MOCK_USER_ID,
          authMethod: 'oauth',
          channel: 'mcp',
          credentialKind: 'oauth_client',
          credentialId: 'client_desktop',
          clientName: 'Claude Desktop',
          onBehalfOfPrincipalId: MOCK_MEMBER_ID,
          metadata: { tool: 'create_post' },
        }),
      ])
    })

    it('does not audit a read-only tool call', async () => {
      await setupValidAuth()
      const { handleMcpRequest } = await import('../handler')
      const response = await handleMcpRequest(
        mcpRequest(jsonRpcRequest('tools/call', { name: 'search', arguments: { query: 'x' } }))
      )
      expect(response.status).toBe(200)
      expect(mockAuditInsertValues).not.toHaveBeenCalled()
    })

    it('labels the request MCP from the start, so nothing in it reads as the REST API', async () => {
      await setupValidAuth()
      entitlementGate.seen.length = 0
      const { runWithAuditAttribution } = await import('@/lib/server/audit/attribution')
      const { handleMcpRequest } = await import('../handler')

      // Inside the request middleware's own slot, as every request is.
      const response = await runWithAuditAttribution(null, () =>
        handleMcpRequest(mcpRequest(jsonRpcRequest('tools/list')))
      )

      expect(response.status).toBe(200)
      expect(entitlementGate.seen).toEqual([
        {
          channel: 'mcp',
          credentialKind: 'api_key',
          credentialId: MOCK_API_KEY.id,
          clientName: 'Test Key',
          onBehalfOfPrincipalId: MOCK_API_KEY.createdById,
        },
      ])
    })

    it('labels an OAuth request as its client from the moment it is known', async () => {
      const { verifyAccessTokenRequest } = await import('better-auth/oauth2')
      vi.mocked(verifyAccessTokenRequest).mockResolvedValue({
        sub: MOCK_USER_ID,
        principalId: MOCK_MEMBER_ID,
        scope: 'read:feedback',
        client_id: 'client_desktop',
      })
      mockFindFirst.mockResolvedValue({ role: 'admin', clientName: 'Claude Desktop' })
      entitlementGate.seen.length = 0
      const { runWithAuditAttribution } = await import('@/lib/server/audit/attribution')
      const { handleMcpRequest } = await import('../handler')

      await runWithAuditAttribution(null, () =>
        handleMcpRequest(oauthRequest(jsonRpcRequest('tools/list')))
      )

      expect(entitlementGate.seen).toEqual([
        {
          channel: 'mcp',
          credentialKind: 'oauth_client',
          credentialId: 'client_desktop',
          clientName: 'Claude Desktop',
          onBehalfOfPrincipalId: MOCK_MEMBER_ID,
        },
      ])
    })

    it('runs an API-key tool call as the key, on behalf of the teammate who created it', async () => {
      await setupValidAuth()
      const seen = await attributionSeenByCreatePost()

      const { handleMcpRequest } = await import('../handler')
      const response = await handleMcpRequest(mcpRequest(createPostCall()))

      expect(response.status).toBe(200)
      expect(seen).toEqual([
        {
          channel: 'mcp',
          credentialKind: 'api_key',
          credentialId: MOCK_API_KEY.id,
          clientName: 'Test Key',
          onBehalfOfPrincipalId: MOCK_API_KEY.createdById,
        },
      ])
    })
  })
})

// The plan gate reads isFeatureLive('mcpServer'). MCP is not a grace feature,
// so it stops at once on a drop, and the refusal is the same 402 body as the
// entitlement gate it replaced.
describe('MCP plan gate and the plan limits pause', () => {
  it.each(['tierOff', 'grace', 'enforced', 'included'] as const)(
    'in the %s state',
    async (state) => {
      const { setFeatureState } =
        await import('@/lib/server/domains/plan-limits/__tests__/feature-states')
      const { storedCloud } =
        await import('@/lib/server/domains/settings/cloud/__tests__/cloud-fixture')
      const { resolveCloudConfig } =
        await import('@/lib/server/domains/settings/cloud/cloud.service')
      const { buildRefusal } = await import('@/lib/server/domains/settings/cloud/entitlements')
      const { getWorkspaceSettings } =
        await import('@/lib/server/domains/settings/settings.service')
      await setupValidAuth()
      const cloud = storedCloud('free')
      vi.mocked(getWorkspaceSettings).mockResolvedValue({ settings: { cloud } } as never)
      setFeatureState(state, 'mcpServer')
      try {
        const { handleMcpRequest } = await import('../handler')
        const response = await handleMcpRequest(mcpRequest(jsonRpcRequest('tools/list')))
        if (state === 'included') {
          expect(response.status).toBe(200)
        } else {
          const refusal = buildRefusal(resolveCloudConfig(cloud), 'mcpServer')
          expect(response.status).toBe(402)
          expect(await response.json()).toEqual({
            jsonrpc: '2.0',
            error: { code: -32001, message: refusal.message, data: refusal.toResponseBody() },
            // The refusal answers the request it refuses (JSON-RPC 2.0 §5).
            id: 1,
          })
        }
      } finally {
        setFeatureState('tierOff')
        vi.mocked(getWorkspaceSettings).mockResolvedValue(null)
      }
    }
  )
})

describe('createJsonMcpHandler', () => {
  it("builds the handler without the SDK's JSON-mode notice, and passes later warnings on", async () => {
    const { createJsonMcpHandler } = await import('../handler')
    const original = console.warn
    const seen: unknown[][] = []
    console.warn = (...data: unknown[]) => void seen.push(data)
    try {
      // The factory only runs per call, never at construction.
      const handler = createJsonMcpHandler((() => undefined) as never, { responseMode: 'json' })
      await handler.close()
      console.warn('after construction')
    } finally {
      console.warn = original
    }
    expect(seen.flat().some((d) => String(d).includes("responseMode: 'json'"))).toBe(false)
    expect(seen).toEqual([['after construction']])
  })

  it('restores console.warn after building', async () => {
    const { createJsonMcpHandler } = await import('../handler')
    const original = console.warn
    const handler = createJsonMcpHandler((() => undefined) as never, { responseMode: 'json' })
    await handler.close()
    expect(console.warn).toBe(original)
  })
})
