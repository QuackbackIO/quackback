/**
 * Target resolution for the ticket + SLA lifecycle EMAIL builders
 * (getTicketCreatedEmailTargets, getTicketRepliedEmailTargets,
 * getTicketResolvedEmailTargets, getTicketAssignedEmailTargets,
 * getSlaEmailTargets, getTicketDueEmailTargets) plus the due-date bell
 * (getTicketDueTargets), which shares its recipient rule. Mocks the pure seams — support flag, watcher service,
 * team roster, channel-account From resolution, reply-to minting, stage labels,
 * preference matrix — and drives a flexible db.select() chain that yields one
 * queued result per select() call (FIFO), so email/ticket-fact/conversation
 * lookups return exactly what each case wants.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mailSlugFor, withWorkspace } from '@/lib/server/__tests__/workspace-scope'
import { SELF_HOSTED_MAIL_SLUG } from '@/lib/server/domains/conversation/conversation.mail-slug'
import type { EventData } from '../types'
import type { HookContext } from '../hook-context'
import { allOnPrimary } from '@/lib/shared/section-links'

// --- db: flexible chainable select() consuming a FIFO of result rows ---
const selectQueue: unknown[][] = []
function queueSelect(rows: unknown[]): void {
  selectQueue.push(rows)
}
const mockSelect = vi.fn((..._args: unknown[]) => {
  const rows = selectQueue.shift() ?? []
  const chain: Record<string, unknown> = {}
  for (const m of ['from', 'leftJoin', 'innerJoin', 'where', 'limit', 'orderBy']) {
    chain[m] = () => chain
  }
  chain.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
    Promise.resolve(rows).then(res, rej)
  return chain
})

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: { select: (...args: unknown[]) => mockSelect(...args) },
}))
// The scope rule itself runs over real rows in notification-scope.db.test.ts;
// here every recipient is in scope, so these cases test only the role and
// actor rules each builder adds.
vi.mock('@/lib/server/domains/notifications/recipient-scope', async () =>
  (await import('@/lib/server/__tests__/conversation-visibility-mocks')).recipientScopePassThrough()
)

// --- support flag ---
const isSupportTicketsEnabled = vi.fn<() => Promise<boolean>>()
vi.mock('@/lib/server/domains/settings/settings.support', () => ({
  isSupportTicketsEnabled: () => isSupportTicketsEnabled(),
}))

// --- product flags: Support is on unless a case switches it off ---
const featureFlags = vi.hoisted(() => ({ supportInbox: true, supportTickets: true }))
vi.mock('@/lib/server/domains/settings/settings.service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/settings/settings.service')>()),
  getFeatureFlags: async () => ({ ...featureFlags }),
}))

// --- watcher service ---
const getTicketNotifiableWatchers = vi.fn<(...args: unknown[]) => Promise<string[]>>()
vi.mock('@/lib/server/domains/tickets/ticket-subscription.service', () => ({
  getTicketNotifiableWatchers: (...args: unknown[]) => getTicketNotifiableWatchers(...args),
  getTicketAgentWatchersForEvent: vi.fn().mockResolvedValue([]),
}))

// --- the requester's reply email: whether a conversation of theirs carries it,
// and their ticket settings. Both run over real rows in
// domains/tickets/__tests__/ticket-reply-one-email.db.test.ts; here each case
// picks the answer. Default: a ticket with no conversation of the requester's,
// and a requester who wants the email.
const conversationEmailCarriesReplies = vi.fn<(...args: unknown[]) => Promise<boolean>>()
const requesterWantsReplyEmail = vi.fn<(...args: unknown[]) => Promise<boolean>>()
// The author as the requester's thread names it, which runs over real rows in
// domains/tickets/__tests__/personal-key-author.db.test.ts. Default: the
// event's name.
const replyAuthorNameForRequester =
  vi.fn<(messageId: unknown, fallback: string | null) => Promise<string | undefined>>()
// The reply as it is stored, which runs over real rows in
// domains/tickets/__tests__/ticket-reply-stored-content.db.test.ts. Default:
// no stored row, so the body is read from the event's markdown.
const storedReplyContent =
  vi.fn<(messageId: unknown) => Promise<{ content: string; contentJson: unknown } | null>>()
vi.mock('@/lib/server/domains/tickets/ticket-reply-email', () => ({
  storedReplyContent: (messageId: unknown) => storedReplyContent(messageId),
  conversationEmailCarriesReplies: (...args: unknown[]) => conversationEmailCarriesReplies(...args),
  requesterWantsReplyEmail: (...args: unknown[]) => requesterWantsReplyEmail(...args),
  replyAuthorNameForRequester: (messageId: unknown, fallback: string | null) =>
    replyAuthorNameForRequester(messageId, fallback),
}))

// --- team roster ---
const listTeamMemberPrincipalIds = vi.fn<() => Promise<string[]>>()
vi.mock('@/lib/server/domains/teams', () => ({
  listTeamMemberPrincipalIds: () => listTeamMemberPrincipalIds(),
}))

// --- current owner: a removed teammate reads as no owner (current-owner.ts) ---
// The rule itself runs over real rows in removed-teammate-ownership.db.test.ts;
// here the stored owner is current unless a case says otherwise.
const currentOwnerOf = vi.fn((owner: string | null | undefined) => Promise.resolve(owner ?? null))
vi.mock('@/lib/server/policy/current-owner', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/policy/current-owner')>()),
  currentOwnerOf: (owner: string | null | undefined) => currentOwnerOf(owner),
}))

// --- channel-account From resolution ---
// A ticket's From: its linked conversation's thread sender, else support's
// address. Which of the two it is is pinned in sender-resolver.db.test.ts; this
// suite pins what the requester's config does with the answer.
type Sender = { from: string; source: string; senderName: string | null }
const resolveTicketSender = vi.fn<(...args: unknown[]) => Promise<Sender | null>>()
vi.mock('@/lib/server/domains/channel-accounts/sender-resolver', () => ({
  resolveTicketSender: (...args: unknown[]) => resolveTicketSender(...args),
}))
const sender = (from: string, senderName: string | null = null): Sender => ({
  from,
  source: 'surface',
  senderName,
})

// --- reply-to minting ---
// Arguments are forwarded, not swallowed: the second one is the workspace's mail
// slug, and an address minted without it names no workspace on a shared inbound
// domain. A mock that dropped it would let that regression through silently.
const inboundTicketReplyToAddress = vi.fn<(...args: unknown[]) => string | null>()
vi.mock('@/lib/server/domains/conversation/conversation.email-channel', () => ({
  inboundTicketReplyToAddress: (...args: unknown[]) => inboundTicketReplyToAddress(...args),
}))

// --- stage labels ---
const getStageLabels = vi.fn<() => Promise<Record<string, string>>>()
vi.mock('@/lib/server/domains/settings/settings.tickets', () => ({
  getStageLabels: () => getStageLabels(),
}))

// --- preference matrix ---
const batchGetNotificationPreferences = vi.fn<(ids: string[]) => Promise<Map<string, unknown>>>()
vi.mock('@/lib/server/domains/subscriptions/subscription.service', () => ({
  batchGetNotificationPreferences: (ids: string[]) => batchGetNotificationPreferences(ids),
}))

// --- the once-a-day guard on the shared-ticket email ---
const incrementBucket = vi.fn<() => Promise<{ count: number | null }>>()
vi.mock('@/lib/server/utils/rate-bucket', () => ({
  incrementBucket: () => incrementBucket(),
}))

const {
  getTicketCreatedEmailTargets,
  getTicketRepliedEmailTargets,
  getTicketSharedEmailTargets,
  getTicketResolvedEmailTargets,
  getTicketAssignedEmailTargets,
  getSlaEmailTargets,
  getTicketDueEmailTargets,
  getTicketDueTargets,
} = await import('../targets')

const context: HookContext = {
  portalBaseUrl: 'https://p',
  workspaceName: 'W',
  logoUrl: null,
} as unknown as HookContext

beforeEach(() => {
  selectQueue.length = 0
  currentOwnerOf.mockReset().mockImplementation((owner) => Promise.resolve(owner ?? null))
  isSupportTicketsEnabled.mockReset().mockResolvedValue(true)
  getTicketNotifiableWatchers.mockReset().mockResolvedValue([])
  conversationEmailCarriesReplies.mockReset().mockResolvedValue(false)
  storedReplyContent.mockReset().mockResolvedValue(null)
  requesterWantsReplyEmail.mockReset().mockResolvedValue(true)
  replyAuthorNameForRequester
    .mockReset()
    .mockImplementation(async (_id, fallback) => fallback ?? undefined)
  listTeamMemberPrincipalIds.mockReset().mockResolvedValue([])
  resolveTicketSender.mockReset().mockResolvedValue(null)
  inboundTicketReplyToAddress.mockReset().mockReturnValue(null)
  getStageLabels.mockReset().mockResolvedValue({ received: 'Received', resolved: 'Resolved' })
  batchGetNotificationPreferences.mockReset().mockResolvedValue(new Map())
  incrementBucket.mockReset().mockResolvedValue({ count: 1 })
})

/** Preferences map that denies email for one matrix key. */
function denyEmail(id: string, key: string): Map<string, unknown> {
  return new Map([[id, { matrix: { [key]: { email: false } } }]])
}

