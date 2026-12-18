/**
 * Event targets caching tests.
 *
 * Verifies:
 * - Integration mappings are fetched from cache when available
 * - Integration mappings are queried from DB and cached on miss
 * - Event type filtering happens in JS after cache hit
 * - Webhook routing sees current subscriptions even if an older lookup finishes late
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
const mockSelect = vi.fn()
const mockFrom = vi.fn()
const mockInnerJoin = vi.fn()
const mockDbWhere = vi.fn()
const mockFindMany = vi.fn()

vi.mock('@/lib/server/db', async (importOriginal) => ({
  // Spread the real db module so tables/operators stay current; override only what this suite drives.
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: {
    select: (...args: unknown[]) => mockSelect(...args),
    query: {
      webhooks: {
        findMany: (...args: unknown[]) => mockFindMany(...args),
      },
    },
  },
  eq: vi.fn(),
  and: vi.fn(),
  isNull: vi.fn(),
  inArray: vi.fn(),
}))

// --- Other mocks ---
vi.mock('@/lib/server/integrations/encryption', () => ({
  decryptSecrets: vi.fn((s: string) => JSON.parse(s)),
}))

vi.mock('@/lib/server/domains/webhooks/encryption', () => ({
  decryptWebhookSecret: vi.fn((s: string) => s),
}))

vi.mock('@/lib/server/domains/subscriptions/subscription.service', () => ({
  getSubscribersForEvent: vi.fn().mockResolvedValue([]),
  batchGetNotificationPreferences: vi.fn().mockResolvedValue(new Map()),
  batchGenerateUnsubscribeTokens: vi.fn().mockResolvedValue(new Map()),
}))

vi.mock('@/lib/server/domains/ai/config', () => ({
  getOpenAI: vi.fn().mockReturnValue(null),
}))

vi.mock('../hook-context', () => ({
  buildHookContext: vi.fn().mockResolvedValue({
    workspaceName: 'Test',
    portalBaseUrl: 'https://test.quackback.io',
  }),
}))

vi.mock('../hook-utils', () => ({
  stripHtml: vi.fn((s: string) => s),
  truncate: vi.fn((s: string) => s),
}))

// Import after mocks
const { getHookTargets } = await import('../targets')

beforeEach(() => {
  vi.clearAllMocks()
  mockCacheGet.mockResolvedValue(null)
  mockCacheSet.mockResolvedValue(undefined)
  mockFindMany.mockResolvedValue([])
})

// Key-based cacheGet mock. The resolver registry runs sinks CONCURRENTLY, so
// call-order (mockResolvedValueOnce) mocks are non-deterministic; match on the
// cache key instead. `undefined` for a response means "cache miss" (null).
function cacheByKey(opts: { mappings?: unknown }) {
  mockCacheGet.mockImplementation((key: string) =>
    Promise.resolve(key === 'hooks:integration-mappings' ? (opts.mappings ?? null) : null)
  )
}

// Helper: set up the DB chain for integration mappings
function setupIntegrationDbChain(rows: unknown[]) {
  mockDbWhere.mockResolvedValue(rows)
  mockInnerJoin.mockReturnValue({ where: mockDbWhere })
  mockFrom.mockReturnValue({ innerJoin: mockInnerJoin })
  mockSelect.mockReturnValue({ from: mockFrom })
}

function makePostCreatedEvent() {
  return {
    id: 'evt-1',
    type: 'post.created' as const,
    timestamp: '2025-01-01T00:00:00Z',
    actor: { type: 'user' as const, userId: 'user_1', email: 'test@test.com' },
    data: {
      post: {
        id: 'post_1',
        title: 'Test',
        content: 'Content',
        boardId: 'board_1',
        boardSlug: 'bugs',
        voteCount: 0,
      },
    },
  }
}

// ============================================================================
// Integration mapping caching
// ============================================================================

describe('integration mapping caching', () => {
  it('uses cached mappings when available', async () => {
    const cachedMappings = [
      {
        eventType: 'post.created',
        integrationType: 'slack',
        integrationId: 'integration-slack',
        secrets: JSON.stringify({ accessToken: 'xoxb-test' }),
        integrationConfig: { channelId: 'C123' },
        actionConfig: { channelId: 'C123' },
        filters: null,
      },
    ]

    cacheByKey({ mappings: cachedMappings })

    const targets = await getHookTargets(makePostCreatedEvent())

    // Should have called cacheGet for integration mappings
    expect(mockCacheGet).toHaveBeenCalledWith('hooks:integration-mappings')
    // Cache hit → the integration mappings were NOT re-queried + re-cached.
    // (Assert on the mappings cache-refresh rather than the generic db.select,
    // which the app-webhook resolver also uses now.)
    expect(mockCacheSet).not.toHaveBeenCalledWith(
      'hooks:integration-mappings',
      expect.anything(),
      expect.anything()
    )
    // Should have a slack target
    const slackTargets = targets.filter((t) => t.type === 'slack')
    expect(slackTargets).toHaveLength(1)
    expect(slackTargets[0].target).toEqual({ channelId: 'C123' })
  })

  it('filters cached mappings by event type', async () => {
    const cachedMappings = [
      {
        eventType: 'post.created',
        integrationType: 'slack',
        integrationId: 'integration-slack',
        secrets: JSON.stringify({ accessToken: 'xoxb-test' }),
        integrationConfig: {},
        actionConfig: { channelId: 'C123' },
        filters: null,
      },
      {
        eventType: 'post.status_changed',
        integrationType: 'slack',
        integrationId: 'integration-slack',
        secrets: JSON.stringify({ accessToken: 'xoxb-test' }),
        integrationConfig: {},
        actionConfig: { channelId: 'C456' },
        filters: null,
      },
    ]

    cacheByKey({ mappings: cachedMappings })

    const targets = await getHookTargets(makePostCreatedEvent())

    // Only the post.created mapping should produce a target
    const slackTargets = targets.filter((t) => t.type === 'slack')
    expect(slackTargets).toHaveLength(1)
    expect(slackTargets[0].target).toEqual({ channelId: 'C123' })
  })

  it('reloads legacy mappings that do not identify their connection', async () => {
    cacheByKey({
      mappings: [
        { eventType: 'post.created', integrationType: 'slack', actionConfig: { channelId: 'OLD' } },
      ],
    })
    const current = [
      {
        eventType: 'post.created',
        integrationType: 'slack',
        integrationId: 'integration-current',
        integrationConfig: {},
        actionConfig: { channelId: 'CURRENT' },
        filters: null,
      },
    ]
    setupIntegrationDbChain(current)
    const targets = await getHookTargets(makePostCreatedEvent())
    expect(targets.filter((t) => t.type === 'slack')).toEqual([
      {
        type: 'slack',
        target: { channelId: 'CURRENT' },
        config: { integrationId: 'integration-current' },
      },
    ])
    expect(mockCacheSet).toHaveBeenCalledWith('hooks:integration-mappings', current, 300)
  })

  it('queries DB and caches on miss', async () => {
    const dbRows = [
      {
        eventType: 'post.created',
        integrationType: 'slack',
        integrationId: 'integration-slack',
        secrets: JSON.stringify({ accessToken: 'xoxb-test' }),
        integrationConfig: {},
        actionConfig: { channelId: 'C789' },
        filters: null,
      },
    ]

    cacheByKey({})

    setupIntegrationDbChain(dbRows)

    const targets = await getHookTargets(makePostCreatedEvent())

    // DB was queried
    expect(mockSelect).toHaveBeenCalled()
    // Result was cached
    expect(mockCacheSet).toHaveBeenCalledWith('hooks:integration-mappings', dbRows, 300)
    // Target was returned
    const slackTargets = targets.filter((t) => t.type === 'slack')
    expect(slackTargets).toHaveLength(1)
  })
})

describe('integration hook config', () => {
  function mapping(overrides: Record<string, unknown>) {
    return {
      eventType: 'post.created',
      integrationId: 'integration-test',
      secrets: JSON.stringify({ accessToken: 'tok' }),
      actionConfig: { channelId: 'chan' },
      filters: null,
      ...overrides,
    }
  }

  async function targetsFor(row: Record<string, unknown>) {
    // Key-based mock — sinks resolve concurrently, so Once-order is a race.
    cacheByKey({ mappings: [row] })
    return getHookTargets(makePostCreatedEvent())
  }

  it('keeps stale cached credentials and provider configuration out of queued jobs', async () => {
    const [jira] = (
      await targetsFor(
        mapping({
          integrationType: 'jira',
          integrationConfig: {
            cloudId: 'cloud-1',
            siteUrl: 'https://ex.atlassian.net',
            accessToken: 'stale-from-config',
            rootUrl: 'https://should-not-use',
          },
          actionConfig: { channelId: '10000:10001' },
        })
      )
    ).filter((t) => t.type === 'jira')

    expect(jira.config).toEqual({ integrationId: 'integration-test' })
    expect(jira.target).toEqual({ channelId: '10000:10001' })
  })

  it('queues connection references consistently across providers', async () => {
    cacheByKey({
      mappings: [
        mapping({
          integrationType: 'azure_devops',
          integrationConfig: { organizationName: 'acme' },
          actionConfig: { channelId: 'Proj:Task' },
        }),
        mapping({
          integrationType: 'trello',
          integrationConfig: { apiKey: 'key-1' },
          actionConfig: { channelId: 'list-1' },
        }),
        mapping({
          integrationType: 'teams',
          integrationConfig: { teamId: 'team-1' },
          actionConfig: { channelId: 'ch-1' },
        }),
      ],
    })

    const targets = await getHookTargets(makePostCreatedEvent())
    for (const provider of ['azure_devops', 'trello', 'teams']) {
      expect(targets.find((t) => t.type === provider)?.config).toEqual({
        integrationId: 'integration-test',
      })
    }
  })

  it('does not put inbound webhook fields on the hook job', async () => {
    const [jira] = (
      await targetsFor(
        mapping({
          integrationType: 'jira',
          integrationConfig: {
            cloudId: 'cloud-1',
            webhookSecret: 'whsec_should_not_leak',
            statusMappings: { Done: 'status_1' },
            statusSyncEnabled: true,
            externalWebhookId: '99',
          },
          actionConfig: { channelId: '10000:10001' },
        })
      )
    ).filter((t) => t.type === 'jira')

    expect(jira.config).toEqual({ integrationId: 'integration-test' })
    expect(jira.config).not.toHaveProperty('webhookSecret')
    expect(jira.config).not.toHaveProperty('statusMappings')
    expect(jira.config).not.toHaveProperty('statusSyncEnabled')
    expect(jira.config).not.toHaveProperty('externalWebhookId')
  })
})

// ============================================================================
// Webhook routing
// ============================================================================

describe('webhook routing', () => {
  it('includes a new webhook even when an earlier lookup finishes after creation', async () => {
    const hook = {
      id: 'wh_1',
      url: 'https://example.com/hook',
      events: ['post.created'],
      boardIds: null,
    }
    const cache = new Map<string, unknown>([['hooks:integration-mappings', []]])
    mockCacheGet.mockImplementation(async (key: string) => cache.get(key) ?? null)
    mockCacheSet.mockImplementation(async (key: string, value: unknown) => {
      cache.set(key, value)
    })

    let active: (typeof hook)[] = []
    mockFindMany.mockImplementation(async () => {
      const snapshot = active
      if (!active.length) {
        // The create commits and clears the cached list before the old read returns.
        active = [hook]
        cache.delete('hooks:webhooks-active')
      }
      return snapshot
    })

    const first = await getHookTargets(makePostCreatedEvent())
    expect(first.filter((t) => t.type === 'webhook')).toEqual([])
    const next = await getHookTargets({ ...makePostCreatedEvent(), id: 'evt-2' })
    expect(next.filter((t) => t.type === 'webhook')).toMatchObject([
      { target: { url: hook.url }, config: { webhookId: hook.id } },
    ])
  })

  it('reads only routing fields even if the old cache still has an empty list', async () => {
    mockCacheGet.mockResolvedValue([])
    mockFindMany.mockResolvedValue([
      { id: 'wh_2', url: 'https://example.com/hook2', events: ['post.created'], boardIds: null },
    ])

    const targets = await getHookTargets(makePostCreatedEvent())
    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ columns: { id: true, url: true, events: true, boardIds: true } })
    )
    expect(targets.filter((t) => t.type === 'webhook')).toHaveLength(1)
  })

  it('filters active webhooks by event type', async () => {
    const activeWebhooks = [
      {
        id: 'wh_1',
        url: 'https://example.com/hook',
        secret: 'secret1',
        events: ['post.created'],
        boardIds: null,
        status: 'active',
      },
      {
        id: 'wh_2',
        url: 'https://example.com/hook2',
        secret: 'secret2',
        events: ['post.status_changed'], // different event type
        boardIds: null,
        status: 'active',
      },
    ]

    cacheByKey({ mappings: [] })
    mockFindMany.mockResolvedValue(activeWebhooks)

    setupIntegrationDbChain([])

    const targets = await getHookTargets(makePostCreatedEvent())

    const webhookTargets = targets.filter((t) => t.type === 'webhook')
    // Only the post.created webhook should match
    expect(webhookTargets).toHaveLength(1)
    expect(webhookTargets[0].target).toEqual({ url: 'https://example.com/hook' })
  })

  it('filters active webhooks by board', async () => {
    const activeWebhooks = [
      {
        id: 'wh_1',
        url: 'https://example.com/hook',
        secret: 'secret1',
        events: ['post.created'],
        boardIds: ['board_999'], // non-matching board
        status: 'active',
      },
      {
        id: 'wh_2',
        url: 'https://example.com/hook2',
        secret: 'secret2',
        events: ['post.created'],
        boardIds: ['board_1'], // matching board
        status: 'active',
      },
    ]

    cacheByKey({ mappings: [] })
    mockFindMany.mockResolvedValue(activeWebhooks)

    setupIntegrationDbChain([])

    const targets = await getHookTargets(makePostCreatedEvent())

    const webhookTargets = targets.filter((t) => t.type === 'webhook')
    expect(webhookTargets).toHaveLength(1)
    expect(webhookTargets[0].target).toEqual({ url: 'https://example.com/hook2' })
  })
})
