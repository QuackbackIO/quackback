/**
 * Event targets resolution for `post.mentioned`.
 *
 * Verifies:
 * - Happy path: a real principal with an email gets ONE notification target
 *   AND ONE email target
 * - Missing principal: no notification or email targets are produced
 * - Principal without email: notification target appears, email target does not
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

// --- Cache mocks ---
const mockCacheGet = vi.fn()
const mockCacheSet = vi.fn()

vi.mock('@/lib/server/cache', () => ({
  cacheGet: (...args: unknown[]) => mockCacheGet(...args),
  cacheSet: (...args: unknown[]) => mockCacheSet(...args),
  cacheDel: vi.fn(),
  CACHE_KEYS: {
    WORKSPACE_SETTINGS: 'settings:workspace',
    INTEGRATION_MAPPINGS: 'hooks:integration-mappings',
    ACTIVE_WEBHOOKS: 'hooks:webhooks-active',
    SLACK_CHANNELS: 'slack:channels',
  },
}))

// --- DB mocks ---
//
// getMentionTargets selects from `principal` left-joined to `user`. We mock
// the select() chain so we can return whatever rows the test wants.
const mockSelect = vi.fn()
const mockFrom = vi.fn()
const mockLeftJoin = vi.fn()
const mockInnerJoin = vi.fn()
const mockDbWhere = vi.fn()
const mockLimit = vi.fn()
const mockFindMany = vi.fn()

// Spread the real db module so tables/operators stay current; override only what this suite drives.
vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: {
    select: (...args: unknown[]) => mockSelect(...args),
    query: {
      webhooks: {
        findMany: (...args: unknown[]) => mockFindMany(...args),
      },
    },
  },
  eq: vi.fn((a: unknown, b: unknown) => ({ _eq: [a, b] })),
  and: vi.fn((...args: unknown[]) => ({ _and: args })),
  or: vi.fn(),
  isNull: vi.fn(),
  inArray: vi.fn(),
}))

// --- Other mocks ---
// No mentioner here is an API key (the API key case runs on Postgres in
// api-key-feedback-author.db.test.ts), so its lookup reads nothing.
// The mentioned post or comment carries no files here; the files a mention
// email lists are read on Postgres in feedback-email-file-links.db.test.ts.
vi.mock('@/lib/server/events/email-file-links', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/events/email-file-links')>()),
  commentFileLinksForEmail: vi.fn(async () => []),
  postFileLinksForEmail: vi.fn(async () => []),
}))
vi.mock('@/lib/server/domains/principals/principal-display', () => ({
  loadApiKeyFeedbackAuthors: vi.fn(async () => new Map()),
}))
vi.mock('@/lib/server/integrations/encryption', () => ({
  decryptSecrets: vi.fn((s: string) => JSON.parse(s)),
}))

vi.mock('@/lib/server/domains/webhooks/encryption', () => ({
  decryptWebhookSecret: vi.fn((s: string) => s),
}))

const mockBatchGetNotificationPreferences = vi.fn().mockResolvedValue(new Map())
const mockBatchGenerateUnsubscribeTokens = vi.fn().mockResolvedValue(new Map())

vi.mock('@/lib/server/domains/subscriptions/subscription.service', () => ({
  getSubscribersForEvent: vi.fn().mockResolvedValue([]),
  batchGetNotificationPreferences: (...args: unknown[]) =>
    mockBatchGetNotificationPreferences(...args),
  batchGenerateUnsubscribeTokens: (...args: unknown[]) =>
    mockBatchGenerateUnsubscribeTokens(...args),
}))

vi.mock('@/lib/server/domains/ai/config', () => ({
  getOpenAI: vi.fn().mockReturnValue(null),
}))

// Portal access has its own suite (portal-access-recipients.db.test.ts); here
// the portal is public, so it lets every mentioned person through.
vi.mock('@/lib/server/domains/settings/portal-access.recipients', () => ({
  principalsWithPortalAccess: async (ids: readonly string[]) => new Set(ids),
}))

vi.mock('../hook-context', () => ({
  buildHookContext: vi.fn().mockResolvedValue({
    workspaceName: 'Test Workspace',
    portalBaseUrl: 'https://test.quackback.io',
    logoUrl: 'https://test.quackback.io/logo.png',
  }),
}))

vi.mock('../hook-utils', () => ({
  stripHtml: vi.fn((s: string) => s),
  truncate: vi.fn((s: string) => s),
}))

// The feedback surface's sender; which address it is is pinned in
// sender-resolver.db.test.ts.
const resolveSender = vi.hoisted(() => vi.fn())
vi.mock('@/lib/server/domains/channel-accounts/sender-resolver', () => ({ resolveSender }))

// Feedback is on unless a case switches it off.
const featureFlags = vi.hoisted(() => ({ feedback: true, throws: false }))
vi.mock('@/lib/server/domains/settings/settings.service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/settings/settings.service')>()),
  getFeatureFlags: async () => {
    if (featureFlags.throws) throw new Error('settings unavailable')
    return { feedback: featureFlags.feedback }
  },
}))

// Import after mocks
const { getHookTargets } = await import('../targets')

beforeEach(() => {
  vi.clearAllMocks()
  featureFlags.feedback = true
  featureFlags.throws = false
  resolveSender.mockResolvedValue({
    from: 'ideas@acme.example',
    source: 'default',
    senderName: 'Acme Ideas',
  })
  mockCacheGet.mockResolvedValue(null)
  mockCacheSet.mockResolvedValue(undefined)
  // Default: no integration mappings, no webhooks
  mockCacheGet
    .mockResolvedValueOnce([]) // INTEGRATION_MAPPINGS
    .mockResolvedValueOnce([]) // ACTIVE_WEBHOOKS
})

/**
 * Wire up the select chain so it returns `rows` for the mention query.
 * The mention query is select().from(principal).leftJoin(user).where(eq).limit(1)
 *
 * filterSubscribersByPostAudience also runs a select(...).from(posts)
 * .innerJoin(boards).where(...).limit(1). Queue a public-audience post
 * row second so the fast-path triggers and the mentioned principal
 * passes the audience filter.
 */