// ============================================================================
// created
// ============================================================================

const createdTicket = {
  id: 'ticket_1',
  number: 1,
  type: 'customer' as const,
  priority: 'none' as const,
  title: 'Cannot log in',
  status: 'open' as const,
  stage: 'received',
  requesterPrincipalId: 'principal_requester',
  assignedTeamId: null,
  companyId: null,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  resolvedAt: null,
}

function createdEvent(ticketOverrides: Record<string, unknown> = {}): EventData {
  return {
    id: 'evt-c',
    type: 'ticket.created',
    timestamp: '2026-01-01T00:00:00Z',
    // Actor IS the requester — created uniquely does NOT exclude the actor.
    actor: { type: 'user', principalId: 'principal_requester' },
    data: { ticket: { ...createdTicket, ...ticketOverrides } },
  } as EventData
}

describe('getTicketCreatedEmailTargets', () => {
  it('emails the requester even when the requester is the actor (no actor exclusion)', async () => {
    queueSelect([{ id: 'principal_requester', email: 'req@example.com', contactEmail: null }])
    queueSelect([{ conversationId: 'conversation_1' }]) // the pair (requester CTA target)
    const targets = await getTicketCreatedEmailTargets(createdEvent(), context)
    expect(targets).toHaveLength(1)
    expect(targets[0].type).toBe('email')
    expect(targets[0].target).toEqual({
      email: 'req@example.com',
      unsubscribeUrl: '',
      // Who it is for, so the send can hold it back if they are blocked by then.
      principalId: 'principal_requester',
    })
    expect(targets[0].config).toMatchObject({
      kind: 'created',
      purpose: 'tickets.received',
      ticketLabel: '#1',
      title: 'Cannot log in',
      // Converged Messages: the requester CTA is the pair's conversation.
      ctaUrl: 'https://p/support/conversation_1',
      ticketId: 'ticket_1',
      workspaceName: 'W',
    })
  })

  it('returns [] when there is no requester', async () => {
    // Payload lacks a requester → re-reads the row, which also has none.
    queueSelect([{ requesterPrincipalId: null, title: 'Cannot log in', assigneeTeamId: null }])
    expect(
      await getTicketCreatedEmailTargets(createdEvent({ requesterPrincipalId: null }), context)
    ).toEqual([])
  })

  it('returns [] when the requester email is synthetic-anon', async () => {
    queueSelect([
      { id: 'principal_requester', email: 'temp-x@anon.quackback.io', contactEmail: null },
    ])
    expect(await getTicketCreatedEmailTargets(createdEvent(), context)).toEqual([])
  })

  it('returns [] when the support flag is off', async () => {
    isSupportTicketsEnabled.mockResolvedValue(false)
    expect(await getTicketCreatedEmailTargets(createdEvent(), context)).toEqual([])
  })

  it('returns [] when the ticket_created matrix cell denies email', async () => {
    queueSelect([{ id: 'principal_requester', email: 'req@example.com', contactEmail: null }])
    batchGetNotificationPreferences.mockResolvedValue(
      denyEmail('principal_requester', 'ticket_created')
    )
    expect(await getTicketCreatedEmailTargets(createdEvent(), context)).toEqual([])
  })

  it('falls back to principal contactEmail when the account email is anon', async () => {
    queueSelect([
      { id: 'principal_requester', email: 'temp-x@anon.quackback.io', contactEmail: 'real@x.com' },
    ])
    const targets = await getTicketCreatedEmailTargets(createdEvent(), context)
    expect(targets[0].target).toMatchObject({ email: 'real@x.com' })
  })

  it("carries the ticket's From and signed reply-to when configured", async () => {
    queueSelect([{ id: 'principal_requester', email: 'req@example.com', contactEmail: null }])
    resolveTicketSender.mockResolvedValue(sender('support@team.example'))
    inboundTicketReplyToAddress.mockReturnValue('reply+tkt-1.sig@inbound.example')
    const targets = await getTicketCreatedEmailTargets(createdEvent(), context)
    expect(resolveTicketSender).toHaveBeenCalledWith('ticket_1')
    expect(targets[0].config).toMatchObject({
      from: 'support@team.example',
      replyTo: 'reply+tkt-1.sig@inbound.example',
    })
  })

  it("names the requester's email after the workspace when the address has no name", async () => {
    // Kept apart from `from` so the name survives the send-time re-check, and
    // still applies when that re-check falls back to the platform default.
    queueSelect([{ id: 'principal_requester', email: 'req@example.com', contactEmail: null }])
    let targets = await getTicketCreatedEmailTargets(createdEvent(), context)
    expect(targets[0].config).toMatchObject({ fromDisplayName: 'W' })
    expect((targets[0].config as Record<string, unknown>).from).toBeUndefined()

    queueSelect([{ id: 'principal_requester', email: 'req@example.com', contactEmail: null }])
    resolveTicketSender.mockResolvedValue(sender('support@team.example'))
    targets = await getTicketCreatedEmailTargets(createdEvent(), context)
    expect(targets[0].config).toMatchObject({
      from: 'support@team.example',
      fromDisplayName: 'W',
    })
  })

  it("names the requester's email after the address's sender name when it has one", async () => {
    queueSelect([{ id: 'principal_requester', email: 'req@example.com', contactEmail: null }])
    resolveTicketSender.mockResolvedValue(sender('support@team.example', 'Team Support'))
    const targets = await getTicketCreatedEmailTargets(createdEvent(), context)
    expect(targets[0].config).toMatchObject({
      from: 'support@team.example',
      fromDisplayName: 'Team Support',
    })
  })

  it('mints the reply-to under the active workspace’s mail slug', async () => {
    // The address has to name a workspace before a shared inbound front door can
    // route it anywhere, and the ticket id alone does not: ticket ids live in
    // per-workspace databases. Passing no slug is what the pre-registry code did
    // and it mints nothing at all.
    queueSelect([{ id: 'principal_requester', email: 'req@example.com', contactEmail: null }])
    await withWorkspace('ws-t2', () => getTicketCreatedEmailTargets(createdEvent(), context))
    expect(inboundTicketReplyToAddress).toHaveBeenCalledWith('ticket_1', mailSlugFor('ws-t2'))
  })

  it('mints under the self-hosted label when no workspace scope is open', async () => {
    queueSelect([{ id: 'principal_requester', email: 'req@example.com', contactEmail: null }])
    await getTicketCreatedEmailTargets(createdEvent(), context)
    expect(inboundTicketReplyToAddress).toHaveBeenCalledWith('ticket_1', SELF_HOSTED_MAIL_SLUG)
  })
})

