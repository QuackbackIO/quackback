/**
 * Real-DB coverage for the ticket external-link service: manual linking of a
 * ticket to an existing GitHub issue (by URL or owner/repo#number), unlink,
 * and the reverse-lookup list. Linking validates the active GitHub integration
 * and its configured repository, is idempotent, and records a team-only
 * 'external_linked' / 'external_unlinked' note. Runs inside the fixture
 * rollback.
 */
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'
import { createId, type PrincipalId, type TicketId, type UserId } from '@quackback/ids'
vi.mock('@/lib/server/secret-key', () => ({
  activeSecretKey: () => 'integration-sync-test-key-32-characters-only',
}))

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  tickets,
  ticketStatuses,
  ticketExternalLinks,
  settings,
  integrations,
  integrationDestinations,
  user,
  principal,
  eq,
} from '@/lib/server/db'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

// Neutralize the fire-and-forget webhook bridge (createTicket emits ticket.created).
vi.mock('../ticket.webhooks', () => ({
  emitTicketCreated: vi.fn().mockResolvedValue(undefined),
  emitTicketStatusChanged: vi.fn().mockResolvedValue(undefined),
  emitTicketAssigned: vi.fn().mockResolvedValue(undefined),
  emitTicketUpdated: vi.fn().mockResolvedValue(undefined),
  emitTicketPriorityChanged: vi.fn().mockResolvedValue(undefined),
}))

// Neutralize the real Postgres-backed realtime publish; this suite doesn't
// exercise it.
vi.mock('@/lib/server/realtime/conversation-channels', () => ({ publishTicketEvent: vi.fn() }))

// The create path decrypts integration secrets; supply a fixed token so
// seeded rows don't need real AES blobs.
vi.mock('@/lib/server/integrations/encryption', () => ({
  decryptSecrets: vi.fn(() => ({ accessToken: 'test-token' })),
}))

vi.mock(
  '@/lib/server/domains/plan-limits/plan-limits.service',
  async () =>
    (await import('@/lib/server/domains/plan-limits/__tests__/feature-states'))
      .planLimitsServiceDouble
)

import { ticketLinkContext } from '../ticket-links.service'
import { createTicket } from '../ticket.service'
import { setFeatureState } from '@/lib/server/domains/plan-limits/__tests__/feature-states'
import { TierLimitError } from '@/lib/server/errors/tier-limit-error'
import {
  linkTicketToIssue,
  unlinkTicketIssue,
  listTicketExternalLinks,
  createIssueForTicket,
} from '../ticket-external-links.service'
import { unlinkTicketLinksInScope } from '../ticket-external-links.unlink'
import { getIntegration } from '@/lib/server/integrations'
import {
  installationIdentity,
  syncDestination,
  syncHash,
  syncScopeFor,
} from '@/lib/server/integrations/sync/identity'
import { githubIssues } from '@/integrations/github/server/issues'
import { jiraIssues } from '@/integrations/jira/server/issues'
import { azureDevOpsIssues } from '@/integrations/azure-devops/server/issues'
import { listTicketMessages } from '../ticket-message.service'
import { resolveActorPermissions } from '@/lib/server/policy/permissions'
import type { Actor } from '@/lib/server/policy/types'
import { runIntegrationSync } from '@/lib/server/integrations/sync/worker'
import { integrationSyncOperations } from '@/lib/server/db'
import { syncTestJob } from '@/lib/server/integrations/sync/__tests__/job'

async function createAndRun(ticketId: TicketId, actor: Actor) {
  const queued = await createIssueForTicket(ticketId, 'github', actor)
  await runIntegrationSync(syncTestJob(queued.operationId))
  return (await listTicketExternalLinks(ticketId))[0]
}

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: tickets.id }).from(tickets).limit(0)
    await db.select({ id: ticketExternalLinks.id }).from(ticketExternalLinks).limit(0)
  },
})

afterAll(fixture.close)

const suffix = () => `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`

async function seedActor(role: 'admin' | 'user' = 'admin'): Promise<Actor> {
  const userId = createId('user') as UserId
  const principalId = createId('principal') as PrincipalId
  await testDb.insert(user).values({ id: userId, name: `Agent-${suffix()}` })
  await testDb
    .insert(principal)
    .values({ id: principalId, userId, role, type: 'user', createdAt: new Date() })
  return {
    principalId,
    role,
    principalType: 'user',
    segmentIds: new Set(),
    permissions: resolveActorPermissions(role),
  }
}

async function seedSettings(): Promise<void> {
  await testDb
    .insert(settings)
    .values({ name: 'Test WS', slug: `test_${suffix()}`, createdAt: new Date() })
}

