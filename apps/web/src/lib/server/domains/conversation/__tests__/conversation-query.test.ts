/**
 * Pure DTO mappers + the small batch loader in conversation.query. Covers the
 * normalization/defaulting branches (attachments → [], visitorEmail → null,
 * csatRating null-coalesce, ISO timestamps, null read-watermarks,
 * displayName/avatarUrl null-coalesce) and the loader's dedupe / empty-input /
 * map-building behavior against a thenable db-chain mock. The big
 * listConversationsForAgent SQL builder is intentionally not exercised here.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  ConversationId,
  ConversationMessageId,
  PrincipalId,
  SegmentId,
  CompanyId,
} from '@quackback/ids'
import type { Conversation, ConversationMessage } from '@/lib/server/db'
import type { ConversationAuthorDTO } from '@/lib/shared/conversation/types'

// Drives what the terminal db-chain promise resolves to per test.
let principalRows: Array<{
  id: PrincipalId
  displayName: string | null
  avatarUrl: string | null
  accountName?: string | null
}> = []
// Records the argument handed to inArray so we can assert dedupe behavior.
const inArrayCalls: unknown[][] = []

vi.mock('@/lib/server/db', () => {
  // Thenable chain: every builder method returns the same chain, and the chain
  // itself resolves (via .then) to the row set the active query expects. We
  // pick principal rows off the table passed to .from().
  function makeChain() {
    let kind: 'principal' | 'unknown' = 'unknown'
    const chain: Record<string, unknown> = {}
    const passthrough = () => chain
    chain.select = passthrough
    chain.from = (t: { __name?: string }) => {
      kind = t?.__name === 'principal' ? 'principal' : 'unknown'
      return chain
    }
    chain.$dynamic = passthrough
    chain.innerJoin = passthrough
    chain.leftJoin = passthrough
    chain.where = passthrough
    chain.orderBy = passthrough
    chain.limit = passthrough
    chain.then = (resolve: (rows: unknown[]) => unknown) =>
      resolve(kind === 'principal' ? principalRows : [])
    return chain
  }

  return {
    db: {
      select: () => makeChain(),
      selectDistinct: () => makeChain(),
    },
    // Tables — only __name matters for routing the chain.
    principal: { __name: 'principal' },
    user: { __name: 'user', id: 'id', image: 'image', imageKey: 'image_key' },
    conversations: { __name: 'conversations' },
    conversationMessages: { __name: 'conversation_messages' },
    conversationMessageMentions: { __name: 'conversation_message_mentions' },
    conversationMessageReactions: {
      __name: 'conversation_message_reactions',
      conversationMessageId: 'conversation_message_id',
      emoji: 'emoji',
      principalId: 'principal_id',
    },
    conversationMessageFlags: {
      __name: 'conversation_message_flags',
      conversationMessageId: 'conversation_message_id',
      principalId: 'principal_id',
      flaggedAt: 'flagged_at',
    },
    userSegments: { __name: 'user_segments' },
    segments: { __name: 'segments' },
    // SQL helpers — no-op stubs; inArray records its second arg for assertions.
    eq: vi.fn(),
    and: vi.fn(),
    or: vi.fn(),
    ne: vi.fn(),
    lt: vi.fn(),
    gt: vi.fn(),
    isNull: vi.fn(),
    isNotNull: vi.fn(),
    desc: vi.fn(),
    asc: vi.fn(),
    sql: vi.fn(),
    inArray: vi.fn((_col: unknown, values: unknown[]) => {
      inArrayCalls.push(values)
      return {}
    }),
  }
})

// The Mentions view's SQL lives in its own module, run for real in
// inbox-mentions.db.test.ts; here only the wiring is checked.
const noteMentions = vi.hoisted(() => ({
  conversationsMentioningSql: vi.fn((..._args: unknown[]) => ({})),
  conversationMentionTimesSql: vi.fn((..._args: unknown[]) => ({})),
  mentionTimesJoinOn: vi.fn((..._args: unknown[]) => ({})),
  afterMentionCursorSql: vi.fn((..._args: unknown[]) => ({})),
  mentionTimeMicrosSql: {},
}))
vi.mock('@/lib/server/messages/note-mentions', () => noteMentions)

// The owner rule's SQL is exercised against Postgres in
// removed-teammate-ownership.db.test.ts; here it only records the call.
vi.mock('@/lib/server/policy/current-owner', () => ({
  hasNoCurrentOwnerJoinedSql: vi.fn(() => ({})),
  currentOwnerJoinedSql: vi.fn((column: unknown) => column),
  currentOwnerPrincipal: () => ({ __name: 'current_owner' }),
  joinCurrentOwner: vi.fn(() => ({})),
  removedTeammateIds: vi.fn(async () => new Set()),
}))

import {
  toMessageDTO,
  toConversationDTO,
  authorFromInput,
  fallbackAuthor,
  loadAuthors,
  resolveAuthor,
  resolveAuthorAudiences,
  listConversationsForAgent,
  resolveVisitorConversation,
  enrichMessagesForAgent,
  sortDescriptorFor,
  slaDueAtFor,
  slaDtoFor,
  translationStateFrom,
} from '../conversation.query'
import { isNull, isNotNull, eq, ne } from '@/lib/server/db'
import { hasNoCurrentOwnerJoinedSql } from '@/lib/server/policy/current-owner'
import type { Actor } from '@/lib/server/policy/types'

// The RBAC wiring (UNIFIED-INBOX-SPEC.md §6) ANDs conversationFilter(actor)
// into every call; a service actor short-circuits to `sql\`true\`` with no
// extra eq/isNull/inArray calls, so every pre-existing assertion in this file
// (which count those mocks) stays valid unchanged.
const serviceActor: Actor = {
  principalId: null,
  role: null,
  principalType: 'service',
  segmentIds: new Set(),
}

const visitorId = 'principal_visitor' as PrincipalId
const agentId = 'principal_agent' as PrincipalId
const conversationId = 'conversation_1' as ConversationId
const messageId = 'conversation_msg_1' as ConversationMessageId

const visitorAuthor: ConversationAuthorDTO = {
  principalId: visitorId,
  displayName: 'Jane',
  avatarUrl: null,
}

function makeMessage(extra: Partial<ConversationMessage> = {}): ConversationMessage {
  return {
    id: messageId,
    conversationId,
    principalId: visitorId,
    senderType: 'visitor',
    content: 'hello',
    createdAt: new Date('2026-01-02T03:04:05.000Z'),
    attachments: null,
    isInternal: false,
    deletedAt: null,
    ...extra,
  } as unknown as ConversationMessage
}

function makeConversation(extra: Partial<Conversation> = {}): Conversation {
  return {
    id: conversationId,
    visitorPrincipalId: visitorId,
    assignedAgentPrincipalId: null,
    status: 'open',
    subject: null,
    lastMessagePreview: 'hi there',
    lastMessageAt: new Date('2026-01-03T10:00:00.000Z'),
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    visitorLastReadAt: null,
    agentLastReadAt: null,
    csatRating: null,
    visitorEmail: null,
    ...extra,
  } as unknown as Conversation
}

beforeEach(() => {
  principalRows = []
  inArrayCalls.length = 0
  vi.clearAllMocks()
})

describe('toMessageDTO', () => {
  it('defaults null attachments to an empty array and ISO-stringifies createdAt', () => {
    const dto = toMessageDTO(makeMessage({ attachments: null }), visitorAuthor)
    expect(dto.attachments).toEqual([])
    expect(dto.createdAt).toBe('2026-01-02T03:04:05.000Z')
    expect(dto.author).toBe(visitorAuthor)
    expect(dto.isInternal).toBe(false)
  })

  it('passes attachments and isInternal through when present', () => {
    const attachments = [
      { url: 'https://x/a.png', name: 'a.png', contentType: 'image/png', size: 10 },
    ]
    const dto = toMessageDTO(
      makeMessage({ attachments, isInternal: true, senderType: 'agent' }),
      visitorAuthor
    )
    expect(dto.attachments).toEqual(attachments)
    expect(dto.isInternal).toBe(true)
    expect(dto.senderType).toBe('agent')
  })

  it('carries a note rich doc through as contentJson, defaulting null for plain messages', () => {
    const doc = { type: 'doc', content: [{ type: 'paragraph' }] }
    const noteDto = toMessageDTO(
      makeMessage({ isInternal: true, senderType: 'agent', contentJson: doc }),
      visitorAuthor
    )
    expect(noteDto.contentJson).toEqual(doc)
    // A plain visitor/agent message has no rich doc.
    const plainDto = toMessageDTO(makeMessage({ contentJson: null }), visitorAuthor)
    expect(plainDto.contentJson).toBeNull()
  })

  // LEAK GUARD (load-bearing): the shared mapper must NEVER carry the agent-only
  // reaction/flag fields. Those are added exclusively by enrichMessagesForAgent,
  // so every visitor path (which uses toMessageDTO) is clean by construction.
  // If this breaks, agent reactions/flags can leak to the visitor's widget.
  it('never carries the agent-only reactions / flaggedAt fields', () => {
    const dto = toMessageDTO(makeMessage({}), visitorAuthor)
    expect(dto).not.toHaveProperty('reactions')
    expect(dto).not.toHaveProperty('flaggedAt')
  })

  it('maps channelDelivery from metadata and defaults to null', () => {
    const pending = {
      status: 'pending' as const,
      channel: 'github' as const,
      at: '2026-08-29T12:00:00.000Z',
    }
    const dto = toMessageDTO(makeMessage({ metadata: { channelDelivery: pending } }), visitorAuthor)
    expect(dto.channelDelivery).toEqual(pending)
    expect(toMessageDTO(makeMessage({ metadata: null }), visitorAuthor).channelDelivery).toBeNull()
  })

  it('treats a stored GitHub comment id on an agent reply as already sent', () => {
    const dto = toMessageDTO(
      makeMessage({
        senderType: 'agent',
        metadata: { source: 'github', githubCommentId: '5462483061' },
      }),
      visitorAuthor
    )
    expect(dto.channelDelivery).toEqual({
      status: 'sent',
      channel: 'github',
      at: '2026-01-02T03:04:05.000Z',
      externalId: '5462483061',
    })
  })
})

describe('enrichMessagesForAgent', () => {
  // The agent-only postSuggestion is threaded in-memory (built by listMessages
  // from rows it already loaded). enrichMessagesForAgent must read it straight
  // off the provided map — there is no second metadata SELECT to re-read it.
  it('surfaces postSuggestion from the in-memory map without a second metadata query', async () => {
    const noteId = 'note_1' as ConversationMessageId
    const note = toMessageDTO(
      makeMessage({ id: noteId, isInternal: true, senderType: 'agent' }),
      null
    )
    const suggestion = { boardId: 'board_1', title: 'Dark mode', content: 'wants a night theme' }
    const [enriched] = await enrichMessagesForAgent(
      [note],
      agentId,
      new Map([[noteId, suggestion]])
    )
    expect(enriched.postSuggestion).toEqual(suggestion)
    // Reactions/flags resolve empty against the chain mock; the suggestion rode
    // in on the provided map, so no extra query was issued to attach it.
    expect(enriched.reactions).toEqual([])
    expect(enriched.flaggedAt).toBeNull()
  })

  it('leaves postSuggestion null for messages absent from the map', async () => {
    const plain = toMessageDTO(makeMessage({}), null)
    const [enriched] = await enrichMessagesForAgent([plain], agentId, new Map())
    expect(enriched.postSuggestion).toBeNull()
  })
})

describe('toConversationDTO', () => {
  it('defaults visitorEmail to null when omitted, and null-coalesces csatRating + read watermarks', () => {
    const dto = toConversationDTO(makeConversation(), visitorAuthor, null, 3)
    expect(dto.visitorEmail).toBeNull()
    expect(dto.assignedAgent).toBeNull()
    expect(dto.csatRating).toBeNull()
    expect(dto.visitorLastReadAt).toBeNull()
    expect(dto.agentLastReadAt).toBeNull()
    expect(dto.unreadCount).toBe(3)
    expect(dto.lastMessageAt).toBe('2026-01-03T10:00:00.000Z')
    expect(dto.createdAt).toBe('2026-01-01T00:00:00.000Z')
  })

  it('passes visitorEmail through when provided', () => {
    const agent: ConversationAuthorDTO = {
      principalId: agentId,
      displayName: 'Ann',
      avatarUrl: null,
    }
    const dto = toConversationDTO(
      makeConversation({ csatRating: 5 }),
      visitorAuthor,
      agent,
      0,
      'visitor@example.com'
    )
    expect(dto.visitorEmail).toBe('visitor@example.com')
    expect(dto.assignedAgent).toBe(agent)
    expect(dto.csatRating).toBe(5)
  })

  it('ISO-stringifies the read watermarks when they are dates', () => {
    const dto = toConversationDTO(
      makeConversation({
        visitorLastReadAt: new Date('2026-02-01T00:00:00.000Z'),
        agentLastReadAt: new Date('2026-02-02T00:00:00.000Z'),
      }),
      visitorAuthor,
      null,
      0
    )
    expect(dto.visitorLastReadAt).toBe('2026-02-01T00:00:00.000Z')
    expect(dto.agentLastReadAt).toBe('2026-02-02T00:00:00.000Z')
  })

  it('defaults translation to null when omitted (visitor-facing calls never pass it)', () => {
    const dto = toConversationDTO(makeConversation(), visitorAuthor, null, 0)
    expect(dto.translation).toBeNull()
  })

  it('passes the translation state through when the caller supplies it (agent-facing)', () => {
    const state = translationStateFrom(
      makeConversation({ translationEnabled: true, detectedCustomerLanguage: 'fr' }),
      null
    )
    const dto = toConversationDTO(
      makeConversation(),
      visitorAuthor,
      null,
      0,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      state
    )
    expect(dto.translation).toEqual(state)
  })
})

describe('translationStateFrom', () => {
  it('projects the conversation row into the DTO shape', () => {
    const dto = translationStateFrom(
      makeConversation({
        translationEnabled: true,
        detectedCustomerLanguage: 'fr',
        translationDismissedAt: null,
      }),
      null
    )
    expect(dto).toEqual({
      enabled: true,
      detectedCustomerLanguage: 'fr',
      suggestionDismissed: false,
    })
  })

  it('reports suggestionDismissed once a dismissal timestamp is set', () => {
    const dto = translationStateFrom(makeConversation({ translationDismissedAt: new Date() }), null)
    expect(dto.suggestionDismissed).toBe(true)
  })

  it('null-coalesces an undefined translationEnabled / detectedCustomerLanguage', () => {
    // makeConversation casts a partial object, so a row shape from before
    // this migration (missing the new columns) must still degrade cleanly.
    const dto = translationStateFrom({} as Conversation, null)
    expect(dto).toEqual({
      enabled: false,
      detectedCustomerLanguage: null,
      suggestionDismissed: false,
    })
  })
})

describe('authorFromInput', () => {
  it('null-coalesces missing displayName and avatarUrl', () => {
    expect(authorFromInput({ principalId: visitorId })).toEqual({
      principalId: visitorId,
      displayName: null,
      avatarUrl: null,
    })
  })

  it('passes provided displayName and avatarUrl through', () => {
    expect(
      authorFromInput({ principalId: agentId, displayName: 'Ann', avatarUrl: 'https://x/a.png' })
    ).toEqual({
      principalId: agentId,
      displayName: 'Ann',
      avatarUrl: 'https://x/a.png',
    })
  })
})

describe('fallbackAuthor', () => {
  it('returns a null-identity author for the given principal', () => {
    expect(fallbackAuthor(visitorId)).toEqual({
      principalId: visitorId,
      displayName: null,
      avatarUrl: null,
    })
  })
})

describe('loadAuthors', () => {
  it('returns an empty map without querying when all ids are null/undefined', async () => {
    const map = await loadAuthors([null, undefined])
    expect(map.size).toBe(0)
    expect(inArrayCalls).toHaveLength(0)
  })

  it('dedupes ids and builds a principalId → author map, null-coalescing fields', async () => {
    principalRows = [
      { id: visitorId, displayName: 'Jane', avatarUrl: null },
      { id: agentId, displayName: null, avatarUrl: 'https://x/a.png' },
    ]
    const map = await loadAuthors([visitorId, visitorId, agentId, null])
    // Duplicates + nulls collapsed before the IN query.
    expect(inArrayCalls).toHaveLength(1)
    expect(inArrayCalls[0]).toEqual([visitorId, agentId])
    expect(map.get(visitorId)).toEqual({
      principalId: visitorId,
      displayName: 'Jane',
      avatarUrl: null,
    })
    expect(map.get(agentId)).toEqual({
      principalId: agentId,
      displayName: null,
      avatarUrl: 'https://x/a.png',
    })
  })

  it('prefers the account name for support surfaces and leaves the public name otherwise', async () => {
    principalRows = [
      {
        id: visitorId,
        displayName: 'Quiet Otter',
        avatarUrl: null,
        accountName: 'Ada Lovelace',
      },
    ]
    const support = await loadAuthors([visitorId], { preferAccountName: true })
    expect(support.get(visitorId)?.displayName).toBe('Ada Lovelace')

    const publicName = await loadAuthors([visitorId])
    expect(publicName.get(visitorId)?.displayName).toBe('Quiet Otter')
  })
})

describe('resolveAuthorAudiences', () => {
  it('uses account names for live internal notes and suggestion cards', async () => {
    principalRows = [
      { id: agentId, displayName: 'Support Ada', accountName: 'Ada Lovelace', avatarUrl: null },
    ]
    const author = await resolveAuthor({ principalId: agentId, displayName: 'Support Ada' })
    expect(author.displayName).toBe('Ada Lovelace')
  })

  it('uses the stored public name even when the caller supplies an account name', async () => {
    principalRows = [
      { id: agentId, displayName: 'Support Ada', accountName: 'Ada Lovelace', avatarUrl: null },
    ]
    const authors = await resolveAuthorAudiences({
      principalId: agentId,
      displayName: 'Ada Lovelace',
    })
    expect(authors.publicAuthor.displayName).toBe('Support Ada')
    expect(authors.supportAuthor.displayName).toBe('Ada Lovelace')
    expect(inArrayCalls).toEqual([[agentId]])
  })

  it('keeps a caller-provided account name off the public fallback when the principal is missing', async () => {
    const authors = await resolveAuthorAudiences({
      principalId: agentId,
      displayName: 'Ada Lovelace',
    })
    expect(authors.publicAuthor).toEqual(fallbackAuthor(agentId))
    expect(authors.supportAuthor.displayName).toBe('Ada Lovelace')
  })
})

describe('listConversationsForAgent assignee filter', () => {
  // The unassigned queue is the one caller of the no-owner condition here.
  // The empty result short-circuits before any author load, so the call count
  // is unambiguous.
  it('adds a "no current owner" condition for the unassigned queue', async () => {
    await listConversationsForAgent({ unassignedOnly: true }, serviceActor)
    expect(hasNoCurrentOwnerJoinedSql).toHaveBeenCalledTimes(1)
  })

  it('does not constrain the assignee by default', async () => {
    await listConversationsForAgent({}, serviceActor)
    expect(hasNoCurrentOwnerJoinedSql).not.toHaveBeenCalled()
  })

  it('the spam view replaces the spam guard with a closed+spam condition', async () => {
    await listConversationsForAgent({ spamOnly: true }, serviceActor)
    expect(isNull).not.toHaveBeenCalled()
    expect(ne).not.toHaveBeenCalled()
  })
})

describe('listConversationsForAgent segment filter', () => {
  const segmentId = 'segment_eng' as SegmentId

  it('restricts to conversations whose visitor is in the requested segments', async () => {
    await listConversationsForAgent({ segmentIds: [segmentId] }, serviceActor)
    // The membership subquery pins conversations to visitors in these segments;
    // the inner inArray carries the requested segment ids.
    expect(inArrayCalls.some((c) => Array.isArray(c) && c.includes(segmentId))).toBe(true)
  })

  it('does not add the segment condition by default', async () => {
    await listConversationsForAgent({}, serviceActor)
    expect(inArrayCalls).toHaveLength(0)
  })

  it('ignores an empty segmentIds array', async () => {
    await listConversationsForAgent({ segmentIds: [] }, serviceActor)
    expect(inArrayCalls).toHaveLength(0)
  })
})

describe('listConversationsForAgent mentions view', () => {
  beforeEach(() => {
    noteMentions.conversationsMentioningSql.mockClear()
    noteMentions.conversationMentionTimesSql.mockClear()
    noteMentions.afterMentionCursorSql.mockClear()
  })

  it('restricts to conversations whose notes mention the given principal, in the chosen sort', async () => {
    const page = await listConversationsForAgent({ mentionedPrincipalId: agentId }, serviceActor)
    expect(page).toEqual({ conversations: [], hasMore: false, nextCursor: null })
    expect(noteMentions.conversationsMentioningSql).toHaveBeenCalledWith(agentId, serviceActor)
    expect(noteMentions.conversationMentionTimesSql).not.toHaveBeenCalled()
  })

  it('orders by newest mention when asked, through the joined mention times', async () => {
    const afterMention = { id: 'conversation_x' as ConversationId, atMicros: 1 }
    await listConversationsForAgent(
      { mentionedPrincipalId: agentId, mentionOrder: true, afterMention },
      serviceActor
    )
    expect(noteMentions.conversationMentionTimesSql).toHaveBeenCalledWith(agentId, serviceActor)
    // The joined table is the filter too, so the set is not added again.
    expect(noteMentions.conversationsMentioningSql).not.toHaveBeenCalled()
    expect(noteMentions.afterMentionCursorSql.mock.calls[0]?.[1]).toBe(afterMention)
  })

  it('does not add the mentions condition by default', async () => {
    await listConversationsForAgent({}, serviceActor)
    expect(noteMentions.conversationsMentioningSql).not.toHaveBeenCalled()
    expect(noteMentions.conversationMentionTimesSql).not.toHaveBeenCalled()
  })
})

describe('listConversationsForAgent visitor filter', () => {
  it('restricts to the given visitor', async () => {
    await listConversationsForAgent({ visitorPrincipalId: visitorId }, serviceActor)
    expect(vi.mocked(eq).mock.calls.some((c) => c[1] === visitorId)).toBe(true)
  })

  it('does not constrain by visitor by default', async () => {
    await listConversationsForAgent({}, serviceActor)
    expect(vi.mocked(eq).mock.calls.some((c) => c[1] === visitorId)).toBe(false)
  })
})

describe('listConversationsForAgent company filter', () => {
  const companyId = 'company_acme' as CompanyId

  it('restricts to conversations whose visitor belongs to the company', async () => {
    await listConversationsForAgent({ companyId }, serviceActor)
    // A subquery over principal pins the visitor to this company_id.
    expect(vi.mocked(eq).mock.calls.some((c) => c[1] === companyId)).toBe(true)
  })

  it('does not constrain by company by default', async () => {
    await listConversationsForAgent({}, serviceActor)
    expect(vi.mocked(eq).mock.calls.some((c) => c[1] === companyId)).toBe(false)
  })

  it('combines the company filter with a status filter', async () => {
    await listConversationsForAgent({ companyId, status: 'open' }, serviceActor)
    const calls = vi.mocked(eq).mock.calls
    expect(calls.some((c) => c[1] === companyId)).toBe(true)
    expect(calls.some((c) => c[1] === 'open')).toBe(true)
  })
})

describe('sortDescriptorFor', () => {
  it('maps every sort to its ordering contract', () => {
    expect(sortDescriptorFor('recent')).toEqual({
      primary: 'lastMessageAt',
      direction: 'desc',
    })
    expect(sortDescriptorFor('oldest')).toEqual({
      primary: 'lastMessageAt',
      direction: 'asc',
    })
    expect(sortDescriptorFor('created')).toEqual({
      primary: 'createdAt',
      direction: 'desc',
    })
    expect(sortDescriptorFor('waiting')).toEqual({
      primary: 'waitingSince',
      direction: 'asc',
    })
    expect(sortDescriptorFor('priority')).toEqual({
      primary: 'priorityRank',
      direction: 'desc',
    })
    expect(sortDescriptorFor('sla')).toEqual({
      primary: 'slaDueAt',
      direction: 'asc',
    })
    // The linked customer ticket's due date, soonest first (NULLS LAST and
    // the keyset cursor are proven in conversation-linked-ticket-due.db.test.ts).
    expect(sortDescriptorFor('due')).toEqual({
      primary: 'linkedTicketDueAt',
      direction: 'asc',
    })
  })

  it('defaults to the recent sort', () => {
    expect(sortDescriptorFor()).toEqual(sortDescriptorFor('recent'))
  })
})

describe('slaDueAtFor / slaDtoFor', () => {
  const stamp = {
    policyId: 'sla_policy_1',
    policyName: 'Gold',
    appliedAt: '2026-01-03T09:00:00.000Z',
    firstResponseDueAt: '2026-01-03T13:00:00.000Z',
    nextResponseTargetSecs: 8 * 3600,
    timeToCloseDueAt: '2026-01-06T09:00:00.000Z',
    firstResponseAt: null,
    pauseOnSnooze: false,
  }

  it('is null without an applied SLA', () => {
    expect(slaDueAtFor(makeConversation())).toBeNull()
    expect(slaDtoFor(makeConversation())).toBeNull()
  })

  it('uses the first-response deadline while that clock is open', () => {
    const c = makeConversation({ slaApplied: stamp } as Partial<Conversation>)
    expect(slaDueAtFor(c)?.toISOString()).toBe('2026-01-03T13:00:00.000Z')
  })

  it('uses the stamped next-response deadline once armed, and drops it once the cycle settles', () => {
    const armed = {
      ...stamp,
      firstResponseAt: '2026-01-03T10:00:00.000Z',
      nextResponseDueAt: '2026-01-03T22:00:00.000Z',
    }
    const c = makeConversation({ slaApplied: armed } as Partial<Conversation>)
    // The armed 22:00 next-response deadline beats the close deadline.
    expect(slaDueAtFor(c)?.toISOString()).toBe('2026-01-03T22:00:00.000Z')
    expect(slaDtoFor(c)?.nextResponseDueAt).toBe('2026-01-03T22:00:00.000Z')

    // Once the teammate answers the cycle, the DTO hides the deadline — the
    // chip stops counting a clock that is already settled.
    const settled = makeConversation({
      slaApplied: { ...armed, nextResponseAt: '2026-01-03T21:00:00.000Z' },
    } as Partial<Conversation>)
    expect(slaDtoFor(settled)?.nextResponseDueAt).toBeNull()
    expect(slaDueAtFor(settled)?.toISOString()).toBe('2026-01-06T09:00:00.000Z')
  })

  it('shows no next-response clock on an old (pre-evaluator) stamp, even with waiting_since set', () => {
    // Absent nextResponseDueAt = unarmed: the wall-clock waiting_since
    // approximation is gone; the next customer message arms the real clock.
    const waiting = new Date('2026-01-03T14:00:00.000Z')
    const settled = { ...stamp, firstResponseAt: '2026-01-03T10:00:00.000Z' }
    const c = makeConversation({
      slaApplied: settled,
      waitingSince: waiting,
    } as Partial<Conversation>)
    expect(slaDtoFor(c)?.nextResponseDueAt).toBeNull()
    expect(slaDueAtFor(c)?.toISOString()).toBe('2026-01-06T09:00:00.000Z')
  })

  it('falls back to the close deadline once replies are settled, and null once resolved', () => {
    const settled = { ...stamp, firstResponseAt: '2026-01-03T10:00:00.000Z' }
    const c = makeConversation({ slaApplied: settled } as Partial<Conversation>)
    expect(slaDueAtFor(c)?.toISOString()).toBe('2026-01-06T09:00:00.000Z')
    const resolved = makeConversation({
      slaApplied: { ...settled, resolvedAt: '2026-01-05T00:00:00.000Z' },
    } as Partial<Conversation>)
    expect(slaDueAtFor(resolved)).toBeNull()
  })

  it('projects the stamp into the DTO, defaulting the pre-field pause rule to true', () => {
    const legacy = { ...stamp, pauseOnSnooze: undefined }
    const dto = slaDtoFor(makeConversation({ slaApplied: legacy } as Partial<Conversation>))
    expect(dto).toMatchObject({
      policyId: 'sla_policy_1',
      policyName: 'Gold',
      firstResponseDueAt: '2026-01-03T13:00:00.000Z',
      nextResponseDueAt: null,
      pauseOnSnooze: true,
    })
  })
})

describe('listConversationsForAgent waiting filter', () => {
  it('adds a "waiting_since IS NOT NULL" condition for the waiting scope', async () => {
    await listConversationsForAgent({ waitingOnly: true }, serviceActor)
    expect(isNotNull).toHaveBeenCalledTimes(1)
  })

  it('does not constrain by waiting by default', async () => {
    await listConversationsForAgent({}, serviceActor)
    expect(isNotNull).not.toHaveBeenCalled()
  })
})

describe('resolveVisitorConversation', () => {
  it('returns the thread for its owner, read-only only when closed', () => {
    const open = makeConversation({ status: 'open' })
    expect(resolveVisitorConversation(open, visitorId)).toEqual({
      conversation: open,
      isReadOnly: false,
    })
    const closed = makeConversation({ status: 'closed' })
    expect(resolveVisitorConversation(closed, visitorId)).toEqual({
      conversation: closed,
      isReadOnly: true,
    })
    const snoozed = makeConversation({ status: 'snoozed' })
    expect(resolveVisitorConversation(snoozed, visitorId)).toEqual({
      conversation: snoozed,
      isReadOnly: false,
    })
  })

  it('hides a thread the visitor does not own', () => {
    const other = makeConversation({ visitorPrincipalId: 'principal_other' as PrincipalId })
    expect(resolveVisitorConversation(other, visitorId)).toEqual({
      conversation: null,
      isReadOnly: false,
    })
  })

  it('returns no conversation for a missing row', () => {
    expect(resolveVisitorConversation(null, visitorId)).toEqual({
      conversation: null,
      isReadOnly: false,
    })
  })
})