// ============================================================================
// replied
// ============================================================================

const repliedTicketRef = {
  id: 'ticket_1',
  number: 1,
  type: 'customer' as const,
  priority: 'none' as const,
  assignedTeamId: null,
}

function repliedEvent(overrides: Record<string, unknown> = {}): EventData {
  return {
    id: 'evt-r',
    type: 'ticket.replied',
    timestamp: '2026-01-01T00:00:00Z',
    actor: { type: 'user', principalId: 'principal_agent_actor' },
    data: {
      ticket: repliedTicketRef,
      messageId: 'conversation_message_1',
      content: 'Fix is queued.',
      attachments: null,
      senderType: 'agent',
      title: 'Cannot log in',
      authorName: 'Sarah',
      requesterPrincipalId: 'principal_requester',
      ...overrides,
    },
  } as EventData
}

describe('getTicketRepliedEmailTargets', () => {
  it('returns [] for a visitor-sent reply', async () => {
    expect(
      await getTicketRepliedEmailTargets(repliedEvent({ senderType: 'visitor' }), context)
    ).toEqual([])
  })

  it("links the requester at support's own host and the agent at the primary domain", async () => {
    getTicketNotifiableWatchers.mockResolvedValue(['principal_requester', 'principal_agent_1'])
    queueSelect([{ id: 'principal_agent_1', email: 'agent1@example.com', contactEmail: null }])
    queueSelect([{ id: 'principal_requester', email: 'req@example.com', contactEmail: null }])
    queueSelect([{ conversationId: 'conversation_1' }])
    const onSupportHost = {
      ...context,
      sectionOrigins: { ...allOnPrimary('https://p'), support: 'https://support.acme.com' },
    } as HookContext
    const targets = await getTicketRepliedEmailTargets(repliedEvent(), onSupportHost)
    const byEmail = Object.fromEntries(
      targets.map((t) => [(t.target as { email: string }).email, t.config])
    )
    expect(byEmail['req@example.com']).toMatchObject({
      ctaUrl: 'https://support.acme.com/support/conversation_1',
    })
    expect(byEmail['agent1@example.com']).toMatchObject({
      ctaUrl: 'https://p/admin/inbox?i=ticket_1',
    })
  })

  it('writes a mention in the reply as @Label, never the directive or its principal id', async () => {
    getTicketNotifiableWatchers.mockResolvedValue(['principal_requester', 'principal_agent_1'])
    queueSelect([{ id: 'principal_agent_1', email: 'agent1@example.com', contactEmail: null }])
    queueSelect([{ id: 'principal_requester', email: 'req@example.com', contactEmail: null }])
    queueSelect([{ conversationId: 'conversation_1' }])
    const targets = await getTicketRepliedEmailTargets(
      repliedEvent({
        content:
          'Thanks [@ id="principal_01m98exay6e8h9qgfsgckp2crm" label="Quinn Johnson"] for this',
      }),
      context
    )
    expect(targets).toHaveLength(2)
    for (const t of targets) {
      expect((t.config as { messageBody: string }).messageBody).toBe(
        'Thanks @Quinn Johnson for this'
      )
    }
  })

  it('shows a formatted reply as plain words, never its markdown', async () => {
    getTicketNotifiableWatchers.mockResolvedValue(['principal_requester', 'principal_agent_1'])
    queueSelect([{ id: 'principal_agent_1', email: 'agent1@example.com', contactEmail: null }])
    queueSelect([{ id: 'principal_requester', email: 'req@example.com', contactEmail: null }])
    queueSelect([{ conversationId: 'conversation_1' }])
    const targets = await getTicketRepliedEmailTargets(
      repliedEvent({ content: 'RC-SMOKE reply with **bold words** from the inbox UI.' }),
      context
    )
    expect(targets).toHaveLength(2)
    for (const t of targets) {
      expect((t.config as { messageBody: string }).messageBody).toBe(
        'RC-SMOKE reply with bold words from the inbox UI.'
      )
    }
  })

  it('keeps paragraphs, list items and link addresses of a formatted reply readable', async () => {
    getTicketNotifiableWatchers.mockResolvedValue(['principal_agent_1'])
    queueSelect([{ id: 'principal_agent_1', email: 'agent1@example.com', contactEmail: null }])
    queueSelect([{ conversationId: 'conversation_1' }])
    const targets = await getTicketRepliedEmailTargets(
      repliedEvent({
        content: [
          '## Next steps',
          '',
          'Please _try_ the [reset page](https://example.com/reset) and tell us:',
          '',
          '- which `browser` you use',
          '- the **exact** error',
          '',
          'See https://example.com/help for more.',
        ].join('\n'),
      }),
      context
    )
    expect(targets).toHaveLength(1)
    expect((targets[0].config as { messageBody: string }).messageBody).toBe(
      [
        'Next steps',
        'Please try the reset page (https://example.com/reset) and tell us:',
        '- which browser you use',
        '- the exact error',
        'See https://example.com/help for more.',
      ].join('\n\n')
    )
  })

  it('shows a reply stored as plain text exactly as it was written', async () => {
    getTicketNotifiableWatchers.mockResolvedValue(['principal_agent_1'])
    queueSelect([{ id: 'principal_agent_1', email: 'agent1@example.com', contactEmail: null }])
    queueSelect([{ conversationId: 'conversation_1' }])
    const written = 'Rename __init__ to *args*\n# not a heading [x](y)'
    storedReplyContent.mockResolvedValue({ content: written, contentJson: null })
    const targets = await getTicketRepliedEmailTargets(repliedEvent({ content: written }), context)
    expect(storedReplyContent).toHaveBeenCalledWith('conversation_message_1')
    expect((targets[0].config as { messageBody: string }).messageBody).toBe(written)
  })

  it('takes the words of a formatted reply from its stored doc', async () => {
    getTicketNotifiableWatchers.mockResolvedValue(['principal_agent_1'])
    queueSelect([{ id: 'principal_agent_1', email: 'agent1@example.com', contactEmail: null }])
    queueSelect([{ conversationId: 'conversation_1' }])
    const paragraph = (content: unknown[]) => ({ type: 'paragraph', content })
    storedReplyContent.mockResolvedValue({
      content: 'Call \\_\\_init\\_\\_ **first**\n\nThanks [@ id="principal_1" label="Quinn"]',
      contentJson: {
        type: 'doc',
        content: [
          paragraph([
            { type: 'text', text: 'Call __init__ ' },
            { type: 'text', text: 'first', marks: [{ type: 'bold' }] },
          ]),
          paragraph([
            { type: 'text', text: 'Thanks ' },
            { type: 'mention', attrs: { id: 'principal_1', label: 'Quinn' } },
          ]),
        ],
      },
    })
    const targets = await getTicketRepliedEmailTargets(
      repliedEvent({ content: 'Call \\_\\_init\\_\\_ **first**\n\nThanks @Quinn' }),
      context
    )
    expect((targets[0].config as { messageBody: string }).messageBody).toBe(
      'Call __init__ first\n\nThanks @Quinn'
    )
  })

  it.each([
    ['content that is not a list', { type: 'doc', content: 'oops' }],
    ['a null child', { type: 'doc', content: [null] }],
    [
      'marks that are not a list',
      {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x', marks: 'bold' }] }],
      },
    ],
  ])('still sends, from the event markdown, when the stored doc has %s', async (_name, doc) => {
    getTicketNotifiableWatchers.mockResolvedValue(['principal_agent_1'])
    queueSelect([{ id: 'principal_agent_1', email: 'agent1@example.com', contactEmail: null }])
    queueSelect([{ conversationId: 'conversation_1' }])
    storedReplyContent.mockResolvedValue({ content: 'A **bold** reply', contentJson: doc })
    const targets = await getTicketRepliedEmailTargets(
      repliedEvent({ content: 'A **bold** reply' }),
      context
    )
    expect(targets).toHaveLength(1)
    expect((targets[0].config as { messageBody: string }).messageBody).toBe('A bold reply')
  })

  it('still reads the event markdown when the stored reply cannot be read', async () => {
    getTicketNotifiableWatchers.mockResolvedValue(['principal_agent_1'])
    queueSelect([{ id: 'principal_agent_1', email: 'agent1@example.com', contactEmail: null }])
    queueSelect([{ conversationId: 'conversation_1' }])
    storedReplyContent.mockRejectedValue(new Error('connection lost'))
    const targets = await getTicketRepliedEmailTargets(
      repliedEvent({ content: 'A **bold** reply' }),
      context
    )
    expect((targets[0].config as { messageBody: string }).messageBody).toBe('A bold reply')
  })

  it.each([
    ['Sam [@ Ops', 'Sam [@ Ops'],
    ['A [@ id="x', 'A [@ id="x'],
    ['of 601 characters holding a quote', `${'a'.repeat(300)}"${'b'.repeat(300)}`],
  ])('keeps the principal id out of the reply email for the name %s', async (_name, label) => {
    getTicketNotifiableWatchers.mockResolvedValue(['principal_agent_1'])
    queueSelect([{ id: 'principal_agent_1', email: 'agent1@example.com', contactEmail: null }])
    queueSelect([{ conversationId: 'conversation_1' }])
    const targets = await getTicketRepliedEmailTargets(
      repliedEvent({
        content: `Thanks [@ id="principal_01m98exay6e8h9qgfsgckp2crm" label="${label}"] for this`,
      }),
      context
    )
    expect(targets).toHaveLength(1)
    const body = (targets[0].config as { messageBody: string }).messageBody
    expect(body).toMatch(/^Thanks @/)
    expect(body).not.toContain('principal_')
    expect(body).not.toContain('[@ id="')
  })

  it('emails the requester (portal CTA) and agent watchers (inbox CTA), actor excluded', async () => {
    getTicketNotifiableWatchers.mockResolvedValue([
      'principal_requester',
      'principal_agent_1',
      'principal_agent_actor',
    ])
    queueSelect([{ id: 'principal_agent_1', email: 'agent1@example.com', contactEmail: null }])
    queueSelect([{ id: 'principal_requester', email: 'req@example.com', contactEmail: null }])
    queueSelect([{ conversationId: 'conversation_1' }]) // the pair (requester CTA target)
    const targets = await getTicketRepliedEmailTargets(repliedEvent(), context)
    expect(targets).toHaveLength(2)
    const byEmail = Object.fromEntries(
      targets.map((t) => [(t.target as { email: string }).email, t.config])
    )
    expect(byEmail['req@example.com']).toMatchObject({
      kind: 'reply',
      // The customer's copy is a reply from the team; a watcher's is a ticket reply.
      purpose: 'support.team_reply',
      ctaUrl: 'https://p/support/conversation_1',
      messageBody: 'Fix is queued.',
      authorName: 'Sarah',
    })
    expect(byEmail['agent1@example.com']).toMatchObject({
      kind: 'reply',
      purpose: 'tickets.reply',
      ctaUrl: 'https://p/admin/inbox?i=ticket_1',
      messageBody: 'Fix is queued.',
    })
    // Agent-facing target has no reply-by-email address.
    expect(byEmail['agent1@example.com']).not.toHaveProperty('replyTo', expect.anything())
  })

  it("names the author on the requester's copy as their thread does, and keeps the event's name for the team", async () => {
    getTicketNotifiableWatchers.mockResolvedValue(['principal_requester', 'principal_agent_1'])
    queueSelect([{ id: 'principal_agent_1', email: 'agent1@example.com', contactEmail: null }])
    queueSelect([{ id: 'principal_requester', email: 'req@example.com', contactEmail: null }])
    queueSelect([{ conversationId: 'conversation_1' }])
    replyAuthorNameForRequester.mockResolvedValue('Acme Support')
    const targets = await getTicketRepliedEmailTargets(
      repliedEvent({ authorName: 'ops-bot' }),
      context
    )
    const byEmail = Object.fromEntries(
      targets.map((t) => [(t.target as { email: string }).email, t.config])
    )
    expect(replyAuthorNameForRequester).toHaveBeenCalledWith('conversation_message_1', 'ops-bot')
    expect(byEmail['req@example.com']).toMatchObject({ authorName: 'Acme Support' })
    expect(byEmail['agent1@example.com']).toMatchObject({ authorName: 'ops-bot' })
  })

  it('leaves the customers a ticket was shared with to the conversation email', async () => {
    getTicketNotifiableWatchers.mockResolvedValue(['principal_agent_1'])
    queueSelect([{ id: 'principal_agent_1', email: 'agent1@example.com', contactEmail: null }])
    const targets = await getTicketRepliedEmailTargets(repliedEvent(), context)
    // The reply email's set leaves them out: a shared ticket is always paired,
    // and its conversation emails them the reply itself.
    expect(getTicketNotifiableWatchers.mock.calls[0]?.[2]).toBe('reply-email')
    expect(targets.map((t) => (t.target as { email: string }).email)).toEqual([
      'agent1@example.com',
    ])
  })

  it('drops a synthetic-anon requester', async () => {
    getTicketNotifiableWatchers.mockResolvedValue(['principal_requester'])
    queueSelect([
      { id: 'principal_requester', email: 'temp-x@anon.quackback.io', contactEmail: null },
    ])
    expect(await getTicketRepliedEmailTargets(repliedEvent(), context)).toEqual([])
  })

  it('returns [] when the support flag is off', async () => {
    isSupportTicketsEnabled.mockResolvedValue(false)
    expect(await getTicketRepliedEmailTargets(repliedEvent(), context)).toEqual([])
  })

  it("returns [] when the requester's ticket settings turn the email off", async () => {
    getTicketNotifiableWatchers.mockResolvedValue(['principal_requester'])
    requesterWantsReplyEmail.mockResolvedValue(false)
    expect(await getTicketRepliedEmailTargets(repliedEvent(), context)).toEqual([])
    expect(requesterWantsReplyEmail).toHaveBeenCalledWith('ticket_1', 'principal_requester')
  })

  it('leaves the requester out when their conversation carries the reply, and keeps the team', async () => {
    getTicketNotifiableWatchers.mockResolvedValue(['principal_requester', 'principal_agent_1'])
    conversationEmailCarriesReplies.mockResolvedValue(true)
    queueSelect([{ id: 'principal_agent_1', email: 'agent1@example.com', contactEmail: null }])
    const targets = await getTicketRepliedEmailTargets(repliedEvent(), context)
    expect(targets.map((t) => (t.target as { email: string }).email)).toEqual([
      'agent1@example.com',
    ])
    expect(conversationEmailCarriesReplies).toHaveBeenCalledWith('ticket_1', 'principal_requester')
  })

  it('returns [] when emailMuted denies the only teammate watcher', async () => {
    getTicketNotifiableWatchers.mockResolvedValue(['principal_agent_1'])
    queueSelect([{ id: 'principal_agent_1', email: 'agent1@example.com', contactEmail: null }])
    batchGetNotificationPreferences.mockResolvedValue(
      new Map([['principal_agent_1', { emailMuted: true }]])
    )
    expect(await getTicketRepliedEmailTargets(repliedEvent(), context)).toEqual([])
  })
})