async function seedDefaultStatus(): Promise<void> {
  await testDb
    .update(ticketStatuses)
    .set({ isDefault: false })
    .where(eq(ticketStatuses.isDefault, true))
  await testDb.insert(ticketStatuses).values({
    name: 'T-Open',
    slug: `t_open_${suffix()}`,
    category: 'open',
    position: 100,
    isDefault: true,
    publicStage: 'received',
  })
}

async function seedGitHubIntegration(config: Record<string, unknown> = {}) {
  const [row] = await testDb
    .insert(integrations)
    .values({
      integrationType: 'github',
      status: 'active',
      config: { channelId: 'acme/widgets', ...config },
    })
    .returning()
  return row
}

async function makeTicket(actor: Actor): Promise<TicketId> {
  const dto = await createTicket({ type: 'customer', title: `customer ${suffix()}` }, actor)
  return dto.id
}

describe('githubIssues.parseRef', () => {
  const parse = (input: string, config: Record<string, unknown> = {}) =>
    githubIssues.parseRef!(input, config)

  it('parses a full issue URL into the stored link fields', () => {
    expect(parse('https://github.com/acme/widgets/issues/142')).toEqual({
      externalId: '142',
      externalDisplayId: 'acme/widgets#142',
      externalUrl: 'https://github.com/acme/widgets/issues/142',
    })
  })

  it('tolerates www, http, trailing slash, query, and hash', () => {
    for (const input of [
      'http://github.com/acme/widgets/issues/7',
      'https://www.github.com/acme/widgets/issues/7/',
      'https://github.com/acme/widgets/issues/7?foo=bar',
      'https://github.com/acme/widgets/issues/7#issuecomment-1',
    ]) {
      expect(parse(input)?.externalId).toBe('7')
      expect(parse(input)?.externalDisplayId).toBe('acme/widgets#7')
    }
  })

  it('parses the owner/repo#number shorthand (dots/dashes tolerated, trimmed)', () => {
    expect(parse('  acme/widgets#9  ')?.externalUrl).toBe(
      'https://github.com/acme/widgets/issues/9'
    )
    expect(parse('my-org/my.repo-2#3')?.externalDisplayId).toBe('my-org/my.repo-2#3')
  })

  it('rejects everything else', () => {
    for (const input of [
      '',
      'not a ref',
      '#123',
      '123',
      'acme/widgets',
      'acme/widgets#',
      'acme/widgets#abc',
      'https://github.com/acme/widgets/pull/142',
      'https://gitlab.com/acme/widgets/issues/142',
      'https://github.com/acme/issues/142',
    ]) {
      expect(parse(input)).toBeNull()
    }
  })

  it('accepts any configured repository and names it, refusing the rest', () => {
    const repos = [
      { id: 'dest_widgets', externalId: 'acme/widgets' },
      { id: 'dest_gadgets', externalId: 'acme/gadgets' },
    ]
    expect(githubIssues.parseRef!('ACME/Gadgets#4', { channelId: 'acme/widgets' }, repos)).toEqual({
      externalId: '4',
      externalDisplayId: 'ACME/Gadgets#4',
      externalUrl: 'https://github.com/ACME/Gadgets/issues/4',
      destinationId: 'dest_gadgets',
    })
    expect(() => githubIssues.parseRef!('other/repo#1', {}, repos)).toThrowError(
      /connected repository \(acme\/widgets, acme\/gadgets\)/
    )
  })

  it('throws REPO_MISMATCH when the integration pins a different repository', () => {
    expect(() =>
      parse('https://github.com/other/repo/issues/1', { channelId: 'acme/widgets' })
    ).toThrowError(/connected repository/)
    // Same repo (case-insensitive) passes.
    expect(parse('ACME/Widgets#1', { channelId: 'acme/widgets' })?.externalId).toBe('1')
  })
})

