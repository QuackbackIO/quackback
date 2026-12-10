/**
 * Target resolution for the watcher bells: getTicketRepliedTargets (all
 * watchers minus actor), getTicketNoteAddedTargets (agent watchers only —
 * the service's role-joined query keeps requester-watchers out structurally),
 * and getTicketStatusChangedTargets' requester ∪ watchers union. The
 * mute-precedence rule (a ticket-level mute wins regardless of the matrix)
 * is pinned here at the source: muted watchers never leave the service, so
 * they never reach the preference pass at all.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { EventData } from '../types'
import { mentionDirectivesToText } from '@/lib/server/markdown-tiptap'

// --- db: the pair lookup (pairConversationId) resolves the converged
// Messages deep link; every select here returns the pair row. ---
// The principal read (which recipients are customers) answers from
// `principalRows`: the requester is a customer, everyone else a teammate.
const principalRows = vi.hoisted(() => ({
  rows: [{ id: 'principal_requester', type: 'user', role: 'user' }] as Array<{
    id: string
    type: string
    role: string
  }>,
}))
// The note-added target reads the stored note from the same row.
let storedNote: { content: string; contentJson: unknown } = {
  content: 'Repro confirmed on staging.',
  contentJson: null,
}
vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: {
    select: (columns?: Record<string, unknown>) => {
      const chain: Record<string, unknown> = {}
      for (const m of ['from', 'innerJoin', 'leftJoin', 'where', 'limit', 'orderBy']) {
        chain[m] = () => chain
      }
      const rows =
        columns && 'role' in columns
          ? principalRows.rows
          : [{ conversationId: 'conversation_1', ...storedNote }]
      chain.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
        Promise.resolve(rows).then(res, rej)
      return chain
    },
  },
}))

const getStageLabels = vi.fn<() => Promise<Record<string, string>>>()
vi.mock('@/lib/server/domains/settings/settings.tickets', () => ({
  getStageLabels: () => getStageLabels(),
}))

const getTicketNotifiableWatchers = vi.fn<() => Promise<string[]>>()
const getTicketAgentWatchersForEvent = vi.fn<() => Promise<string[]>>()
// The author as the requester's thread names it, which runs over real rows in
// domains/tickets/__tests__/personal-key-author.db.test.ts. Default: the
// event's name.
const replyAuthorNameForRequester =
  vi.fn<(messageId: unknown, fallback: string | null) => Promise<string | undefined>>()
vi.mock('@/lib/server/domains/tickets/ticket-reply-email', () => ({
  replyAuthorNameForRequester: (messageId: unknown, fallback: string | null) =>
    replyAuthorNameForRequester(messageId, fallback),
}))
vi.mock('@/lib/server/domains/tickets/ticket-subscription.service', () => ({
  getTicketNotifiableWatchers: () => getTicketNotifiableWatchers(),
  getTicketAgentWatchersForEvent: () => getTicketAgentWatchersForEvent(),
}))

const {
  getTicketRepliedTargets,
  getTicketNoteAddedTargets,
  getTicketStatusChangedTargets,
  getTicketExternalStatusChangedTargets,
} = await import('../targets')

beforeEach(() => {
  storedNote = { content: 'Repro confirmed on staging.', contentJson: null }
  replyAuthorNameForRequester
    .mockReset()
    .mockImplementation(async (_id, fallback) => fallback ?? undefined)
  getStageLabels.mockReset()
  getStageLabels.mockResolvedValue({ received: 'Received', resolved: 'Resolved' })
  getTicketNotifiableWatchers.mockReset()
  getTicketNotifiableWatchers.mockResolvedValue([])
  getTicketAgentWatchersForEvent.mockReset()
  getTicketAgentWatchersForEvent.mockResolvedValue([])
})

const ticketRef = {
  id: 'ticket_1',
  number: 1,
  type: 'customer' as const,
  priority: 'none' as const,
}

function repliedEvent(overrides: Partial<Record<string, unknown>> = {}): EventData {
  return {
    id: 'evt-1',
    type: 'ticket.replied',
    timestamp: '2026-01-01T00:00:00Z',
    actor: { type: 'user', principalId: 'principal_actor' },
    data: {
      ticket: ticketRef,
      messageId: 'conversation_message_1',
      content: 'Thanks for the repro — fix is queued.',
      attachments: null,
      senderType: 'agent',
      title: 'Cannot log in',
      authorName: 'Sarah',
      requesterPrincipalId: 'principal_requester',
      ...overrides,
    },
  } as EventData
}

function noteEvent(overrides: Partial<Record<string, unknown>> = {}): EventData {
  return {
    id: 'evt-2',
    type: 'ticket.note_added',
    timestamp: '2026-01-01T00:00:00Z',
    actor: { type: 'user', principalId: 'principal_actor' },
    data: {
      ticket: ticketRef,
      messageId: 'conversation_message_2',
      content: 'Repro confirmed on staging.',
      attachments: null,
      senderType: 'agent',
      title: 'Cannot log in',
      authorName: 'Marco',
      ...overrides,
    },
  } as EventData
}

function statusEvent(overrides: Partial<Record<string, unknown>> = {}): EventData {
  return {
    id: 'evt-3',
    type: 'ticket.status_changed',
    timestamp: '2026-01-01T00:00:00Z',
    actor: { type: 'user', principalId: 'principal_actor' },
    data: {
      ticket: ticketRef,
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

function externalStatusEvent(overrides: Partial<Record<string, unknown>> = {}): EventData {
  return {
    id: 'evt-4',
    type: 'ticket.external_status_changed',
    timestamp: '2026-01-01T00:00:00Z',
    actor: { type: 'service', principalId: 'principal_integration' },
    data: {
      ticket: ticketRef,
      title: 'Cannot log in',
      integrationType: 'github',
      externalDisplayId: 'acme/app#412',
      externalUrl: 'https://github.com/acme/app/issues/412',
      externalStatus: 'Closed',
      transition: 'closed',
      ...overrides,
    },
  } as EventData
}

describe('getTicketExternalStatusChangedTargets', () => {
  it('resolves AGENT watchers only, with the link reference in config', async () => {
    getTicketAgentWatchersForEvent.mockResolvedValue(['principal_agent_1', 'principal_agent_2'])
    const target = await getTicketExternalStatusChangedTargets(externalStatusEvent())
    expect(getTicketNotifiableWatchers).not.toHaveBeenCalled()
    expect(target).toEqual({
      type: 'notification',
      target: { principalIds: ['principal_agent_1', 'principal_agent_2'] },
      config: {
        ticketId: 'ticket_1',
        title: 'Cannot log in',
        integrationType: 'github',
        reference: 'acme/app#412',
        url: 'https://github.com/acme/app/issues/412',
        externalStatus: 'Closed',
        transition: 'closed',
      },
    })
  })

  it('returns null when no agent watches the ticket', async () => {
    getTicketAgentWatchersForEvent.mockResolvedValue([])
    expect(await getTicketExternalStatusChangedTargets(externalStatusEvent())).toBeNull()
  })

  it('excludes the integration service principal if it somehow watches', async () => {
    getTicketAgentWatchersForEvent.mockResolvedValue(['principal_integration', 'principal_agent_1'])
    const target = await getTicketExternalStatusChangedTargets(externalStatusEvent())
    expect(target?.target).toEqual({ principalIds: ['principal_agent_1'] })
  })
})

describe('getTicketRepliedTargets', () => {
  it('resolves all watchers minus the actor into one target with preview config', async () => {
    getTicketNotifiableWatchers.mockResolvedValue([
      'principal_requester',
      'principal_agent_1',
      'principal_actor',
    ])
    const target = await getTicketRepliedTargets(repliedEvent())
    expect(target).toEqual({
      type: 'notification',
      target: { principalIds: ['principal_requester', 'principal_agent_1'] },
      config: {
        ticketId: 'ticket_1',
        conversationId: 'conversation_1',
        title: 'Cannot log in',
        authorName: 'Sarah',
        preview: 'Thanks for the repro — fix is queued.',
        requesterPrincipalId: 'principal_requester',
        // The customers among the recipients open the portal thread.
        portalPrincipalIds: ['principal_requester'],
      },
    })
  })

  it("names the author on the requester's row as their thread does", async () => {
    getTicketNotifiableWatchers.mockResolvedValue(['principal_requester', 'principal_agent_1'])
    replyAuthorNameForRequester.mockResolvedValueOnce('Acme Support')
    const target = await getTicketRepliedTargets(repliedEvent({ authorName: 'ops-bot' }))
    expect(target?.config).toMatchObject({
      authorName: 'ops-bot',
      requesterAuthorName: 'Acme Support',
    })
  })

  it('a requester reply (visitor sender) bells the remaining watchers, actor excluded', async () => {
    getTicketNotifiableWatchers.mockResolvedValue(['principal_requester', 'principal_agent_1'])
    const target = await getTicketRepliedTargets(
      repliedEvent({ senderType: 'visitor', authorName: null })
    )
    // The requester is the actor here.
    const event = repliedEvent({ senderType: 'visitor', authorName: null })
    ;(event as { actor: { principalId: string } }).actor.principalId = 'principal_requester'
    const actorExcluded = await getTicketRepliedTargets(event)
    expect(actorExcluded?.target).toEqual({ principalIds: ['principal_agent_1'] })
    expect(actorExcluded?.config).toMatchObject({ authorName: 'The requester' })
    expect(target?.target).toEqual({
      principalIds: ['principal_requester', 'principal_agent_1'],
    })
  })

  it('shows a mention in a reply as @Label, never the directive or its principal id', async () => {
    getTicketNotifiableWatchers.mockResolvedValue(['principal_requester'])
    const target = await getTicketRepliedTargets(
      repliedEvent({ content: `Reply [@ id="${ID}" label="Quinn Johnson"]  thanks` })
    )
    expect((target?.config as { preview: string }).preview).toBe('Reply @Quinn Johnson  thanks')
  })

  it('cuts the preview after reading mentions, so a long reply never ends in half a directive', async () => {
    getTicketNotifiableWatchers.mockResolvedValue(['principal_requester'])
    const target = await getTicketRepliedTargets(
      repliedEvent({ content: `${'x'.repeat(130)} [@ id="${ID}" label="Quinn Johnson"]` })
    )
    const preview = (target?.config as { preview: string }).preview
    expect(preview).not.toContain('principal_')
    expect(preview).not.toContain('[@')
  })

  it.each([
    ['Sam [@ Ops', 'Sam [@ Ops'],
    ['A [@ id="x', 'A [@ id="x'],
    ['of 601 characters holding a quote', `${'a'.repeat(300)}"${'b'.repeat(300)}`],
  ])('keeps the principal id out of the reply preview for the name %s', async (_name, label) => {
    getTicketNotifiableWatchers.mockResolvedValue(['principal_requester'])
    const target = await getTicketRepliedTargets(
      repliedEvent({ content: `Reply [@ id="${ID}" label="${label}"] thanks` })
    )
    const preview = (target?.config as { preview: string }).preview
    expect(preview).toMatch(/^Reply @/)
    expect(preview).not.toContain('principal_')
    expect(preview).not.toContain('[@ id="')
  })

  it('returns null with no watchers (mute precedence: muted watchers never leave the service)', async () => {
    expect(await getTicketRepliedTargets(repliedEvent())).toBeNull()
  })

  it('returns null for a non-replied event', async () => {
    expect(await getTicketRepliedTargets(statusEvent())).toBeNull()
  })
})

const ID = 'principal_01m98exay6e8h9qgfsgckp2crm'

describe('mentionDirectivesToText', () => {
  it.each([
    ['plain', `Hi [@ id="${ID}" label="Quinn Rodriguez"] bye`, 'Hi @Quinn Rodriguez bye'],
    ['quoted label', `Hi [@ id="${ID}" label="Ann "Bee" Cee"] bye`, 'Hi @Ann "Bee" Cee bye'],
    ['label that looks like an attribute', `[@ id="${ID}" label="x" label="y""]`, '@x" label="y"'],
    ['no label', `Hi [@ id="${ID}"] bye`, 'Hi @someone bye'],
    ['empty label', `Hi [@ id="${ID}" label=""] bye`, 'Hi @someone bye'],
    ['extra attribute', `[@ id="${ID}" label="L" char="#"]`, '@L'],
    ['no label, extra attribute', `[@ id="${ID}" char="#"]`, '@someone'],
    ['bracket in label', `[@ id="${ID}" label="A]B"]`, '@A]B'],
    ['two mentions', `[@ id="a" label="One"] and [@ id="b" label="Two"]`, '@One and @Two'],
  ])('%s never keeps the principal id', (_name, input, expected) => {
    const out = mentionDirectivesToText(input)
    expect(out).toBe(expected)
    expect(out).not.toContain('principal_')
    expect(out).not.toContain('[@')
  })

  it.each([
    // A typed, unterminated directive before a real mention.
    [
      'unterminated directive first',
      `Probe \\[@ id="x" label="foo and [@ id="${ID}" label="Quinn"] thanks`,
    ],
    // A display name that is itself a directive.
    ['directive as the label', `Hi [@ id="${ID}" label="[@ id="principal_inner"]"] bye`],
  ])('%s keeps neither principal id', (_name, input) => {
    const out = mentionDirectivesToText(input)
    expect(out).not.toContain('principal_')
    expect(out).toContain('@')
  })

  // A display name is any 2 to 100 characters, and SSO or imported names can be
  // longer: whatever the name holds, the principal id never comes through.
  it.each([
    ['a name holding an opening bracket and @', 'Sam [@ Ops', 'Hi @Sam [@ Ops bye'],
    ['a name holding a whole opening', 'A [@ id="x', 'Hi @A @someone bye'],
  ])('%s keeps no principal id', (_name, label, expected) => {
    const out = mentionDirectivesToText(`Hi [@ id="${ID}" label="${label}"] bye`)
    expect(out).toBe(expected)
    expect(out).not.toContain('principal_')
    expect(out).not.toContain('[@ id="')
  })

  it('keeps no principal id for a name over 512 characters holding a quote', () => {
    const label = `${'a'.repeat(300)}"${'b'.repeat(300)}`
    const out = mentionDirectivesToText(`Hi [@ id="${ID}" label="${label}"] bye`)
    expect(out).toBe(`Hi @${label}"] bye`)
    expect(out).not.toContain('principal_')
    expect(out).not.toContain('[@')
  })

  // Inbound email bodies are stored uncapped, and the helper runs on them for
  // previews, quotes and webhooks: crafted markup must not cost seconds.
  it.each([
    ['repeated openings', '[@ id="x" label="'.repeat(12_000)],
    ['an opening, then a quote and attribute run', `[@ id="x" label="${'" a="'.repeat(40_000)}`],
    ['openings with attribute chains', `[@ id="x" label="a${' b=""'.repeat(10)}`.repeat(3_000)],
    ['bare openings', '[@ id="'.repeat(60_000)],
    ['an opening with no closing quote', `[@ id="${'x'.repeat(400_000)}`],
    ['names holding openings', `[@ id="p" label="Sam [@ Ops`.repeat(15_000)],
  ])('stays fast on 200k to 400k characters of %s', (_name, input) => {
    const started = performance.now()
    mentionDirectivesToText(input)
    expect(performance.now() - started).toBeLessThan(500)
  })
})

describe('getTicketNoteAddedTargets', () => {
  it('resolves agent watchers minus the actor; requester-watchers never appear (role-joined query)', async () => {
    getTicketAgentWatchersForEvent.mockResolvedValue(['principal_agent_1', 'principal_actor'])
    const target = await getTicketNoteAddedTargets(noteEvent())
    expect(target).toEqual({
      type: 'notification',
      target: { principalIds: ['principal_agent_1'] },
      config: {
        ticketId: 'ticket_1',
        title: 'Cannot log in',
        authorName: 'Marco',
        preview: 'Repro confirmed on staging.',
      },
    })
    // The all-watchers lookup is never consulted — the agent-only query is the source.
    expect(getTicketNotifiableWatchers).not.toHaveBeenCalled()
  })

  it('shows a mention in the note as @Label, never the markdown directive or its principal id', async () => {
    getTicketAgentWatchersForEvent.mockResolvedValue(['principal_agent_1'])
    storedNote = {
      content: 'Heads up [@ id="principal_mate" label="Casey Mate"] please look',
      contentJson: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'Heads up ' },
              { type: 'mention', attrs: { id: 'principal_mate', label: 'Casey Mate' } },
              { type: 'text', text: ' please look' },
            ],
          },
        ],
      },
    }
    const target = await getTicketNoteAddedTargets(noteEvent({ content: storedNote.content }))
    expect((target?.config as { preview: string }).preview).toBe('Heads up @Casey Mate please look')
  })

  it.each([
    [
      'a directive stored as plain text in the doc',
      {
        content: `Hi [@ id="${ID}" label="Q R"] x`,
        contentJson: {
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              content: [{ type: 'text', text: `Hi [@ id="${ID}" label="Q R"] x` }],
            },
          ],
        },
      },
    ],
    [
      'a directive in content with no doc',
      { content: `Hi [@ id="${ID}" label="Q R"] x`, contentJson: null },
    ],
    [
      'a mention node with an empty label',
      {
        content: 'Hi',
        contentJson: {
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              content: [
                { type: 'text', text: 'Hi ' },
                { type: 'mention', attrs: { id: ID, label: '' } },
              ],
            },
          ],
        },
      },
    ],
  ])('never shows a principal id for %s', async (_name, row) => {
    getTicketAgentWatchersForEvent.mockResolvedValue(['principal_agent_1'])
    storedNote = row
    const target = await getTicketNoteAddedTargets(noteEvent({ content: row.content }))
    const preview = (target?.config as { preview: string }).preview
    expect(preview).not.toContain('principal_')
    expect(preview).not.toContain('[@')
    expect(preview).toMatch(/^Hi @/)
  })

  it.each([
    ['Sam [@ Ops', 'Sam [@ Ops'],
    ['A [@ id="x', 'A [@ id="x'],
    ['of 601 characters holding a quote', `${'a'.repeat(300)}"${'b'.repeat(300)}`],
  ])('keeps the principal id out of the note preview for the name %s', async (_name, label) => {
    getTicketAgentWatchersForEvent.mockResolvedValue(['principal_agent_1'])
    storedNote = { content: `Hi [@ id="${ID}" label="${label}"] x`, contentJson: null }
    const target = await getTicketNoteAddedTargets(noteEvent({ content: storedNote.content }))
    const preview = (target?.config as { preview: string }).preview
    expect(preview).toMatch(/^Hi @/)
    expect(preview).not.toContain('principal_')
    expect(preview).not.toContain('[@ id="')
  })

  it('returns null when no agent watches (a requester-only watcher set stays silent)', async () => {
    getTicketAgentWatchersForEvent.mockResolvedValue([])
    expect(await getTicketNoteAddedTargets(noteEvent())).toBeNull()
  })

  it('returns null for a non-note event', async () => {
    expect(await getTicketNoteAddedTargets(repliedEvent())).toBeNull()
  })
})

describe('getTicketStatusChangedTargets (watchers union)', () => {
  it('unions requester and watchers minus the actor into ONE target', async () => {
    getTicketNotifiableWatchers.mockResolvedValue([
      'principal_requester',
      'principal_agent_1',
      'principal_actor',
    ])
    const target = await getTicketStatusChangedTargets(statusEvent())
    const principalIds = (target?.target as { principalIds: string[] }).principalIds
    expect(principalIds).toHaveLength(2)
    expect(principalIds).toEqual(
      expect.arrayContaining(['principal_requester', 'principal_agent_1'])
    )
    expect(target?.config).toMatchObject({
      stageLabel: 'Resolved',
      requesterPrincipalId: 'principal_requester',
    })
  })

  it('a requester-less ticket with watchers still resolves (back-office parity)', async () => {
    getTicketNotifiableWatchers.mockResolvedValue(['principal_agent_1'])
    const target = await getTicketStatusChangedTargets(statusEvent({ requesterPrincipalId: null }))
    expect(target?.target).toEqual({ principalIds: ['principal_agent_1'] })
    expect(target?.config).toMatchObject({ requesterPrincipalId: null })
  })

  it('B22: a null-stage crossing INTO CLOSED fires for watchers with the generic Closed label', async () => {
    getTicketNotifiableWatchers.mockResolvedValue(['principal_agent_1'])
    const target = await getTicketStatusChangedTargets(statusEvent({ stage: null }))
    expect(target?.target).toEqual({ principalIds: ['principal_agent_1'] })
    expect(target?.config).toMatchObject({ stageLabel: 'Closed', closedGeneric: true })
  })

  it('a null-stage move that is not a closed crossing, and same-stage moves, stay silent regardless of watchers', async () => {
    getTicketNotifiableWatchers.mockResolvedValue(['principal_agent_1'])
    expect(
      await getTicketStatusChangedTargets(
        statusEvent({ stage: null, newStatus: 'open', previousStatus: 'pending' })
      )
    ).toBeNull()
    expect(
      await getTicketStatusChangedTargets(
        statusEvent({ stage: 'received', previousStage: 'received', newStatus: 'open' })
      )
    ).toBeNull()
  })
})