// ============================================================================
// resolved (ticket.status_changed into closed)
// ============================================================================

function statusEvent(overrides: Record<string, unknown> = {}): EventData {
  return {
    id: 'evt-s',
    type: 'ticket.status_changed',
    timestamp: '2026-01-01T00:00:00Z',
    actor: { type: 'user', principalId: 'principal_agent_actor' },
    data: {
      ticket: repliedTicketRef,
      previousStatus: 'open',
      newStatus: 'closed',
      stage: 'resolved',
      previousStage: 'received',
      requesterPrincipalId: 'principal_requester',
      title: 'Cannot log in',
      ...overrides,
    },
  } as EventData
}

describe('getTicketResolvedEmailTargets', () => {
  it('fires on open→closed and emails the watching requester with stage labels', async () => {
    getTicketNotifiableWatchers.mockResolvedValue(['principal_requester'])
    queueSelect([{ id: 'principal_requester', email: 'req@example.com', contactEmail: null }])
    queueSelect([{ id: 'principal_requester', type: 'user', role: 'user' }]) // the customers
    queueSelect([{ conversationId: 'conversation_1' }]) // the pair (requester CTA target)
    const targets = await getTicketResolvedEmailTargets(statusEvent(), context)
    expect(targets).toHaveLength(1)
    expect(targets[0].config).toMatchObject({
      kind: 'status_resolved',
      purpose: 'tickets.resolved',
      ctaUrl: 'https://p/support/conversation_1',
      statusChange: { previousLabel: 'Received', newLabel: 'Resolved' },
    })
    // A staged (resolved) close is not the generic-close copy branch.
    expect(targets[0].config.closedGeneric).not.toBe(true)
  })

  it('emails a customer the ticket was shared with the customer copy, never the agent one', async () => {
    getTicketNotifiableWatchers.mockResolvedValue(['principal_colleague'])
    queueSelect([{ id: 'principal_colleague', email: 'col@example.com', contactEmail: null }])
    queueSelect([{ id: 'principal_colleague', type: 'user', role: 'user' }]) // the customers
    queueSelect([{ conversationId: 'conversation_1' }]) // the pair (CTA target)
    const targets = await getTicketResolvedEmailTargets(statusEvent(), context)
    expect(targets).toHaveLength(1)
    expect(targets[0].config).toMatchObject({
      kind: 'status_resolved',
      purpose: 'tickets.resolved',
      audience: 'participant',
      ctaUrl: 'https://p/support/conversation_1',
    })
  })

  it('sends a watching teammate the resolution as a watched-ticket email, the requester as their own', async () => {
    getTicketNotifiableWatchers.mockResolvedValue(['principal_requester', 'principal_agent_1'])
    queueSelect([
      { id: 'principal_requester', email: 'req@example.com', contactEmail: null },
      { id: 'principal_agent_1', email: 'agent1@example.com', contactEmail: null },
    ])
    queueSelect([{ id: 'principal_requester', type: 'user', role: 'user' }]) // the customers
    queueSelect([{ conversationId: 'conversation_1' }]) // the pair (requester CTA target)
    const targets = await getTicketResolvedEmailTargets(statusEvent(), context)
    const byEmail = Object.fromEntries(
      targets.map((t) => [(t.target as { email: string }).email, t.config])
    )
    expect(byEmail['req@example.com']).toMatchObject({
      kind: 'status_resolved',
      purpose: 'tickets.resolved',
    })
    expect(byEmail['agent1@example.com']).toMatchObject({
      kind: 'status_resolved',
      purpose: 'tickets.resolved_watching',
    })
  })

  it('B18: an unwatched requester (row deleted via "Stop watching") is NOT emailed', async () => {
    // Watcher set stays empty (the default) even though the payload names a requester.
    expect(await getTicketResolvedEmailTargets(statusEvent(), context)).toEqual([])
  })

  it('B22: a null-stage close emails with the generic Closed label + closedGeneric copy', async () => {
    getTicketNotifiableWatchers.mockResolvedValue(['principal_requester'])
    queueSelect([{ id: 'principal_requester', email: 'req@example.com', contactEmail: null }])
    const targets = await getTicketResolvedEmailTargets(statusEvent({ stage: null }), context)
    expect(targets).toHaveLength(1)
    expect(targets[0].config).toMatchObject({
      kind: 'status_resolved',
      statusChange: { previousLabel: 'Received', newLabel: null },
      closedGeneric: true,
    })
  })

  it('is silent on open→pending', async () => {
    expect(
      await getTicketResolvedEmailTargets(statusEvent({ newStatus: 'pending' }), context)
    ).toEqual([])
  })

  it('is silent on closed→closed', async () => {
    expect(
      await getTicketResolvedEmailTargets(statusEvent({ previousStatus: 'closed' }), context)
    ).toEqual([])
  })

  it('returns [] with no requester and no watchers', async () => {
    expect(
      await getTicketResolvedEmailTargets(statusEvent({ requesterPrincipalId: null }), context)
    ).toEqual([])
  })
})