function setupMentionDbChain(
  rows: unknown[],
  // The mentioning principal, read third for the mentioner's name.
  mentioner: unknown[] = [{ displayName: 'Bea' }]
) {
  // mockReset (vs clearAllMocks in beforeEach) so leftover
  // mockResolvedValueOnce queues from prior tests don't carry over.
  mockLimit.mockReset()
  mockLimit.mockResolvedValueOnce(rows).mockResolvedValueOnce([
    {
      moderationState: 'published',
      principalId: 'prn_author',
      access: {
        view: 'anonymous',
        vote: 'anonymous',
        comment: 'anonymous',
        submit: 'anonymous',
        segments: { view: [], vote: [], comment: [], submit: [] },
        moderation: { anonPosts: 'inherit', signedPosts: 'inherit', comments: 'inherit' },
      },
    },
  ])
  mockLimit.mockResolvedValueOnce(mentioner)
  mockDbWhere.mockReturnValue({ limit: mockLimit })
  mockLeftJoin.mockReturnValue({ where: mockDbWhere })
  mockInnerJoin.mockReturnValue({ where: mockDbWhere })
  mockFrom.mockReturnValue({ leftJoin: mockLeftJoin, innerJoin: mockInnerJoin, where: mockDbWhere })
  mockSelect.mockReturnValue({ from: mockFrom })
}

function makePostMentionedEvent() {
  return {
    id: 'evt-1',
    type: 'post.mentioned' as const,
    timestamp: '2025-01-01T00:00:00Z',
    actor: { type: 'user' as const, userId: 'user_actor', email: 'actor@test.com' },
    data: {
      postId: 'post_1',
      postTitle: 'A test post',
      postUrl: 'https://test.quackback.io/b/bugs/posts/post_1',
      mentionedPrincipalId: 'principal_mentioned',
      mentioningPrincipalId: 'principal_actor',
      excerpt: 'Hey @alice, what do you think?',
    },
  }
}