describe('jiraIssues.parseRef', () => {
  const parse = (input: string, config: Record<string, unknown> = {}) =>
    jiraIssues.parseRef!(input, config)

  it('parses a browse URL, keeping the pasted URL and uppercasing the key', () => {
    expect(parse('https://acme.atlassian.net/browse/proj-42')).toEqual({
      externalId: 'PROJ-42',
      externalDisplayId: 'PROJ-42',
      externalUrl: 'https://acme.atlassian.net/browse/proj-42',
    })
  })

  it('parses the bare KEY-123 shorthand, deriving a URL from config.siteUrl when present', () => {
    expect(parse('PROJ-42')).toEqual({
      externalId: 'PROJ-42',
      externalDisplayId: 'PROJ-42',
      externalUrl: null,
    })
    expect(parse('proj-42', { siteUrl: 'https://acme.atlassian.net/' })?.externalUrl).toBe(
      'https://acme.atlassian.net/browse/PROJ-42'
    )
  })

  it('rejects non-refs', () => {
    for (const input of ['', 'PROJ', 'PROJ-', '42', 'https://acme.atlassian.net/browse/']) {
      expect(parse(input)).toBeNull()
    }
  })

  it('pins the connected site when configured (bare-key collision guard)', () => {
    expect(() =>
      parse('https://evil.atlassian.net/browse/PROJ-1', { siteUrl: 'https://acme.atlassian.net' })
    ).toThrowError(/connected jira site/i)
    expect(
      parse('https://acme.atlassian.net/browse/PROJ-1', {
        siteUrl: 'https://acme.atlassian.net',
      })?.externalId
    ).toBe('PROJ-1')
  })
})

describe('azureDevOpsIssues.parseRef', () => {
  const parse = (input: string, config: Record<string, unknown> = {}) =>
    azureDevOpsIssues.parseRef!(input, config)

  it('parses a work item URL (URL-only by design), dev.azure.com and legacy hosts', () => {
    expect(parse('https://dev.azure.com/acme/widgets/_workitems/edit/123')).toEqual({
      externalId: '123',
      externalDisplayId: '#123',
      externalUrl: 'https://dev.azure.com/acme/widgets/_workitems/edit/123',
    })
    expect(parse('https://acme.visualstudio.com/widgets/_workitems/edit/9')?.externalId).toBe('9')
  })

  it('rejects bare numbers, foreign hosts, and non-workitem URLs', () => {
    for (const input of [
      '123',
      '#123',
      'https://dev.azure.com/acme/widgets/_boards/board/1',
      'https://example.com/acme/widgets/_workitems/edit/123',
    ]) {
      expect(parse(input)).toBeNull()
    }
  })

  it('pins the connected organization when configured', () => {
    expect(() =>
      parse('https://dev.azure.com/evil/widgets/_workitems/edit/1', { organizationName: 'acme' })
    ).toThrowError(/connected organization/i)
    expect(
      parse('https://dev.azure.com/ACME/widgets/_workitems/edit/1', { organizationName: 'acme' })
        ?.externalId
    ).toBe('1')
  })
})