// ============================================================================
// assigned
// ============================================================================

function assignedEvent(overrides: Record<string, unknown> = {}): EventData {
  return {
    id: 'evt-a',
    type: 'ticket.assigned',
    timestamp: '2026-01-01T00:00:00Z',
    actor: { type: 'user', principalId: 'principal_actor' },
    data: {
      ticket: { ...repliedTicketRef, title: 'Cannot log in' },
      assignedPrincipalId: null,
      previousPrincipalId: null,
      assignedTeamId: null,
      previousTeamId: null,
      ...overrides,
    },
  } as EventData
}

describe('getTicketAssignedEmailTargets', () => {
  it('emails the direct assignee with kind "assigned"', async () => {
    queueSelect([{ id: 'principal_assignee', email: 'assignee@example.com', contactEmail: null }])
    queueSelect([{ requesterPrincipalId: null, title: 'Cannot log in', assigneeTeamId: null }])
    const targets = await getTicketAssignedEmailTargets(
      assignedEvent({ assignedPrincipalId: 'principal_assignee' }),
      context
    )
    expect(targets).toHaveLength(1)
    expect(targets[0].config).toMatchObject({
      kind: 'assigned',
      purpose: 'tickets.assigned',
      ctaUrl: 'https://p/admin/inbox?i=ticket_1',
    })
  })

  it('emails newly-assigned team members with kind "assigned_team", actor excluded', async () => {
    listTeamMemberPrincipalIds.mockResolvedValue(['principal_member_1', 'principal_actor'])
    queueSelect([{ id: 'principal_member_1', email: 'member1@example.com', contactEmail: null }])
    queueSelect([{ requesterPrincipalId: null, title: 'Cannot log in', assigneeTeamId: null }])
    const targets = await getTicketAssignedEmailTargets(
      assignedEvent({ assignedTeamId: 'team_1' }),
      context
    )
    expect(targets).toHaveLength(1)
    expect(targets[0].target).toMatchObject({ email: 'member1@example.com' })
    expect(targets[0].config).toMatchObject({
      kind: 'assigned_team',
      purpose: 'tickets.assigned',
    })
  })

  it('returns [] when nothing changed', async () => {
    expect(await getTicketAssignedEmailTargets(assignedEvent(), context)).toEqual([])
  })
})