describe('post.mentioned target resolution', () => {
  it('returns one notification target and one email target when principal has email', async () => {
    setupMentionDbChain([
      {
        id: 'principal_mentioned',
        type: 'user',
        role: 'user',
        email: 'alice@example.com',
      },
    ])
    mockBatchGenerateUnsubscribeTokens.mockResolvedValueOnce(
      new Map([['principal_mentioned', 'token-abc']])
    )

    const targets = await getHookTargets(makePostMentionedEvent())

    const notificationTargets = targets.filter((t) => t.type === 'notification')
    const emailTargets = targets.filter((t) => t.type === 'email')

    expect(notificationTargets).toHaveLength(1)
    expect(notificationTargets[0].target).toEqual({
      principalIds: ['principal_mentioned'],
    })

    expect(emailTargets).toHaveLength(1)
    expect(emailTargets[0].target).toMatchObject({
      email: 'alice@example.com',
      unsubscribeUrl: 'https://test.quackback.io/unsubscribe?token=token-abc',
    })
    expect(emailTargets[0].config).toMatchObject({
      postTitle: 'A test post',
      postUrl: 'https://test.quackback.io/b/bugs/posts/post_1',
      workspaceName: 'Test Workspace',
      mentionerName: 'Bea',
      from: 'ideas@acme.example',
      fromDisplayName: 'Acme Ideas',
    })
    // The relayed event carries no actor name; both name the mentioner.
    expect(notificationTargets[0].config).toMatchObject({ mentionerName: 'Bea' })
    expect(resolveSender).toHaveBeenCalledWith({ surface: 'feedback' })
    // Token was issued with action=unsubscribe_all (global mute) since the
    // user didn't subscribe to the post — they were tagged.
    expect(mockBatchGenerateUnsubscribeTokens).toHaveBeenCalledWith([
      {
        principalId: 'principal_mentioned',
        postId: 'post_1',
        action: 'unsubscribe_all',
      },
    ])
  })

  it("falls back to the mentioner's account name when their principal has none", async () => {
    setupMentionDbChain(
      [{ id: 'principal_mentioned', type: 'user', role: 'user', email: 'alice@example.com' }],
      [{ displayName: null, userName: 'Bea Account' }]
    )
    const targets = await getHookTargets(makePostMentionedEvent())
    const bell = targets.find((t) => t.type === 'notification')
    expect(bell?.config).toMatchObject({ mentionerName: 'Bea Account' })
  })

  it("never names a service actor by its event source ('api', 'mcp')", async () => {
    setupMentionDbChain(
      [{ id: 'principal_mentioned', type: 'user', role: 'user', email: 'alice@example.com' }],
      [{ displayName: null, userName: null }]
    )
    const event = {
      ...makePostMentionedEvent(),
      actor: { type: 'service' as const, principalId: 'principal_actor', displayName: 'api' },
    }
    const targets = await getHookTargets(event)
    const bell = targets.find((t) => t.type === 'notification')
    expect(bell?.config).toMatchObject({ mentionerName: null })
  })

  it('leaves the mentioner unnamed when their principal has no name', async () => {
    setupMentionDbChain(
      [{ id: 'principal_mentioned', type: 'user', role: 'user', email: 'alice@example.com' }],
      [{ displayName: null, userName: null }]
    )
    const targets = await getHookTargets(makePostMentionedEvent())
    const bell = targets.find((t) => t.type === 'notification')
    expect(bell?.config).toMatchObject({ mentionerName: null })
  })

  it('notifies nobody when the principal mentioned themselves', async () => {
    setupMentionDbChain([
      { id: 'principal_actor', type: 'user', role: 'user', email: 'self@example.com' },
    ])
    const event = makePostMentionedEvent()
    event.data.mentionedPrincipalId = 'principal_actor'

    const targets = await getHookTargets(event)

    expect(targets.filter((t) => t.type === 'notification' || t.type === 'email')).toEqual([])
  })

  it('drops the email target when the principal has emailMuted=true', async () => {
    setupMentionDbChain([
      {
        id: 'principal_mentioned',
        type: 'user',
        role: 'user',
        email: 'muted@example.com',
      },
    ])
    mockBatchGetNotificationPreferences.mockResolvedValueOnce(
      new Map([
        [
          'principal_mentioned',
          { emailMuted: true, emailStatusChange: true, emailNewComment: true },
        ],
      ])
    )

    const targets = await getHookTargets(makePostMentionedEvent())

    // In-app notification still fires — only the email side is muted.
    expect(targets.filter((t) => t.type === 'notification')).toHaveLength(1)
    expect(targets.filter((t) => t.type === 'email')).toHaveLength(0)
    expect(mockBatchGenerateUnsubscribeTokens).not.toHaveBeenCalled()
  })

  it('returns no notification or email targets when the principal does not exist', async () => {
    setupMentionDbChain([]) // principal lookup returns nothing

    const targets = await getHookTargets(makePostMentionedEvent())

    const notificationTargets = targets.filter((t) => t.type === 'notification')
    const emailTargets = targets.filter((t) => t.type === 'email')

    expect(notificationTargets).toHaveLength(0)
    expect(emailTargets).toHaveLength(0)
  })

  it('returns notification target but no email target when principal has no email', async () => {
    setupMentionDbChain([
      {
        id: 'principal_mentioned',
        type: 'user',
        role: 'user',
        email: null, // user with no email
      },
    ])

    const targets = await getHookTargets(makePostMentionedEvent())

    const notificationTargets = targets.filter((t) => t.type === 'notification')
    const emailTargets = targets.filter((t) => t.type === 'email')

    expect(notificationTargets).toHaveLength(1)
    expect(notificationTargets[0].target).toEqual({
      principalIds: ['principal_mentioned'],
    })

    expect(emailTargets).toHaveLength(0)
  })
})