describe.skipIf(!fixture.available)('ticket-external-links.service (real DB, rolled back)', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)

  it('loads external rows only for visible tickets with trackers or outstanding links', async () => {
    await seedSettings()
    await seedDefaultStatus()
    const actor = await seedActor()
    const ticketId = await makeTicket(actor)
    await expect(ticketLinkContext(ticketId, await seedActor('user'))).rejects.toThrow(
      'Ticket not found'
    )
    expect(await ticketLinkContext(ticketId, actor)).toEqual({
      type: 'customer',
      hasExternalTrackers: false,
    })
    const integration = await seedGitHubIntegration()
    expect((await ticketLinkContext(ticketId, actor)).hasExternalTrackers).toBe(true)
    await linkTicketToIssue(ticketId, 'acme/widgets#5', actor)
    await testDb
      .update(integrations)
      .set({ status: 'disconnected' })
      .where(eq(integrations.id, integration.id))
    expect((await ticketLinkContext(ticketId, actor)).hasExternalTrackers).toBe(true)
  })
  it('links a ticket to an existing issue and records a team-only note', async () => {
    await seedSettings()
    await seedDefaultStatus()
    const integration = await seedGitHubIntegration()
    const actor = await seedActor()
    const ticketId = await makeTicket(actor)

    const link = await linkTicketToIssue(
      ticketId,
      'https://github.com/acme/widgets/issues/142',
      actor
    )

    expect(link.integrationType).toBe('github')
    expect(link.externalId).toBe('142')
    expect(link.externalDisplayId).toBe('acme/widgets#142')
    expect(link.externalUrl).toBe('https://github.com/acme/widgets/issues/142')

    const rows = await testDb
      .select()
      .from(ticketExternalLinks)
      .where(eq(ticketExternalLinks.ticketId, ticketId))
    expect(rows).toHaveLength(1)
    expect(rows[0].integrationId).toBe(integration.id)
    expect(rows[0].externalId).toBe('142')
    expect(rows[0].status).toBe('active')

    // The audit note is internal (team-only) and carries the structured event.
    const page = await listTicketMessages(ticketId, { includeInternal: true })
    const event = page.messages.find((m) => m.systemEvent?.kind === 'external_linked')
    expect(event).toBeDefined()
    expect(event?.isInternal).toBe(true)
    expect(event?.systemEvent?.externalReference).toBe('acme/widgets#142')

    // ...and never leaks to the requester view.
    const requesterView = await listTicketMessages(ticketId, { includeInternal: false })
    expect(
      requesterView.messages.find((m) => m.systemEvent?.kind === 'external_linked')
    ).toBeUndefined()
  })

  it('accepts the owner/repo#number shorthand and derives the issue URL', async () => {
    await seedSettings()
    await seedDefaultStatus()
    await seedGitHubIntegration()
    const actor = await seedActor()
    const ticketId = await makeTicket(actor)

    const link = await linkTicketToIssue(ticketId, 'acme/widgets#9', actor)
    expect(link.externalId).toBe('9')
    expect(link.externalUrl).toBe('https://github.com/acme/widgets/issues/9')
  })

  it('is idempotent on a re-link of the same issue', async () => {
    await seedSettings()
    await seedDefaultStatus()
    await seedGitHubIntegration()
    const actor = await seedActor()
    const ticketId = await makeTicket(actor)

    const first = await linkTicketToIssue(ticketId, 'acme/widgets#5', actor)
    const second = await linkTicketToIssue(
      ticketId,
      'https://github.com/acme/widgets/issues/5',
      actor
    )
    expect(second.id).toBe(first.id)

    const rows = await testDb
      .select()
      .from(ticketExternalLinks)
      .where(eq(ticketExternalLinks.ticketId, ticketId))
    expect(rows).toHaveLength(1)

    // No duplicate audit note either.
    const page = await listTicketMessages(ticketId, { includeInternal: true })
    expect(page.messages.filter((m) => m.systemEvent?.kind === 'external_linked')).toHaveLength(1)
  })

  it('rejects an invalid reference', async () => {
    await seedSettings()
    await seedDefaultStatus()
    await seedGitHubIntegration()
    const actor = await seedActor()
    const ticketId = await makeTicket(actor)

    await expect(linkTicketToIssue(ticketId, 'not an issue', actor)).rejects.toThrow(
      /issue url|owner\/repo/i
    )
  })

  it('rejects an issue from a repository other than the configured one', async () => {
    await seedSettings()
    await seedDefaultStatus()
    await seedGitHubIntegration({ channelId: 'acme/widgets' })
    const actor = await seedActor()
    const ticketId = await makeTicket(actor)

    await expect(linkTicketToIssue(ticketId, 'other/repo#3', actor)).rejects.toThrow(
      /connected repository/i
    )
  })

  it('rejects when no active GitHub integration exists', async () => {
    await seedSettings()
    await seedDefaultStatus()
    const actor = await seedActor()
    const ticketId = await makeTicket(actor)

    await expect(linkTicketToIssue(ticketId, 'acme/widgets#3', actor)).rejects.toThrow(/github/i)
  })

  it('requires the ticket.assign permission', async () => {
    await seedSettings()
    await seedDefaultStatus()
    await seedGitHubIntegration()
    const admin = await seedActor('admin')
    const ticketId = await makeTicket(admin)
    const outsider = await seedActor('user')

    await expect(linkTicketToIssue(ticketId, 'acme/widgets#3', outsider)).rejects.toThrow(/cannot/i)
    await expect(
      unlinkTicketIssue(ticketId, createId('ticket_external_link'), outsider)
    ).rejects.toThrow(/cannot/i)
  })

  it('unlinks and records a team-only note', async () => {
    await seedSettings()
    await seedDefaultStatus()
    await seedGitHubIntegration()
    const actor = await seedActor()
    const ticketId = await makeTicket(actor)

    const link = await linkTicketToIssue(ticketId, 'acme/widgets#11', actor)
    await unlinkTicketIssue(ticketId, link.id, actor)

    expect(await listTicketExternalLinks(ticketId)).toEqual([])
    const page = await listTicketMessages(ticketId, { includeInternal: true })
    const event = page.messages.find((m) => m.systemEvent?.kind === 'external_unlinked')
    expect(event).toBeDefined()
    expect(event?.systemEvent?.externalReference).toBe('acme/widgets#11')
  })

  it('unlink of an unknown link id is a no-op', async () => {
    await seedSettings()
    await seedDefaultStatus()
    await seedGitHubIntegration()
    const actor = await seedActor()
    const ticketId = await makeTicket(actor)

    await expect(
      unlinkTicketIssue(ticketId, createId('ticket_external_link'), actor)
    ).resolves.toBeUndefined()
  })

  it('does not adopt a ticket created before forward sync started', async () => {
    await seedSettings()
    await seedDefaultStatus()
    await seedGitHubIntegration()
    const actor = await seedActor()
    const ticketId = await makeTicket(actor)
    await testDb
      .update(tickets)
      .set({ createdAt: new Date('2020-01-01T00:00:00Z') })
      .where(eq(tickets.id, ticketId))
    await expect(createIssueForTicket(ticketId, 'github', actor)).rejects.toThrow(
      'This ticket predates integration sync'
    )
    expect(
      await testDb.query.integrationSyncOperations.findMany({
        where: eq(integrationSyncOperations.sourceId, ticketId),
      })
    ).toHaveLength(0)
  })

  it('creates a GitHub issue from the ticket, links it, and notes "Created"', async () => {
    await seedSettings()
    await seedDefaultStatus()
    await seedGitHubIntegration({}) // channelId acme/widgets; secrets mocked
    await testDb
      .update(integrations)
      .set({ secrets: 'encrypted-blob' })
      .where(eq(integrations.integrationType, 'github'))
    const actor = await seedActor()
    const ticketId = await makeTicket(actor)
    // The requester's first message becomes the issue body narrative.
    const { conversationMessages } = await import('@/lib/server/db')
    await testDb.insert(conversationMessages).values({
      ticketId,
      principalId: actor.principalId,
      senderType: 'visitor',
      isInternal: false,
      content: 'It breaks when exporting large CSVs.',
    })

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ number: 77, html_url: 'https://github.com/acme/widgets/issues/77' }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        )
      )
    try {
      const link = await createAndRun(ticketId, actor)

      expect(link.externalId).toBe('77')
      expect(link.externalDisplayId).toBe('acme/widgets#77')
      expect(link.externalUrl).toBe('https://github.com/acme/widgets/issues/77')

      // The API received the ticket title + first-message narrative + GitHub's footer and marker.
      const [url, init] = fetchSpy.mock.calls[0]
      expect(String(url)).toBe('https://api.github.com/repos/acme/widgets/issues')
      const sent = JSON.parse((init as RequestInit).body as string)
      expect(sent.body).toContain('It breaks when exporting large CSVs.')
      expect(sent.body).toContain('[View in Quackback](')
      expect(sent.body).toContain(`<!-- quackback:ticket-issue ticketId=${ticketId} integrationId=`)

      const page = await listTicketMessages(ticketId, { includeInternal: true })
      const note = page.messages.find((m) => m.systemEvent?.kind === 'external_linked')
      expect(note?.content).toBe('Linked GitHub issue acme/widgets#77')
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it('reads the opening message from the linked conversation on a pair (convergence Phase 3 union)', async () => {
    await seedSettings()
    await seedDefaultStatus()
    await seedGitHubIntegration({})
    await testDb
      .update(integrations)
      .set({ secrets: 'encrypted-blob' })
      .where(eq(integrations.integrationType, 'github'))
    const actor = await seedActor()
    const ticketId = await makeTicket(actor)
    // CONVERGENCE: on a linked pair the opening message lands on the
    // CONVERSATION (the 1a/1b redirect) — a ticket-parent-only read would file
    // an empty narrative. Seed the pair + a conversation-parented report.
    const { conversations, ticketConversations, conversationMessages } =
      await import('@/lib/server/db')
    const conversationId = createId('conversation')
    await testDb.insert(conversations).values({
      id: conversationId,
      // Seeded actors always resolve a principal (seedActor inserts one).
      visitorPrincipalId: actor.principalId!,
      channel: 'messenger',
    })
    await testDb
      .insert(ticketConversations)
      .values({ ticketId, conversationId, ticketType: 'customer' })
    await testDb.insert(conversationMessages).values({
      conversationId,
      principalId: actor.principalId,
      senderType: 'visitor',
      isInternal: false,
      content: 'The opening report, filed on the shared thread.',
    })

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ number: 78, html_url: 'https://github.com/acme/widgets/issues/78' }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        )
      )
    try {
      const link = await createAndRun(ticketId, actor)
      expect(link.externalId).toBe('78')
      const [, init] = fetchSpy.mock.calls[0]
      const sent = JSON.parse((init as RequestInit).body as string)
      expect(sent.body).toContain('The opening report, filed on the shared thread.')
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it('never puts an internal note into the external issue body', async () => {
    await seedSettings()
    await seedDefaultStatus()
    await seedGitHubIntegration({})
    await testDb
      .update(integrations)
      .set({ secrets: 'encrypted-blob' })
      .where(eq(integrations.integrationType, 'github'))
    const actor = await seedActor()
    const ticketId = await makeTicket(actor)
    // Only an INTERNAL agent note exists — it must not leak to the tracker.
    const { conversationMessages } = await import('@/lib/server/db')
    await testDb.insert(conversationMessages).values({
      ticketId,
      principalId: actor.principalId,
      senderType: 'agent',
      isInternal: true,
      content: 'PRIVATE: customer is on the churn list, comp them a month.',
    })

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ number: 78, html_url: 'https://github.com/acme/widgets/issues/78' }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        )
      )
    try {
      await createAndRun(ticketId, actor)
      const sent = JSON.parse((fetchSpy.mock.calls[0][1] as RequestInit).body as string) as {
        body: string
      }
      expect(sent.body).not.toContain('PRIVATE')
      expect(sent.body).toContain('[View in Quackback](')
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it('writes a teammate mention in the issue body as @Label, never its principal id', async () => {
    await seedSettings()
    await seedDefaultStatus()
    await seedGitHubIntegration({})
    await testDb
      .update(integrations)
      .set({ secrets: 'encrypted-blob' })
      .where(eq(integrations.integrationType, 'github'))
    const actor = await seedActor()
    const ticketId = await makeTicket(actor)
    const { conversationMessages } = await import('@/lib/server/db')
    await testDb.insert(conversationMessages).values({
      ticketId,
      principalId: actor.principalId,
      senderType: 'agent',
      content: 'Asking [@ id="principal_01m98exjfee01v75hhe8j245hj" label="Ben Agent"] now',
    })

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ number: 79, html_url: 'https://github.com/acme/widgets/issues/79' }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        )
      )
    try {
      await createAndRun(ticketId, actor)
      const sent = JSON.parse((fetchSpy.mock.calls[0][1] as RequestInit).body as string) as {
        body: string
      }
      expect(sent.body).toContain('Asking @Ben Agent now')
      expect(sent.body).not.toContain('principal_01m98')
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it('jira create splits the composite channelId into project and issue type', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ key: 'PROJ-9' }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      })
    )
    try {
      const ref = await jiraIssues.create!({
        auth: { channelId: '10000:10001', cloudId: 'cloud-1', accessToken: 'tok' },
        title: 'T',
        bodyMarkdown: 'B',
      })
      expect(ref.externalId).toBe('PROJ-9')
      const sent = JSON.parse((fetchSpy.mock.calls[0][1] as RequestInit).body as string) as {
        fields: { project: { id: string }; issuetype?: { id: string } }
      }
      expect(sent.fields.project.id).toBe('10000')
      expect(sent.fields.issuetype?.id).toBe('10001')
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it('surfaces a create failure as a validation error and writes no link', async () => {
    await seedSettings()
    await seedDefaultStatus()
    await seedGitHubIntegration({})
    await testDb
      .update(integrations)
      .set({ secrets: 'encrypted-blob' })
      .where(eq(integrations.integrationType, 'github'))
    const actor = await seedActor()
    const ticketId = await makeTicket(actor)

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('nope', { status: 401 }))
    try {
      const queued = await createIssueForTicket(ticketId, 'github', actor)
      await runIntegrationSync(syncTestJob(queued.operationId))
      const operation = await testDb.query.integrationSyncOperations.findFirst({
        where: eq(integrationSyncOperations.id, queued.operationId),
      })
      expect(operation?.state).toBe('auth_required')
      expect(await listTicketExternalLinks(ticketId)).toEqual([])
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it('rejects creation for a provider without the create capability', async () => {
    await seedSettings()
    await seedDefaultStatus()
    const actor = await seedActor()
    const ticketId = await makeTicket(actor)

    // Shortcut has parseRef-less issues? No — it has neither capability today.
    await expect(createIssueForTicket(ticketId, 'shortcut', actor)).rejects.toThrow(
      /does not support/i
    )
  })

  it('links a Jira issue by key through the same generic path', async () => {
    await seedSettings()
    await seedDefaultStatus()
    await testDb.insert(integrations).values({
      integrationType: 'jira',
      status: 'active',
      config: { siteUrl: 'https://acme.atlassian.net' },
    })
    const actor = await seedActor()
    const ticketId = await makeTicket(actor)

    const link = await linkTicketToIssue(ticketId, 'proj-42', actor, 'jira')
    expect(link.integrationType).toBe('jira')
    expect(link.externalId).toBe('PROJ-42')
    expect(link.externalUrl).toBe('https://acme.atlassian.net/browse/PROJ-42')

    // The audit note names the provider, not GitHub.
    const page = await listTicketMessages(ticketId, { includeInternal: true })
    const event = page.messages.find((m) => m.systemEvent?.kind === 'external_linked')
    expect(event?.content).toContain('Jira issue PROJ-42')
  })

  it('rejects linking for a provider without the parseRef capability', async () => {
    await seedSettings()
    await seedDefaultStatus()
    await testDb
      .insert(integrations)
      .values({ integrationType: 'linear', status: 'active', config: {} })
    const actor = await seedActor()
    const ticketId = await makeTicket(actor)

    await expect(linkTicketToIssue(ticketId, 'ABC-123', actor, 'linear')).rejects.toThrow(
      /does not support/i
    )
  })

  it("lists a ticket's active links only", async () => {
    await seedSettings()
    await seedDefaultStatus()
    await seedGitHubIntegration()
    const actor = await seedActor()
    const ticketId = await makeTicket(actor)
    const other = await makeTicket(actor)

    await linkTicketToIssue(ticketId, 'acme/widgets#1', actor)
    await linkTicketToIssue(ticketId, 'acme/widgets#2', actor)
    await linkTicketToIssue(other, 'acme/widgets#3', actor)

    const links = await listTicketExternalLinks(ticketId)
    expect(links.map((l) => l.externalId).sort()).toEqual(['1', '2'])
  })

  describe('with several repositories', () => {
    async function seedRepositories() {
      const integration = await seedGitHubIntegration()
      const rows = await testDb
        .insert(integrationDestinations)
        .values([
          { integrationId: integration.id, kind: 'repo', externalId: 'acme/widgets' },
          { integrationId: integration.id, kind: 'repo', externalId: 'acme/gadgets' },
          {
            integrationId: integration.id,
            kind: 'repo',
            externalId: 'acme/archive',
            enabled: false,
          },
          {
            integrationId: integration.id,
            kind: 'repo',
            externalId: 'acme/reports',
            config: { direction: 'inbound' },
          },
        ])
        .returning()
      const byName = Object.fromEntries(rows.map((row) => [row.externalId, row]))
      return { integration, byName }
    }
    const scopeOf = (integration: typeof integrations.$inferSelect, repository: string) =>
      syncScopeFor(integration, { channelId: repository }, getIntegration('github'))

    it('links in the repository the reference names, keeping the default scope unchanged', async () => {
      await seedSettings()
      await seedDefaultStatus()
      const { integration, byName } = await seedRepositories()
      const actor = await seedActor()
      const ticketId = await makeTicket(actor)

      await linkTicketToIssue(ticketId, 'acme/gadgets#5', actor)
      await linkTicketToIssue(
        ticketId,
        'acme/widgets#5',
        actor,
        'github',
        undefined,
        byName['acme/widgets'].id
      )

      const rows = await testDb
        .select()
        .from(ticketExternalLinks)
        .where(eq(ticketExternalLinks.ticketId, ticketId))
      const scopes = Object.fromEntries(rows.map((r) => [r.externalDisplayId, r.syncScope]))
      expect(scopes['acme/gadgets#5']).toBe(scopeOf(integration, 'acme/gadgets'))
      // The default repository's links keep the scope every link made before
      // repositories had rows carries.
      expect(scopes['acme/widgets#5']).toBe(
        `${installationIdentity(integration)}:${syncHash(syncDestination({ channelId: 'acme/widgets' }, integration.config as Record<string, unknown>, getIntegration('github')))}`
      )
    })

    it('refuses a repository it does not sync, a switched-off one, or a mismatch', async () => {
      await seedSettings()
      await seedDefaultStatus()
      const { byName } = await seedRepositories()
      const actor = await seedActor()
      const ticketId = await makeTicket(actor)

      await expect(linkTicketToIssue(ticketId, 'evil/repo#1', actor)).rejects.toThrow(
        /connected repository/
      )
      await expect(linkTicketToIssue(ticketId, 'acme/archive#1', actor)).rejects.toThrow(
        /connected repository/
      )
      await expect(
        linkTicketToIssue(
          ticketId,
          'acme/gadgets#1',
          actor,
          'github',
          undefined,
          byName['acme/widgets'].id
        )
      ).rejects.toThrow(/different repository/)
    })

    it('creates the issue in the chosen repository, or the default one', async () => {
      await seedSettings()
      await seedDefaultStatus()
      const { integration, byName } = await seedRepositories()
      await testDb
        .update(integrations)
        .set({ secrets: 'encrypted-blob' })
        .where(eq(integrations.id, integration.id))
      const actor = await seedActor()
      const chosen = await makeTicket(actor)
      const fallback = await makeTicket(actor)
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) =>
        Response.json(
          {
            number: 9,
            html_url: `${String(input).replace('api.github.com/repos', 'github.com')}/9`,
          },
          { status: 201 }
        )
      )
      try {
        const queued = await createIssueForTicket(chosen, 'github', actor, {
          destinationId: byName['acme/gadgets'].id,
        })
        await runIntegrationSync(syncTestJob(queued.operationId))
        const created = await createAndRun(fallback, actor)

        expect(fetchSpy.mock.calls.map(([url]) => String(url))).toEqual([
          'https://api.github.com/repos/acme/gadgets/issues',
          'https://api.github.com/repos/acme/widgets/issues',
        ])
        const [link] = await testDb
          .select()
          .from(ticketExternalLinks)
          .where(eq(ticketExternalLinks.ticketId, chosen))
        expect(link).toMatchObject({
          externalDisplayId: 'acme/gadgets#9',
          syncScope: scopeOf(integration, 'acme/gadgets'),
        })
        expect(created.externalDisplayId).toBe('acme/widgets#9')
      } finally {
        fetchSpy.mockRestore()
      }
    })

    it('refuses to create in a repository that only receives or is switched off', async () => {
      await seedSettings()
      await seedDefaultStatus()
      const { byName } = await seedRepositories()
      const actor = await seedActor()
      const ticketId = await makeTicket(actor)

      for (const name of ['acme/reports', 'acme/archive'])
        await expect(
          createIssueForTicket(ticketId, 'github', actor, { destinationId: byName[name].id })
        ).rejects.toThrow(/does not take new issues/)
    })

    it('unlinks every ticket link made on one repository, each with a note', async () => {
      await seedSettings()
      await seedDefaultStatus()
      const { integration } = await seedRepositories()
      const actor = await seedActor()
      const ticketId = await makeTicket(actor)
      await linkTicketToIssue(ticketId, 'acme/gadgets#1', actor)
      await linkTicketToIssue(ticketId, 'acme/widgets#1', actor)

      expect(
        await unlinkTicketLinksInScope(integration.id, scopeOf(integration, 'acme/gadgets'))
      ).toBe(1)
      expect((await listTicketExternalLinks(ticketId)).map((l) => l.externalDisplayId)).toEqual([
        'acme/widgets#1',
      ])
      const page = await listTicketMessages(ticketId, { includeInternal: true })
      expect(
        page.messages
          .filter((m) => m.systemEvent?.kind === 'external_unlinked')
          .map((m) => m.content)
      ).toEqual(['Unlinked GitHub issue acme/gadgets#1'])
    })
  })
})