// ============================================================================
// SLA
// ============================================================================

function slaEvent(type: 'sla.approaching_breach' | 'sla.breached'): EventData {
  return {
    id: 'evt-sla',
    type,
    timestamp: '2026-01-01T00:00:00Z',
    actor: { type: 'service', principalId: 'principal_timer' },
    data: {
      conversationId: 'conversation_1',
      conversation: {
        id: 'conversation_1',
        status: 'open',
        channel: 'email',
        priority: 'none',
        assignedTeamId: null,
      },
      clock: 'first_response',
      dueAt: '2026-07-17T02:00:00Z',
    },
  } as EventData
}

describe('getSlaEmailTargets', () => {
  afterEach(() => {
    featureFlags.supportInbox = true
    featureFlags.supportTickets = true
  })

  const agentRows = () => {
    queueSelect([
      { assignedAgentPrincipalId: 'principal_agent', assignedTeamId: null, visitorName: 'Jane' },
    ])
    queueSelect([{ id: 'principal_agent', email: 'agent@example.com', contactEmail: null }])
  }

  it('sends nothing while Support is off', async () => {
    featureFlags.supportInbox = false
    featureFlags.supportTickets = false
    agentRows()
    expect(await getSlaEmailTargets(slaEvent('sla.breached'), context)).toEqual([])
  })

  it('still sends when only one of the two Support capabilities is on', async () => {
    featureFlags.supportInbox = false
    agentRows()
    expect(await getSlaEmailTargets(slaEvent('sla.breached'), context)).toHaveLength(1)
  })

  it('prefers the assigned agent and propagates clock/due labels', async () => {
    queueSelect([
      {
        assignedAgentPrincipalId: 'principal_agent',
        assignedTeamId: null,
        visitorName: 'Jane Doe',
      },
    ])
    queueSelect([{ id: 'principal_agent', email: 'agent@example.com', contactEmail: null }])
    const targets = await getSlaEmailTargets(slaEvent('sla.approaching_breach'), context)
    expect(targets).toHaveLength(1)
    expect(targets[0].config).toMatchObject({
      kind: 'sla_warning',
      purpose: 'support.sla_warning',
      title: 'Jane Doe',
      clockLabel: 'first response',
      ctaUrl: 'https://p/admin/inbox?i=conversation_1',
    })
    expect(targets[0].config.dueLabel).toBeTruthy()
  })

  it('falls back to the assigned team roster', async () => {
    queueSelect([{ assignedAgentPrincipalId: null, assignedTeamId: 'team_1', visitorName: null }])
    listTeamMemberPrincipalIds.mockResolvedValue(['principal_member'])
    queueSelect([{ id: 'principal_member', email: 'member@example.com', contactEmail: null }])
    const targets = await getSlaEmailTargets(slaEvent('sla.breached'), context)
    expect(targets).toHaveLength(1)
    expect(targets[0].config).toMatchObject({ kind: 'sla_breach', purpose: 'support.sla_breach' })
    expect(targets[0].target).toMatchObject({ email: 'member@example.com' })
  })

  it('returns [] when there is neither an assigned agent nor team', async () => {
    queueSelect([{ assignedAgentPrincipalId: null, assignedTeamId: null, visitorName: null }])
    expect(await getSlaEmailTargets(slaEvent('sla.approaching_breach'), context)).toEqual([])
  })
})