describe('mention email — reachable only via a contact address', () => {
  it('emails the contact address when the account address is a placeholder', async () => {
    // Someone whose provider releases no email carries a synthetic placeholder
    // on the account. The old truthiness check on `email` handed that
    // placeholder to the transport, which dropped it silently — so a person
    // with a perfectly good contact address on file received nothing.
    setupMentionDbChain([
      {
        id: 'principal_mentioned',
        type: 'user',
        role: 'user',
        email: 'sso-oidc-abc-deadbeef@anon.quackback.io',
        contactEmail: 'reachable@example.com',
      },
    ])

    const targets = await getHookTargets(makePostMentionedEvent())
    const emailTargets = targets.filter((t) => t.type === 'email')

    expect(emailTargets).toHaveLength(1)
    expect((emailTargets[0].target as { email: string }).email).toBe('reachable@example.com')
  })

  it('produces no email target when both addresses are placeholders', async () => {
    setupMentionDbChain([
      {
        id: 'principal_mentioned',
        type: 'user',
        role: 'user',
        email: 'sso-oidc-abc-deadbeef@anon.quackback.io',
        contactEmail: null,
      },
    ])

    const targets = await getHookTargets(makePostMentionedEvent())
    expect(targets.filter((t) => t.type === 'email')).toHaveLength(0)
  })
})

describe('comment.mentioned target resolution', () => {
  function makeCommentMentionedEvent(isPrivate = false) {
    const base = makePostMentionedEvent()
    return {
      ...base,
      type: 'comment.mentioned' as const,
      data: { ...base.data, commentId: 'comment_9', isPrivate },
    }
  }
  const person = (role: string) => [
    { id: 'principal_mentioned', type: 'user', role, email: 'alice@example.com' },
  ]

  it('tells the person in the app and by email, linking to the comment', async () => {
    setupMentionDbChain(person('user'))

    const targets = await getHookTargets(makeCommentMentionedEvent())

    const bell = targets.filter((t) => t.type === 'notification')
    expect(bell).toHaveLength(1)
    expect(bell[0].target).toEqual({ principalIds: ['principal_mentioned'] })
    expect(bell[0].config).toMatchObject({ mentionerName: 'Bea', commentId: 'comment_9' })
    const mail = targets.filter((t) => t.type === 'email')
    expect(mail).toHaveLength(1)
    expect(mail[0].config).toMatchObject({
      postTitle: 'A test post',
      postUrl: 'https://test.quackback.io/b/bugs/posts/post_1#comment-comment_9',
    })
  })

  it('honours the "Mentioned in a comment" email switch, not the post one', async () => {
    setupMentionDbChain(person('user'))
    mockBatchGetNotificationPreferences.mockResolvedValueOnce(
      new Map([
        [
          'principal_mentioned',
          {
            emailMuted: false,
            emailStatusChange: true,
            emailNewComment: true,
            matrix: { comment_mentioned: { email: false } },
          },
        ],
      ])
    )

    const targets = await getHookTargets(makeCommentMentionedEvent())

    expect(targets.filter((t) => t.type === 'notification')).toHaveLength(1)
    expect(targets.filter((t) => t.type === 'email')).toHaveLength(0)
  })

  it('never tells a portal user about a private comment', async () => {
    setupMentionDbChain(person('user'))

    const targets = await getHookTargets(makeCommentMentionedEvent(true))

    expect(targets.filter((t) => t.type === 'notification' || t.type === 'email')).toEqual([])
  })

  it('tells a teammate about a private comment', async () => {
    setupMentionDbChain(person('member'))

    const targets = await getHookTargets(makeCommentMentionedEvent(true))

    expect(targets.filter((t) => t.type === 'notification')).toHaveLength(1)
  })
})

describe('mention emails follow the Feedback product', () => {
  const person = {
    id: 'principal_mentioned',
    type: 'user',
    role: 'user',
    email: 'alice@example.com',
  }

  it('sends the bell but no email for a post mention while Feedback is off', async () => {
    featureFlags.feedback = false
    setupMentionDbChain([person])
    const targets = await getHookTargets(makePostMentionedEvent())
    expect(targets.map((t) => t.type)).toEqual(['notification'])
  })

  it('sends the bell but no email for a comment mention while Feedback is off', async () => {
    featureFlags.feedback = false
    setupMentionDbChain([person])
    const targets = await getHookTargets({
      ...makePostMentionedEvent(),
      type: 'comment.mentioned' as const,
      data: { ...makePostMentionedEvent().data, commentId: 'comment_1', isPrivate: false },
    } as never)
    expect(targets.map((t) => t.type)).toEqual(['notification'])
  })

  it('fails open: an unreadable flag still yields the bell and the email', async () => {
    featureFlags.throws = true
    setupMentionDbChain([person])
    const targets = await getHookTargets(makePostMentionedEvent())
    expect(targets.map((t) => t.type).sort()).toEqual(['email', 'notification'])
  })

  it('sends both while Feedback is on', async () => {
    setupMentionDbChain([person])
    const targets = await getHookTargets(makePostMentionedEvent())
    expect(targets.map((t) => t.type).sort()).toEqual(['email', 'notification'])
  })
})