// Integrations paused after the plan limits grace: Create issue is refused up
// front, so no create identity is spent, and one cancelled by the pause can be
// asked for again after an upgrade.
describe.skipIf(!fixture.available)('Create issue and the plan limits pause (real DB)', () => {
  beforeEach(fixture.begin)
  afterEach(async () => {
    setFeatureState('tierOff')
    await fixture.rollback()
  })

  async function ready() {
    await seedSettings()
    await seedDefaultStatus()
    await seedGitHubIntegration({})
    await testDb
      .update(integrations)
      .set({ secrets: 'encrypted-blob' })
      .where(eq(integrations.integrationType, 'github'))
    const actor = await seedActor()
    return { actor, ticketId: await makeTicket(actor) }
  }

  it('refuses while integrations are paused, with a plain message and no operation', async () => {
    const { actor, ticketId } = await ready()
    setFeatureState('enforced', 'integrations')
    const { planLimitsServiceDouble } =
      await import('@/lib/server/domains/plan-limits/__tests__/feature-states')
    const view = await planLimitsServiceDouble.getPlanLimits()
    planLimitsServiceDouble.getPlanLimits.mockResolvedValueOnce({ ...view, plan: 'free' })
    const refusal = await createIssueForTicket(ticketId, 'github', actor).catch((e: unknown) => e)
    expect(refusal).toBeInstanceOf(TierLimitError)
    expect(refusal).toMatchObject({
      code: 'INTEGRATIONS_PAUSED',
      message: "Integrations are paused on the Free plan, so you can't create issues right now.",
    })
    expect(
      await testDb.query.integrationSyncOperations.findMany({
        where: eq(integrationSyncOperations.sourceId, ticketId),
      })
    ).toHaveLength(0)
  })

  it('queues again after an upgrade when the pause cancelled the earlier attempt', async () => {
    const { actor, ticketId } = await ready()
    const first = await createIssueForTicket(ticketId, 'github', actor)
    setFeatureState('enforced', 'integrations')
    await runIntegrationSync(syncTestJob(first.operationId))
    expect(
      await testDb.query.integrationSyncOperations.findFirst({
        where: eq(integrationSyncOperations.id, first.operationId),
      })
    ).toMatchObject({ state: 'cancelled', errorCode: 'plan_paused' })

    setFeatureState('included', 'integrations')
    const again = await createIssueForTicket(ticketId, 'github', actor)
    expect(again).toMatchObject({ operationId: first.operationId, state: 'queued' })
  })
})