// ============================================================================
// Ticket due dates
// ============================================================================

function dueEvent(
  type: 'ticket.due_soon' | 'ticket.overdue',
  ref: { assignedPrincipalId?: string | null; assignedTeamId?: string | null } = {}
): EventData {
  return {
    id: `timer:${type}:ticket_1:2026-07-17T02:00:00.000Z`,
    type,
    timestamp: '2026-07-16T02:00:00Z',
    actor: { type: 'service', principalId: 'principal_timer' },
    data: {
      ticket: {
        id: 'ticket_1',
        number: 142,
        type: 'customer',
        priority: 'high',
        assignedPrincipalId: null,
        assignedTeamId: null,
        dueAt: '2026-07-17T02:00:00.000Z',
        ...ref,
      },
      title: 'Cannot log in',
      dueAt: '2026-07-17T02:00:00.000Z',
    },
  } as EventData
}

describe('getTicketDueEmailTargets', () => {
  it('emails the assignee with the due label, inbox CTA and ticket threading', async () => {
    listTeamMemberPrincipalIds.mockResolvedValue(['principal_member'])
    queueSelect([{ id: 'principal_assignee', email: 'assignee@example.com', contactEmail: null }])
    const targets = await getTicketDueEmailTargets(
      dueEvent('ticket.due_soon', {
        assignedPrincipalId: 'principal_assignee',
        assignedTeamId: 'team_1',
      }),
      context
    )
    expect(targets).toHaveLength(1)
    expect(targets[0].target).toMatchObject({ email: 'assignee@example.com' })
    expect(targets[0].config).toMatchObject({
      kind: 'due_soon',
      ticketId: 'ticket_1',
      ticketLabel: '#142',
      title: 'Cannot log in',
      ctaUrl: 'https://p/admin/inbox?i=ticket_1',
      dueLabel: 'Jul 17, 02:00 AM UTC',
      // The raw due time too, so the email words it in the reader's language.
      dueAt: '2026-07-17T02:00:00.000Z',
      purpose: 'tickets.due_soon',
    })
    // The assignee wins: the team is never consulted.
    expect(listTeamMemberPrincipalIds).not.toHaveBeenCalled()
  })

  it('falls back to the assigned team when nobody is assigned', async () => {
    listTeamMemberPrincipalIds.mockResolvedValue(['principal_member_1', 'principal_member_2'])
    queueSelect([
      { id: 'principal_member_1', email: 'm1@example.com', contactEmail: null },
      { id: 'principal_member_2', email: 'm2@example.com', contactEmail: null },
    ])
    const targets = await getTicketDueEmailTargets(
      dueEvent('ticket.overdue', { assignedTeamId: 'team_1' }),
      context
    )
    expect(targets.map((t) => (t.target as { email: string }).email)).toEqual([
      'm1@example.com',
      'm2@example.com',
    ])
    expect(targets[0].config).toMatchObject({ kind: 'overdue', purpose: 'tickets.overdue' })
  })

  it('skips a removed teammate and falls back to the assigned team', async () => {
    currentOwnerOf.mockResolvedValue(null)
    listTeamMemberPrincipalIds.mockResolvedValue(['principal_member'])
    queueSelect([{ id: 'principal_member', email: 'member@example.com', contactEmail: null }])
    const targets = await getTicketDueEmailTargets(
      dueEvent('ticket.overdue', {
        assignedPrincipalId: 'principal_removed',
        assignedTeamId: 'team_1',
      }),
      context
    )
    expect(currentOwnerOf).toHaveBeenCalledWith('principal_removed')
    expect(targets.map((t) => (t.target as { email: string }).email)).toEqual([
      'member@example.com',
    ])
  })

  it('returns [] for an unassigned ticket', async () => {
    expect(await getTicketDueEmailTargets(dueEvent('ticket.overdue'), context)).toEqual([])
  })

  it('returns [] when the support flag is off', async () => {
    isSupportTicketsEnabled.mockResolvedValue(false)
    const event = dueEvent('ticket.due_soon', { assignedPrincipalId: 'principal_assignee' })
    expect(await getTicketDueEmailTargets(event, context)).toEqual([])
  })

  it.each([
    ['ticket.due_soon', 'ticket_due_soon'],
    ['ticket.overdue', 'ticket_overdue'],
  ] as const)('%s respects the %s email preference', async (type, key) => {
    batchGetNotificationPreferences.mockResolvedValue(denyEmail('principal_assignee', key))
    queueSelect([{ id: 'principal_assignee', email: 'assignee@example.com', contactEmail: null }])
    const event = dueEvent(type, { assignedPrincipalId: 'principal_assignee' })
    expect(await getTicketDueEmailTargets(event, context)).toEqual([])
  })
})

describe('getTicketDueTargets (bell)', () => {
  it('bells the assignee with the ticket, title and due date', async () => {
    const target = await getTicketDueTargets(
      dueEvent('ticket.overdue', { assignedPrincipalId: 'principal_assignee' })
    )
    expect(target).toEqual({
      type: 'notification',
      target: { principalIds: ['principal_assignee'] },
      config: { ticketId: 'ticket_1', title: 'Cannot log in', dueAt: '2026-07-17T02:00:00.000Z' },
    })
  })

  it('bells the assigned team when nobody is assigned, and nobody when neither is set', async () => {
    listTeamMemberPrincipalIds.mockResolvedValue(['principal_member'])
    const team = await getTicketDueTargets(
      dueEvent('ticket.due_soon', { assignedTeamId: 'team_1' })
    )
    expect(team?.target).toEqual({ principalIds: ['principal_member'] })
    expect(await getTicketDueTargets(dueEvent('ticket.due_soon'))).toBeNull()
  })

  it('never bells a removed teammate: their ticket goes to its team, or nobody', async () => {
    currentOwnerOf.mockResolvedValue(null)
    listTeamMemberPrincipalIds.mockResolvedValue(['principal_member'])
    const team = await getTicketDueTargets(
      dueEvent('ticket.due_soon', {
        assignedPrincipalId: 'principal_removed',
        assignedTeamId: 'team_1',
      })
    )
    expect(team?.target).toEqual({ principalIds: ['principal_member'] })
    expect(
      await getTicketDueTargets(
        dueEvent('ticket.overdue', { assignedPrincipalId: 'principal_removed' })
      )
    ).toBeNull()
  })
})

describe('customer-type gate on requester-facing emails', () => {
  it('a non-customer ticket yields agent-facing targets only (no portal CTA, no reply-to)', async () => {
    getTicketNotifiableWatchers.mockResolvedValue(['principal_requester', 'principal_agent_1'])
    queueSelect([
      { id: 'principal_requester', email: 'req@example.com', contactEmail: null },
      { id: 'principal_agent_1', email: 'agent1@example.com', contactEmail: null },
    ])
    const event = repliedEvent({
      ticket: { ...repliedTicketRef, type: 'back_office' },
    })
    const targets = await getTicketRepliedEmailTargets(event, context)
    expect(targets.length).toBeGreaterThan(0)
    for (const target of targets) {
      const cfg = target.config as { ctaUrl: string; replyTo?: string }
      expect(cfg.ctaUrl).toContain('/admin/inbox')
      expect(cfg.replyTo).toBeUndefined()
    }
  })
})

// ============================================================================
// shared (ticket.subscriber_added with reason 'participant')
// ============================================================================

function sharedEvent(overrides: Record<string, unknown> = {}): EventData {
  return {
    id: 'evt-sh',
    type: 'ticket.subscriber_added',
    timestamp: '2026-01-01T00:00:00Z',
    actor: { type: 'user', principalId: 'principal_requester', displayName: 'Rita' },
    data: {
      ticket: repliedTicketRef,
      title: 'Cannot log in',
      subscriberPrincipalId: 'principal_colleague',
      reason: 'participant',
      ...overrides,
    },
  } as EventData
}

describe('getTicketSharedEmailTargets', () => {
  it('tells the person a ticket was shared with, in the customer view', async () => {
    queueSelect([{ id: 'principal_colleague', type: 'user', role: 'user' }]) // a customer
    queueSelect([{ id: 'principal_colleague', email: 'col@example.com', contactEmail: null }])
    queueSelect([{ conversationId: 'conversation_1' }]) // the pair (CTA target)
    const targets = await getTicketSharedEmailTargets(sharedEvent(), context)
    expect(targets).toHaveLength(1)
    expect(targets[0].target).toMatchObject({ email: 'col@example.com' })
    expect(targets[0].config).toMatchObject({
      kind: 'shared',
      audience: 'participant',
      authorName: 'Rita',
      ctaUrl: 'https://p/support/conversation_1',
    })
  })

  it("reads the sharer's name from their principal, as the relayed event carries none", async () => {
    queueSelect([{ id: 'principal_colleague', type: 'user', role: 'user' }])
    queueSelect([{ id: 'principal_colleague', email: 'col@example.com', contactEmail: null }])
    queueSelect([{ conversationId: 'conversation_1' }])
    queueSelect([{ displayName: 'Rita' }]) // the sharer's principal
    const relayed = sharedEvent()
    relayed.actor = { type: 'user', principalId: 'principal_requester' }
    const [target] = await getTicketSharedEmailTargets(relayed, context)
    expect(target.config).toMatchObject({ authorName: 'Rita' })
  })

  it("leaves a service actor's share unnamed, so the email names the team", async () => {
    queueSelect([{ id: 'principal_colleague', type: 'user', role: 'user' }])
    queueSelect([{ id: 'principal_colleague', email: 'col@example.com', contactEmail: null }])
    queueSelect([{ conversationId: 'conversation_1' }])
    const byKey = sharedEvent()
    byKey.actor = { type: 'service', principalId: 'principal_key' }
    const [target] = await getTicketSharedEmailTargets(byKey, context)
    expect(target.config).toMatchObject({ authorName: undefined })
  })

  it('sends nothing for a watch that is not a share, or to a teammate', async () => {
    expect(await getTicketSharedEmailTargets(sharedEvent({ reason: 'manual' }), context)).toEqual(
      []
    )
    queueSelect([{ id: 'principal_colleague', type: 'user', role: 'member' }]) // a teammate
    expect(await getTicketSharedEmailTargets(sharedEvent(), context)).toEqual([])
  })

  it('sends at most once a day per ticket and person', async () => {
    incrementBucket.mockResolvedValue({ count: 2 })
    queueSelect([{ id: 'principal_colleague', type: 'user', role: 'user' }])
    queueSelect([{ id: 'principal_colleague', email: 'col@example.com', contactEmail: null }])
    expect(await getTicketSharedEmailTargets(sharedEvent(), context)).toEqual([])
  })
})
