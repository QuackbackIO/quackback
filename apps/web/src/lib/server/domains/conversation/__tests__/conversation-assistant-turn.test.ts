/**
 * Quackback AI messenger wiring: the out-of-band trigger gate and the escalation
 * dispatch. The model client is fully mocked (the assistant domain is replaced),
 * so no live runtime is exercised — these assert the conversation-side wiring:
 * when Quackback AI runs, and how offer vs hand-off persist.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConversationId } from '@quackback/ids'
import type {
  writeActivitySnapshot,
  clearActivitySnapshot,
} from '@/lib/server/domains/assistant/assistant-activity-snapshot'
import type { AssistantTurnResult } from '@/lib/server/domains/assistant/assistant.runtime'
import { lines } from '../../ai/__tests__/capture-logs'

vi.mock('@/lib/server/logger', () => import('../../ai/__tests__/capture-logs'))

const assistantMock = vi.hoisted(() => ({
  isAssistantConfigured: vi.fn(() => true),
  ensureAssistantPrincipal: vi.fn(async () => ({ id: 'principal_assistant' })),
  getAssistantPrincipal: vi.fn(async () => ({ id: 'principal_assistant' })),
  voidAssumedResolutionForConversation: vi.fn(async () => null),
  loadConversationThread: vi.fn(async () => [
    { id: 'conversation_message_1', senderType: 'visitor', content: 'hi', author: null },
  ]),
  loadThreadFileExcerpts: vi.fn(async () => new Map()),
  mapRowsToThreadMessages: vi.fn(() => [{ sender: 'customer', content: 'hi' }]),
  respondEligible: vi.fn(() => true),
  getActiveInvolvement: vi.fn(async () => null as { id: string; escalationOfferedAt: Date } | null),
  openInvolvement: vi.fn(async () => ({ id: 'assistant_involvement_1' })),
  getLatestInvolvement: vi.fn(async () => null),
  runAssistantTurn: vi.fn(),
  // CAS shape: a won handoff returns the updated row; tests that need a lost
  // CAS override this per-case.
  recordHandoff: vi.fn(async () => ({ id: 'assistant_involvement_1', status: 'handed_off' })),
  recordAssistantAnswer: vi.fn(async () => {}),
  setInvolvementRating: vi.fn(async () => {}),
  // Mirrors the real assistant.runtime.ts mapping (thinking -> thinking; any
  // tool -> searching_kb for search, else reviewing_conversation) so
  // the activity-snapshot assertions below see the same status strings the
  // unmocked domain would produce.
  activityToStatus: vi.fn((activity: { kind: string; tool?: string }) =>
    activity.kind === 'thinking'
      ? 'thinking'
      : activity.tool === 'search'
        ? 'searching_kb'
        : 'reviewing_conversation'
  ),
}))
// The worker tests exercise the aggregate against PostgreSQL. Here the
// model and ownership changes are independently controllable.
const getAnsweredThrough = vi.hoisted(() => vi.fn(async (): Promise<number | null> => null))
const setAnsweredThrough = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('@/lib/server/kv/pg-kv', async (original) => ({
  ...(await original<typeof import('@/lib/server/kv/pg-kv')>()),
  kvGet: getAnsweredThrough,
  kvSet: setAnsweredThrough,
}))
const stableTurn = vi.hoisted(() => ({
  startedAt: '1772355600000001',
  team: [] as string[],
  ai: 0,
  customer: 1,
  handoffs: 0,
}))
const readTurnState = vi.hoisted(() => vi.fn(async () => stableTurn))
vi.mock('@/lib/server/domains/assistant/assistant.turn-state', async (original) => ({
  ...(await original<typeof import('@/lib/server/domains/assistant/assistant.turn-state')>()),
  readTurnState,
  mayPreview: vi.fn(),
}))

const testCustomers = vi.hoisted(() => new Set<string>())
const testConversations = vi.hoisted(() => new Set<string>())
vi.mock('@/lib/server/test-data', () => ({
  isTestCustomer: async (id: string) => testCustomers.has(id),
  isTestConversation: async (id: string) => testConversations.has(id),
  testOwnerOf: async (id: string) => (testCustomers.has(id) ? 'principal_owner' : null),
  activeTestOwnerOf: async () => null,
  notTestPrincipal: () => ({}),
}))
vi.mock('@/lib/server/domains/assistant', () => assistantMock)

const getMessengerConfig = vi.hoisted(() => vi.fn())
vi.mock('@/lib/server/domains/settings/settings.widget', () => ({ getMessengerConfig }))

const mockEnforceAiTokenBudget = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('@/lib/server/domains/settings/tier-enforce', () => ({
  enforceAiTokenBudget: mockEnforceAiTokenBudget,
}))
vi.mock(
  '@/lib/server/domains/plan-limits/plan-limits.service',
  async () =>
    (await import('@/lib/server/domains/plan-limits/__tests__/feature-states'))
      .planLimitsServiceDouble
)
vi.mock('@/lib/server/domains/settings/settings.office-hours', () => ({
  getOfficeHoursSchedule: vi.fn(async () => ({ enabled: false, timezone: 'UTC', intervals: [] })),
}))

// Phase 2 live re-check (AI-ATTRIBUTES-PARITY-SPEC.md §3): defaults keep the
// hook inert (flag off, matching the real DEFAULT_FEATURE_FLAGS default) so
// every pre-existing test in this file exercises it as a no-op; the dedicated
// gating tests below flip these per case.
const mockIsFeatureEnabled = vi.hoisted(() => vi.fn(async () => false))
vi.mock('@/lib/server/domains/settings/settings.service', () => ({
  isFeatureEnabled: mockIsFeatureEnabled,
}))
const mockGetLiveWorkflowReferencedAttributeKeys = vi.hoisted(() => vi.fn(async () => new Set()))
vi.mock('@/lib/server/domains/workflows/workflow.service', () => ({
  getLiveWorkflowReferencedAttributeKeys: mockGetLiveWorkflowReferencedAttributeKeys,
  hasLiveWorkflowForTrigger: vi.fn(async () => false),
}))
const mockClassifyConversationAttributes = vi.hoisted(() => vi.fn(async () => []))
vi.mock('@/lib/server/domains/conversation-attributes/ai-classification.service', () => ({
  classifyConversationAttributes: mockClassifyConversationAttributes,
}))
const mockEnqueueHandoff = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('../assistant-handoff-queue', () => ({
  enqueueHandoff: mockEnqueueHandoff,
}))

vi.mock('@/lib/server/domains/conversation-attributes/set-attribute.service', () => ({
  setConversationAttribute: vi.fn(),
}))
vi.mock('@/lib/server/domains/conversation-attributes/conversation-attribute.service', () => ({
  ensureAssistantEscalationReasonAttribute: vi.fn(async () => {}),
}))

vi.mock('@/lib/server/realtime/conversation-channels', () => ({
  publishConversationEvent: vi.fn(),
  publishConversationMessage: vi.fn(),
  publishAgentConversationEvent: vi.fn(),
  publishConversationUpdate: vi.fn(),
  publishTyping: vi.fn(),
  publishConversationOnlyEvent: vi.fn(),
  publishConversationOnlyEventAsync: vi.fn(async () => true),
}))
const mockWriteActivitySnapshot = vi.hoisted(() =>
  vi.fn<typeof writeActivitySnapshot>(async () => {})
)
const mockClearActivitySnapshot = vi.hoisted(() =>
  vi.fn<typeof clearActivitySnapshot>(async () => {})
)
vi.mock('@/lib/server/domains/assistant/assistant-activity-snapshot', () => ({
  writeActivitySnapshot: mockWriteActivitySnapshot,
  clearActivitySnapshot: mockClearActivitySnapshot,
}))
vi.mock('../conversation.webhooks', () => ({
  emitConversationCreated: vi.fn(),
  emitMessageCreated: vi.fn(),
  emitMessageNoteCreated: vi.fn(),
  emitMessageDeleted: vi.fn(),
  emitConversationStatusChanged: vi.fn(),
  emitConversationAssigned: vi.fn(),
  emitConversationPriorityChanged: vi.fn(),
  emitConversationCsatSubmitted: vi.fn(),
  emitConversationCsatCommentAdded: vi.fn(),
}))
// Routing declines so the hand-off takes the "stays unassigned" branch.
vi.mock('../routing', () => ({
  routeConversation: vi.fn(async () => ({ assignedPrincipalId: null })),
}))
vi.mock('@/lib/server/config', () => ({
  config: { s3PublicUrl: undefined, baseUrl: 'http://localhost:3000' },
  getBaseUrl: () => 'http://localhost:3000',
}))
vi.mock('../conversation.query', () => ({
  conversationToDTO: vi.fn(async (c: { id: string }) => ({ id: c.id })),
  toMessageDTO: vi.fn((m: Record<string, unknown>) => ({
    id: m.id,
    conversationId: m.conversationId,
    content: m.content,
  })),
  authorFromInput: vi.fn((a: { principalId: string }) => ({ principalId: a.principalId })),
  resolveAuthor: vi.fn(async (a: { principalId: string }) => ({ principalId: a.principalId })),
  resolveAuthorAudiences: vi.fn(async (a: { principalId: string; displayName?: string | null }) => {
    const author = {
      principalId: a.principalId,
      displayName: a.displayName ?? null,
      avatarUrl: null,
    }
    return {
      publicAuthor: author,
      supportAuthor: author,
      customerAuthor: author,
      shownAsTeam: false,
    }
  }),
  loadAuthors: vi.fn(async () => new Map()),
}))

const mockAppendAssistantHandoffNote = vi.hoisted(() =>
  vi.fn(async (..._args: unknown[]): Promise<void> => {})
)
vi.mock('@/lib/server/domains/conversation/conversation.service', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@/lib/server/domains/conversation/conversation.service')
  >()),
  appendAssistantHandoffNote: mockAppendAssistantHandoffNote,
}))

const insertedMessages: Record<string, unknown>[] = []
const updateSets: Record<string, unknown>[] = []
// The status the reply's own conversation read sees (the turn may have closed it).
const storedConversation = { status: 'open' }

function conversationRow(override: Record<string, unknown> = {}) {
  return {
    id: 'conversation_1',
    status: 'open',
    source: 'widget',
    customAttributes: {},
    visitorPrincipalId: 'principal_visitor',
    assignedAgentPrincipalId: null,
    assignedTeamId: null,
    createdAt: new Date(),
    updatedAt: null,
    ...override,
  }
}

vi.mock('@/lib/server/db', () => {
  function chain(label: string) {
    const c: Record<string, unknown> = {}
    let row: Record<string, unknown> = {}
    c.values = vi.fn((r: Record<string, unknown>) => {
      row = r
      if (label === 'conversation_messages') insertedMessages.push(r)
      return c
    })
    c.set = vi.fn((r: Record<string, unknown>) => {
      row = r
      if (label === 'conversations') updateSets.push(r)
      return c
    })
    c.where = vi.fn(() => c)
    c.orderBy = vi.fn(() => c)
    c.for = vi.fn(async () => [conversationRow({ status: storedConversation.status })])
    c.limit = vi.fn(async () =>
      label === 'conversations' ? [conversationRow({ status: storedConversation.status })] : []
    )
    c.returning = vi.fn(async () => {
      if (label === 'conversation_messages') {
        return [{ ...row, id: 'conversation_msg_new', createdAt: new Date() }]
      }
      if (label === 'conversations') return [conversationRow(row)]
      return []
    })
    return c
  }
  const maker = {
    select: vi.fn(() => ({ from: (t: { __name?: string }) => chain(t?.__name ?? 'select') })),
    insert: vi.fn((t: { __name?: string }) => chain(t?.__name ?? 'unknown')),
    update: vi.fn((t: { __name?: string }) => chain(t?.__name ?? 'unknown')),
  }
  return {
    db: { ...maker, transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(maker)) },
    conversations: { __name: 'conversations' },
    conversationMessages: { __name: 'conversation_messages' },
    principal: { __name: 'principal' },
    user: { __name: 'user' },
    eq: vi.fn(),
    and: vi.fn(),
    or: vi.fn(),
    isNull: vi.fn(),
    isNotNull: vi.fn(),
    lte: vi.fn(),
    desc: vi.fn(),
    inArray: vi.fn(),
    sql: (strings: TemplateStringsArray, ...values: unknown[]) => {
      if (strings.join('').includes('assistant_escalation_reason')) {
        return { assistant_escalation_reason: values.at(-1) }
      }
      return { strings, values }
    },
    withWorkflowAttribution: (event: unknown) => event,
  }
})

import { shouldConsiderAssistant } from '../conversation.service'
import {
  previewAssistantTurnForConversation,
  runAssistantTurnForConversation,
  __resetAssistantPrincipalMemo,
} from '@/lib/server/domains/assistant/assistant.orchestrator'
import {
  FEATURE_STATES,
  runsWithPlanGate,
  setFeatureState,
} from '@/lib/server/domains/plan-limits/__tests__/feature-states'
import { TierLimitError } from '@/lib/server/errors/tier-limit-error'

const CONV = 'conversation_1' as ConversationId

type AnsweredTurn = Extract<AssistantTurnResult, { status: 'answered' }>
type CannotAnswerTurn = Extract<AssistantTurnResult, { status: 'cannot_answer' }>
type DeliveredFields = Omit<AnsweredTurn, 'status'>

const V2_IDENTITY: DeliveredFields['identity'] = {
  name: 'Nova',
  avatarUrl: 'https://cdn.example.com/nova.png',
}

// Durable trace fixtures contain only bounded config metadata and tool names/outcomes,
// never prompts, customer text, tool arguments, or tool results.
const PRIVACY_SAFE_TRACE: DeliveredFields['trace'] = {
  promptVersion: 'support-agent-v9',
  configRevision: 12,
  role: 'customer_support',
  tone: 'balanced',
  responseLength: 'brief',
  appliedGuidance: [],
  toolCalls: [],
}

const PROPOSAL = {
  id: 'assistant_action_1',
  toolName: 'refund_order',
  summary: 'Refund order 1042',
  label: 'Refund order',
}

const HANDOFF_PACKET: Omit<NonNullable<AnsweredTurn['escalation']>, 'mode'> = {
  reason: 'low_confidence',
  customerNeed: 'Restore access to the feature that keeps failing.',
  attempted: ['Reviewed the available troubleshooting guidance.'],
  recommendedNextStep: 'Inspect the account and reproduce the failure.',
}

function delivered(extra: Partial<DeliveredFields> = {}): DeliveredFields {
  return {
    text: 'ok',
    answerType: 'draft_reply',
    citations: [],
    internalSourced: false,
    proposedActions: [],
    identity: V2_IDENTITY,
    trace: PRIVACY_SAFE_TRACE,
    ...extra,
  }
}

function answered(extra: Partial<DeliveredFields> = {}): AnsweredTurn {
  return { status: 'answered', ...delivered(extra) }
}

/** Latest-involvement fixture: the orchestrator derives engaged ('active') vs
 *  bowed-out ('handed_off') from this single row's status. */
function involvementRow(status: 'active' | 'handed_off') {
  return { id: 'assistant_involvement_1', status, escalationOfferedAt: new Date() } as never
}

function cannotAnswer(
  extra: Partial<DeliveredFields> & {
    cannotAnswerReason?: CannotAnswerTurn['cannotAnswerReason']
  } = {}
): CannotAnswerTurn {
  const { cannotAnswerReason = 'no_relevant_sources', ...deliveredExtra } = extra
  return { status: 'cannot_answer', cannotAnswerReason, ...delivered(deliveredExtra) }
}

beforeEach(() => {
  vi.clearAllMocks()
  __resetAssistantPrincipalMemo()
  insertedMessages.length = 0
  updateSets.length = 0
  storedConversation.status = 'open'
  assistantMock.isAssistantConfigured.mockReturnValue(true)
  assistantMock.ensureAssistantPrincipal.mockResolvedValue({ id: 'principal_assistant' })
  assistantMock.voidAssumedResolutionForConversation.mockResolvedValue(null)
  assistantMock.loadConversationThread.mockResolvedValue([
    { id: 'conversation_message_1', senderType: 'visitor', content: 'hi', author: null },
  ])
  assistantMock.mapRowsToThreadMessages.mockReturnValue([{ sender: 'customer', content: 'hi' }])
  assistantMock.respondEligible.mockReturnValue(true)
  assistantMock.getActiveInvolvement.mockResolvedValue(null)
  assistantMock.getLatestInvolvement.mockResolvedValue(null)
  assistantMock.openInvolvement.mockResolvedValue({ id: 'assistant_involvement_1' })
  getMessengerConfig.mockResolvedValue({ assistant: { respond: true, name: 'Quinn' } })
  mockEnforceAiTokenBudget.mockResolvedValue(undefined)
  setFeatureState('included', 'aiAssistant')
  mockIsFeatureEnabled.mockResolvedValue(false)
  mockGetLiveWorkflowReferencedAttributeKeys.mockResolvedValue(new Set())
  mockClassifyConversationAttributes.mockResolvedValue([])
})

describe('shouldConsiderAssistant', () => {
  it('considers a widget conversation reopened from a live/new state', () => {
    expect(shouldConsiderAssistant(conversationRow() as never, 'open')).toBe(true)
    expect(shouldConsiderAssistant(conversationRow() as never, null)).toBe(true)
  })

  it('skips non-widget sources (email joins in a later phase)', () => {
    expect(shouldConsiderAssistant(conversationRow({ source: 'email' }) as never, 'open')).toBe(
      false
    )
  })

  it('skips a ticket-intake backing conversation (source ticket_form, channel messenger)', () => {
    expect(
      shouldConsiderAssistant(
        conversationRow({ channel: 'messenger', source: 'ticket_form' }) as never,
        'open'
      )
    ).toBe(false)
  })

  it('skips a thread a human deliberately closed', () => {
    expect(shouldConsiderAssistant(conversationRow() as never, 'closed')).toBe(false)
  })
})

describe('runAssistantTurnForConversation gate', () => {
  it('does not run when assistant.respond is off', async () => {
    getMessengerConfig.mockResolvedValue({ assistant: { respond: false } })
    await runAssistantTurnForConversation(CONV)
    expect(assistantMock.ensureAssistantPrincipal).not.toHaveBeenCalled()
    expect(assistantMock.runAssistantTurn).not.toHaveBeenCalled()
  })

  it('skips the turn when the agent is off but replying', async () => {
    // Switched off with replies left on, as an older settings card saved it.
    // The widget fronts the team then, so the agent must not answer either.
    getMessengerConfig.mockResolvedValue({ assistant: { enabled: false, respond: true } })
    assistantMock.runAssistantTurn.mockResolvedValue(answered({}))
    expect(await previewAssistantTurnForConversation(CONV)).toBe('declined')
    await runAssistantTurnForConversation(CONV)
    expect(assistantMock.loadConversationThread).not.toHaveBeenCalled()
    expect(assistantMock.runAssistantTurn).not.toHaveBeenCalled()
    expect(insertedMessages).toHaveLength(0)
  })

  it('does not run when the AI client is not configured', async () => {
    assistantMock.isAssistantConfigured.mockReturnValue(false)
    await runAssistantTurnForConversation(CONV)
    expect(assistantMock.runAssistantTurn).not.toHaveBeenCalled()
  })

  // The plan gate reads isFeatureLive: the plan's own answer without plan billing, kept
  // live through the plan limits grace, off after it.
  it.each(FEATURE_STATES)(
    'answers in the %s state only while the plan includes it',
    async (state) => {
      setFeatureState(state, 'aiAssistant')
      assistantMock.runAssistantTurn.mockResolvedValue(answered({}))
      await runAssistantTurnForConversation(CONV)
      if (runsWithPlanGate(state)) {
        expect(assistantMock.runAssistantTurn).toHaveBeenCalledOnce()
      } else {
        expect(assistantMock.runAssistantTurn).not.toHaveBeenCalled()
        expect(assistantMock.ensureAssistantPrincipal).not.toHaveBeenCalled()
      }
    }
  )

  it.each(FEATURE_STATES)('previews in the %s state as declined once it stops', async (state) => {
    setFeatureState(state, 'aiAssistant')
    expect(await previewAssistantTurnForConversation(CONV)).toBe(
      runsWithPlanGate(state) ? 'eligible' : 'declined'
    )
  })

  it('stays silent after a handoff even before the first teammate reply', async () => {
    // The customer writes again after "Connecting you to the team" but before
    // a human replies: the message-based silence rule cannot see the handoff,
    // so the involvement state must mute Quackback AI.
    assistantMock.getLatestInvolvement.mockResolvedValue(involvementRow('handed_off'))

    await runAssistantTurnForConversation(CONV)

    expect(assistantMock.runAssistantTurn).not.toHaveBeenCalled()
    expect(insertedMessages).toHaveLength(0)
    // The turn never started, so no activity snapshot was written or cleared.
    expect(mockClearActivitySnapshot).not.toHaveBeenCalled()
  })

  it('a workflow step explicitly re-engages Quinn on a handed-off conversation', async () => {
    assistantMock.getLatestInvolvement.mockResolvedValue(involvementRow('handed_off'))
    assistantMock.runAssistantTurn.mockResolvedValue(answered({}))

    await runAssistantTurnForConversation(CONV, { surface: 'workflow_step' })

    expect(assistantMock.runAssistantTurn).toHaveBeenCalled()
  })

  it('persists nothing when the engine suppresses on the silence rule', async () => {
    assistantMock.runAssistantTurn.mockResolvedValue({ status: 'suppressed', reason: 'silence' })
    await runAssistantTurnForConversation(CONV)
    expect(assistantMock.openInvolvement).not.toHaveBeenCalled()
    expect(insertedMessages).toHaveLength(0)
  })

  it('returns silently without calling the model when the ai token budget is exceeded', async () => {
    mockEnforceAiTokenBudget.mockRejectedValue(
      new TierLimitError({ limit: 'aiTokensPerMonth', message: 'over budget' })
    )
    await expect(runAssistantTurnForConversation(CONV)).resolves.toBeUndefined()
    expect(assistantMock.loadConversationThread).not.toHaveBeenCalled()
    expect(assistantMock.runAssistantTurn).not.toHaveBeenCalled()
    expect(insertedMessages).toHaveLength(0)
  })

  it('propagates a non-tier-limit error from the budget check', async () => {
    mockEnforceAiTokenBudget.mockRejectedValue(new Error('db unavailable'))
    await expect(runAssistantTurnForConversation(CONV)).rejects.toThrow('db unavailable')
  })
})

describe('runAssistantTurnForConversation escalation dispatch', () => {
  it('persists an honest inability without opening involvement or stamping an answer', async () => {
    assistantMock.runAssistantTurn.mockResolvedValue(
      cannotAnswer({ text: 'I could not find that. I can connect you with a teammate.' })
    )

    await runAssistantTurnForConversation(CONV)

    expect(insertedMessages).toHaveLength(1)
    expect(insertedMessages[0].content).toBe(
      'I could not find that. I can connect you with a teammate.'
    )
    expect(assistantMock.openInvolvement).not.toHaveBeenCalled()
    expect(assistantMock.recordAssistantAnswer).not.toHaveBeenCalled()
  })

  it('persists a normal model-authored answer and its citations', async () => {
    assistantMock.runAssistantTurn.mockResolvedValue(
      answered({
        text: 'Here is the answer. Want me to connect a human?',
        citations: [{ type: 'article', id: 'a1', title: 'T', url: 'u' }],
      })
    )
    await runAssistantTurnForConversation(CONV)

    expect(insertedMessages).toHaveLength(1)
    expect(insertedMessages[0].content).toBe('Here is the answer. Want me to connect a human?')
    // A normal answer moves the inactivity clock but never smuggles an action
    // through response metadata.
    expect(assistantMock.recordAssistantAnswer).toHaveBeenCalledWith(
      'assistant_involvement_1',
      {
        sources: [{ type: 'article', id: 'a1', title: 'T', url: 'u' }],
      },
      expect.anything()
    )
    expect(assistantMock.recordHandoff).not.toHaveBeenCalled()
  })

  it('keeps the conversation closed when the turn itself ended it (end_conversation)', async () => {
    // The tool closed the conversation mid-turn; the closing words land after.
    storedConversation.status = 'closed'
    assistantMock.runAssistantTurn.mockResolvedValue(
      answered({
        text: 'Glad that is sorted',
        trace: {
          ...PRIVACY_SAFE_TRACE,
          toolCalls: [{ name: 'end_conversation', outcome: 'executed' }],
        },
      })
    )
    await runAssistantTurnForConversation(CONV)

    expect(insertedMessages).toHaveLength(1)
    expect(updateSets).toHaveLength(1)
    expect(updateSets[0].status).toBe('closed')
  })

  it('still reopens a closed conversation for a reply when the turn did not end it', async () => {
    storedConversation.status = 'closed'
    assistantMock.runAssistantTurn.mockResolvedValue(
      answered({
        text: 'Here you go',
        trace: {
          ...PRIVACY_SAFE_TRACE,
          // A failed close is no close.
          toolCalls: [{ name: 'end_conversation', outcome: 'failed' }],
        },
      })
    )
    await runAssistantTurnForConversation(CONV)

    expect(updateSets).toHaveLength(1)
    expect(updateSets[0].status).toBe('open')
  })

  it('refuses an internal-sourced public result: the reply never persists, the floor hands off', async () => {
    assistantMock.runAssistantTurn.mockResolvedValue(
      answered({
        text: 'Here is the internal-sourced answer.',
        citations: [{ type: 'article', id: 'a1', title: 'Public article', url: '/hc/a1' }],
        internalSourced: true,
      })
    )

    // The leak guard rejects the reply; the failure floor then escalates to a
    // human rather than stranding the customer with no response at all.
    await expect(runAssistantTurnForConversation(CONV)).resolves.toBeUndefined()

    // The tainted model reply itself is never persisted — only the handoff
    // system message lands.
    expect(insertedMessages).toHaveLength(1)
    expect(insertedMessages[0].content).toBe('Connecting you to the team')
    expect(assistantMock.recordAssistantAnswer).not.toHaveBeenCalled()
    expect(assistantMock.recordHandoff).toHaveBeenCalledWith(
      'assistant_involvement_1',
      'system_error',
      expect.objectContaining({ update: expect.any(Function) })
    )
    expect(mockAppendAssistantHandoffNote).not.toHaveBeenCalled()
  })

  it('passes the structured handoff packet to the note while preserving the model-authored reply', async () => {
    assistantMock.getLatestInvolvement.mockResolvedValue(involvementRow('active'))
    assistantMock.runAssistantTurn.mockResolvedValue(
      answered({
        text: 'I am connecting you with a teammate now.',
        escalation: { ...HANDOFF_PACKET, mode: 'handoff' },
      })
    )
    await runAssistantTurnForConversation(CONV)

    expect(assistantMock.recordHandoff).toHaveBeenCalledWith(
      'assistant_involvement_1',
      'low_confidence',
      expect.objectContaining({ update: expect.any(Function) })
    )
    expect(mockAppendAssistantHandoffNote).toHaveBeenCalledWith(
      CONV,
      { ...HANDOFF_PACKET, mode: 'handoff' },
      {
        principalId: 'principal_assistant',
        displayName: 'Nova',
        avatarUrl: 'https://cdn.example.com/nova.png',
      },
      expect.objectContaining({ update: expect.any(Function) })
    )
    // The hand-off path keeps the model's exact customer-facing prose; the
    // structured packet is only passed to the internal note seam.
    expect(assistantMock.recordAssistantAnswer).not.toHaveBeenCalled()
    expect(insertedMessages[0]).toMatchObject({
      principalId: 'principal_assistant',
      senderType: 'agent',
      content: 'I am connecting you with a teammate now.',
    })
    expect(mockEnqueueHandoff).toHaveBeenCalledWith(
      expect.objectContaining({ update: expect.any(Function) }),
      'assistant_involvement_1',
      CONV,
      null,
      'low_confidence',
      expect.objectContaining({ principalId: 'principal_assistant' }),
      undefined
    )
  })

  for (const reason of ['low_confidence', 'awaiting_confirmation'] as const) {
    it('still hands off after a failed realtime update for ' + reason, async () => {
      const { publishConversationUpdate } =
        await import('@/lib/server/realtime/conversation-channels')
      vi.mocked(publishConversationUpdate).mockRejectedValueOnce(new Error('publish failed'))
      assistantMock.getLatestInvolvement.mockResolvedValue(involvementRow('active'))
      assistantMock.recordHandoff.mockImplementationOnce(async () => {
        assistantMock.getLatestInvolvement.mockResolvedValue(involvementRow('handed_off'))
        return { id: 'assistant_involvement_1', status: 'handed_off' }
      })
      assistantMock.runAssistantTurn.mockResolvedValue(
        reason === 'low_confidence'
          ? answered({ escalation: { ...HANDOFF_PACKET, mode: 'handoff' } })
          : answered({ proposedActions: [PROPOSAL] })
      )
      await runAssistantTurnForConversation(CONV)
      expect(assistantMock.recordHandoff).toHaveBeenCalledTimes(1)
      expect(mockAppendAssistantHandoffNote).toHaveBeenCalledTimes(1)
      expect(mockEnqueueHandoff).toHaveBeenCalledWith(
        expect.objectContaining({ update: expect.any(Function) }),
        'assistant_involvement_1',
        CONV,
        null,
        reason,
        expect.objectContaining({ principalId: 'principal_assistant' }),
        undefined
      )
    })
  }

  it('threads the active involvement id and the latest customer message id into the engine', async () => {
    assistantMock.getLatestInvolvement.mockResolvedValue(involvementRow('active'))
    assistantMock.runAssistantTurn.mockResolvedValue(answered({}))
    await runAssistantTurnForConversation(CONV)
    expect(assistantMock.runAssistantTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        involvementId: 'assistant_involvement_1',
        latestCustomerMessageId: 'conversation_message_1',
      })
    )
  })

  it('passes involvementId null before the first involvement opens', async () => {
    assistantMock.getLatestInvolvement.mockResolvedValue(null)
    assistantMock.runAssistantTurn.mockResolvedValue(answered({}))
    await runAssistantTurnForConversation(CONV)
    expect(assistantMock.runAssistantTurn).toHaveBeenCalledWith(
      expect.objectContaining({ involvementId: null })
    )
  })

  it('threads the explicit customer-support widget boundary into the engine', async () => {
    assistantMock.runAssistantTurn.mockResolvedValue(answered({}))
    await runAssistantTurnForConversation(CONV)
    expect(assistantMock.runAssistantTurn).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'customer_support', surface: 'widget' })
    )
  })

  it('threads the workflow_step surface and one-time instructions into the engine', async () => {
    assistantMock.runAssistantTurn.mockResolvedValue(answered({}))
    await runAssistantTurnForConversation(CONV, {
      surface: 'workflow_step',
      stepInstructions: 'Answer only the billing question.',
    })
    expect(assistantMock.runAssistantTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        role: 'customer_support',
        surface: 'workflow_step',
        stepInstructions: 'Answer only the billing question.',
      })
    )
  })
})

describe('runAssistantTurnForConversation hand-off on a filed proposal', () => {
  it('routes a filed proposal once even if an ordinary AI answer saved first', async () => {
    getAnsweredThrough.mockResolvedValueOnce(2)
    readTurnState
      .mockResolvedValueOnce(stableTurn)
      .mockResolvedValueOnce({ ...stableTurn, customer: 2, ai: 1 })
    assistantMock.getLatestInvolvement
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(involvementRow('active'))
    assistantMock.runAssistantTurn.mockResolvedValue(answered({ proposedActions: [PROPOSAL] }))
    await runAssistantTurnForConversation(CONV)
    expect(setAnsweredThrough).toHaveBeenCalledWith(
      'assistant:answered-through:' + CONV,
      2,
      expect.any(Number),
      expect.objectContaining({ executor: expect.anything() })
    )
    expect(assistantMock.openInvolvement).not.toHaveBeenCalled()
    expect(assistantMock.recordHandoff).toHaveBeenCalledTimes(1)
    expect(assistantMock.recordHandoff).toHaveBeenCalledWith(
      'assistant_involvement_1',
      'awaiting_confirmation',
      expect.objectContaining({ update: expect.any(Function) })
    )
    expect(assistantMock.recordAssistantAnswer).not.toHaveBeenCalled()
  })

  it('hands the conversation to the team when the turn filed a pending action', async () => {
    assistantMock.getLatestInvolvement.mockResolvedValue(involvementRow('active'))
    assistantMock.runAssistantTurn.mockResolvedValue(
      answered({
        text: 'I have asked a teammate to confirm the refund. They will pick this up.',
        proposedActions: [PROPOSAL],
      })
    )

    await runAssistantTurnForConversation(CONV)

    // The model's own reply persists, flagged as waiting on the team.
    expect(insertedMessages[0]).toMatchObject({
      content: 'I have asked a teammate to confirm the refund. They will pick this up.',
    })
    expect(updateSets[0].waitingSince).toBeInstanceOf(Date)
    // The shared terminal path: involvement CAS, then the conversation-side hand-off.
    expect(assistantMock.recordHandoff).toHaveBeenCalledTimes(1)
    expect(assistantMock.recordHandoff).toHaveBeenCalledWith(
      'assistant_involvement_1',
      'awaiting_confirmation',
      expect.objectContaining({ update: expect.any(Function) })
    )
    expect(mockEnqueueHandoff).toHaveBeenCalledWith(
      expect.objectContaining({ update: expect.any(Function) }),
      'assistant_involvement_1',
      CONV,
      null,
      'awaiting_confirmation',
      expect.objectContaining({ principalId: 'principal_assistant' }),
      undefined
    )
    expect(insertedMessages.map((m) => m.content)).toContain('Connecting you to the team')
    // The teammate's note names the action waiting on them.
    expect(mockAppendAssistantHandoffNote).toHaveBeenCalledTimes(1)
    const [, packet] = mockAppendAssistantHandoffNote.mock.calls[0] as [
      unknown,
      { reason: string; customerNeed: string; recommendedNextStep: string },
    ]
    expect(packet.reason).toBe('awaiting_confirmation')
    expect(packet.customerNeed).toContain('Refund order 1042')
    expect(`${packet.customerNeed} ${packet.recommendedNextStep}`).not.toMatch(/\u2014/)
    // A hand-off is terminal: the answer clock is not stamped.
    expect(assistantMock.recordAssistantAnswer).not.toHaveBeenCalled()
  })

  it('opens an involvement to hand off when none was active yet', async () => {
    assistantMock.runAssistantTurn.mockResolvedValue(
      cannotAnswer({ text: 'A teammate will confirm this for you.', proposedActions: [PROPOSAL] })
    )

    await runAssistantTurnForConversation(CONV)

    expect(assistantMock.openInvolvement).toHaveBeenCalledWith(
      { conversationId: CONV, triggeredBy: 'first_touch' },
      expect.objectContaining({ insert: expect.any(Function) })
    )
    expect(assistantMock.recordHandoff).toHaveBeenCalledWith(
      'assistant_involvement_1',
      'awaiting_confirmation',
      expect.objectContaining({ update: expect.any(Function) })
    )
  })

  it('hands off once, with the model reason, when the model also chose a hand-off', async () => {
    assistantMock.getLatestInvolvement.mockResolvedValue(involvementRow('active'))
    assistantMock.runAssistantTurn.mockResolvedValue(
      answered({
        text: 'I am connecting you with a teammate now.',
        escalation: { ...HANDOFF_PACKET, mode: 'handoff' },
        proposedActions: [PROPOSAL],
      })
    )

    await runAssistantTurnForConversation(CONV)

    expect(assistantMock.recordHandoff).toHaveBeenCalledTimes(1)
    expect(assistantMock.recordHandoff).toHaveBeenCalledWith(
      'assistant_involvement_1',
      'low_confidence',
      expect.objectContaining({ update: expect.any(Function) })
    )
    expect(mockAppendAssistantHandoffNote).toHaveBeenCalledTimes(1)
    expect(insertedMessages.filter((m) => m.content === 'Connecting you to the team')).toHaveLength(
      1
    )
  })

  it('does not hand off again when a workflow step proposes on an already handed-off conversation', async () => {
    assistantMock.getLatestInvolvement.mockResolvedValue(involvementRow('handed_off'))
    assistantMock.runAssistantTurn.mockResolvedValue(answered({ proposedActions: [PROPOSAL] }))

    await runAssistantTurnForConversation(CONV, { surface: 'workflow_step' })

    expect(assistantMock.recordHandoff).not.toHaveBeenCalled()
    expect(insertedMessages.map((m) => m.content)).not.toContain('Connecting you to the team')
    // The new proposal still waits on the team, so the conversation keeps waiting.
    expect(updateSets[0].waitingSince).toBeInstanceOf(Date)
  })

  it('leaves a turn that proposed nothing alone', async () => {
    assistantMock.getLatestInvolvement.mockResolvedValue(involvementRow('active'))
    assistantMock.runAssistantTurn.mockResolvedValue(answered({}))

    await runAssistantTurnForConversation(CONV)

    expect(assistantMock.recordHandoff).not.toHaveBeenCalled()
    expect(updateSets[0].waitingSince).toBeNull()
  })
})

describe('runAssistantTurnForConversation preview retraction (invalidated attempt)', () => {
  async function publishedEvents(): Promise<Array<Record<string, unknown>>> {
    const { publishConversationOnlyEventAsync } =
      await import('@/lib/server/realtime/conversation-channels')
    return vi.mocked(publishConversationOnlyEventAsync).mock.calls.map(([, e]) => e as never)
  }

  it('retracts a streamed answer on retry and stays preview-silent for the rest of the turn', async () => {
    assistantMock.runAssistantTurn.mockImplementation(
      async (input: { onActivity: (a: unknown) => void; onTextDelta: (d: string) => void }) => {
        // Attempt 1: streams a full answer, then the attempt fails after the
        // fact (a structural rejection or a transport re-dial) — the retry
        // starts with a fresh 'thinking'.
        input.onActivity({ kind: 'thinking' })
        input.onTextDelta('All systems are ')
        input.onTextDelta('operational right now.')
        // Attempt 2 (the retry): must never stream a second candidate the
        // customer could watch get retracted again.
        input.onActivity({ kind: 'thinking' })
        input.onTextDelta('We currently have a degraded-performance incident.')
        return answered({ text: 'We currently have a degraded-performance incident.' })
      }
    )
    await runAssistantTurnForConversation(CONV)

    const deltas = (await publishedEvents()).filter((e) => e.kind === 'assistant_delta')
    // Attempt 1's preview streamed at least once.
    expect(deltas.some((e) => (e.text as string).length > 0)).toBe(true)
    // The invalidation retracted it with an explicit empty frame...
    const retractionIndex = deltas.findIndex((e) => e.text === '')
    expect(retractionIndex).toBeGreaterThan(-1)
    // ...and nothing streamed after it: the retry's answer arrives only as
    // the persisted, validated reply.
    expect(deltas.slice(retractionIndex + 1)).toEqual([])
  })

  for (const reason of ['team', 'handoffs'] as const) {
    it('drops the answer without a second handoff after a takeover by ' + reason, async () => {
      const { publishConversationOnlyEventAsync } =
        await import('@/lib/server/realtime/conversation-channels')
      // The takeover blocks even an empty delta from this turn.
      vi.mocked(publishConversationOnlyEventAsync)
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(false)
      // A teammate can delete an earlier reply while sending a replacement.
      // Use an equal count and a lower replacement ID so neither a numeric
      // count nor a greater-than comparison on the mock arrays can pass.
      readTurnState
        .mockResolvedValueOnce({ ...stableTurn, team: ['reply-b'] })
        .mockResolvedValueOnce(
          reason === 'team' ? { ...stableTurn, team: ['reply-a'] } : { ...stableTurn, handoffs: 1 }
        )
      assistantMock.runAssistantTurn.mockImplementation(
        async (input: { onTextDelta: (d: string) => void }) => {
          input.onTextDelta('Let me check your payment.')
          return answered({ text: 'Let me check your payment.' })
        }
      )
      await runAssistantTurnForConversation(CONV)
      expect(mockClearActivitySnapshot).toHaveBeenCalledOnce()
      expect(assistantMock.openInvolvement).not.toHaveBeenCalled()
      expect(assistantMock.recordAssistantAnswer).not.toHaveBeenCalled()
      expect(assistantMock.recordHandoff).not.toHaveBeenCalled()
    })
  }

  it('a clean single-attempt turn streams without any retraction frame', async () => {
    assistantMock.runAssistantTurn.mockImplementation(
      async (input: { onActivity: (a: unknown) => void; onTextDelta: (d: string) => void }) => {
        input.onActivity({ kind: 'thinking' })
        input.onTextDelta('Here is your answer.')
        return answered({ text: 'Here is your answer.' })
      }
    )
    await runAssistantTurnForConversation(CONV)

    const deltas = (await publishedEvents()).filter((e) => e.kind === 'assistant_delta')
    expect(deltas.length).toBeGreaterThan(0)
    expect(deltas.every((e) => (e.text as string).length > 0)).toBe(true)
  })
})

describe('runAssistantTurnForConversation turn signal order', () => {
  it('publishes each signal after the last, and all of them before the reply', async () => {
    const { publishConversationOnlyEventAsync } =
      await import('@/lib/server/realtime/conversation-channels')
    const published: string[] = []
    // The first publish (the 'thinking' status) is the slow one, as when its
    // NOTIFY waits for a busy pooled connection while the next goes straight out.
    let first = true
    vi.mocked(publishConversationOnlyEventAsync).mockImplementation(async (_id, event) => {
      if (first) {
        first = false
        await new Promise((resolve) => setTimeout(resolve, 30))
      }
      const label = event.kind === 'assistant_delta' ? `delta:${event.text}` : event.kind
      // Whether the reply row was already written when this signal went out.
      published.push(insertedMessages.length > 0 ? `${label} (after reply)` : label)
      return true
    })
    assistantMock.runAssistantTurn.mockImplementation(
      async (input: { onActivity: (a: unknown) => void; onTextDelta: (d: string) => void }) => {
        input.onActivity({ kind: 'thinking' })
        input.onTextDelta('Here is your answer.')
        return answered({ text: 'Here is your answer.' })
      }
    )
    await runAssistantTurnForConversation(CONV)
    expect(published).toEqual(['assistant_activity', 'delta:Here is your answer.'])
    expect(insertedMessages).toHaveLength(1)
  })
})

describe("runAssistantTurnForConversation on a teammate's test thread", () => {
  async function inboxEvents(): Promise<Array<Record<string, unknown>>> {
    const { publishAgentConversationEvent } =
      await import('@/lib/server/realtime/conversation-channels')
    return vi.mocked(publishAgentConversationEvent).mock.calls.map(([e]) => e as never)
  }
  const streamOnce = async (input: {
    onActivity: (a: unknown) => void
    onTextDelta: (d: string) => void
  }) => {
    input.onActivity({ kind: 'thinking' })
    input.onTextDelta('Hi! I am here.')
    return answered({ text: 'Hi! I am here.' })
  }

  it('stops all preview signals and mirrors once the guard declines a frame', async () => {
    const { publishConversationOnlyEventAsync } =
      await import('@/lib/server/realtime/conversation-channels')
    const publish = vi.mocked(publishConversationOnlyEventAsync)
    publish.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    testConversations.add(CONV)
    try {
      assistantMock.runAssistantTurn.mockImplementation(
        async (input: { onActivity: (a: unknown) => void; onTextDelta: (d: string) => void }) => {
          input.onActivity({ kind: 'thinking' })
          input.onTextDelta('First draft')
          input.onActivity({ kind: 'thinking' })
          input.onTextDelta('Second draft')
          return answered({ text: 'Second draft' })
        }
      )
      await runAssistantTurnForConversation(CONV)
    } finally {
      testConversations.clear()
    }
    expect(publish.mock.calls.map(([, e]) => e.kind)).toEqual([
      'assistant_activity',
      'assistant_delta',
    ])
    expect((await inboxEvents()).map((e) => e.kind)).toEqual(['assistant_activity'])
    expect(mockWriteActivitySnapshot).toHaveBeenCalledTimes(1)
    expect(mockClearActivitySnapshot).toHaveBeenCalledTimes(1)
  })

  it('mirrors the live turn to the inbox so the Try Messenger pane streams it too', async () => {
    testConversations.add(CONV)
    try {
      assistantMock.runAssistantTurn.mockImplementation(streamOnce)
      await runAssistantTurnForConversation(CONV)
    } finally {
      testConversations.clear()
    }
    const kinds = (await inboxEvents()).map((e) => e.kind)
    expect(kinds).toContain('assistant_activity')
    expect(kinds).toContain('assistant_delta')
  })

  it("keeps a real customer's live turn off the inbox channel", async () => {
    assistantMock.runAssistantTurn.mockImplementation(streamOnce)
    await runAssistantTurnForConversation(CONV)
    const kinds = (await inboxEvents()).map((e) => e.kind)
    expect(kinds).not.toContain('assistant_delta')
    expect(kinds).not.toContain('assistant_activity')
  })
})

describe('runAssistantTurnForConversation activity snapshot', () => {
  it('mirrors activity and clears the same request', async () => {
    assistantMock.runAssistantTurn.mockImplementation(
      async (input: { onActivity: (a: unknown) => void }) => {
        input.onActivity({ kind: 'thinking' })
        return answered({})
      }
    )
    await runAssistantTurnForConversation(CONV)

    expect(mockWriteActivitySnapshot).toHaveBeenCalledWith(
      CONV,
      expect.objectContaining({ kind: 'assistant_activity', status: 'thinking' }),
      expect.objectContaining({ requestId: expect.any(String), startedAt: stableTurn.startedAt })
    )
    const owner = mockWriteActivitySnapshot.mock.calls[0][2]
    expect(mockClearActivitySnapshot).toHaveBeenCalledWith(CONV, owner.requestId)
  })

  it('clears the snapshot once the reply lands (answer/offer path)', async () => {
    assistantMock.runAssistantTurn.mockResolvedValue(answered({}))
    await runAssistantTurnForConversation(CONV)
    expect(mockClearActivitySnapshot).toHaveBeenCalledWith(CONV, expect.any(String))
  })

  // A stream that opens the moment the reply is published must not replay a
  // stale "Thinking..." under the answer: the snapshot is gone before any
  // reply or hand-off message is written.
  it('clears the snapshot before the reply is persisted', async () => {
    const insertedAtClear: number[] = []
    mockClearActivitySnapshot.mockImplementation(async () => {
      insertedAtClear.push(insertedMessages.length)
    })
    assistantMock.runAssistantTurn.mockImplementation(
      async (input: { onActivity: (a: unknown) => void }) => {
        input.onActivity({ kind: 'thinking' })
        return answered({})
      }
    )
    try {
      await runAssistantTurnForConversation(CONV)
    } finally {
      mockClearActivitySnapshot.mockImplementation(async () => {})
    }
    expect(insertedMessages.length).toBeGreaterThan(0)
    expect(insertedAtClear[0]).toBe(0)
  })

  it('clears the snapshot before the failure floor posts its hand-off message', async () => {
    const insertedAtClear: number[] = []
    mockClearActivitySnapshot.mockImplementation(async () => {
      insertedAtClear.push(insertedMessages.length)
    })
    assistantMock.runAssistantTurn.mockRejectedValue(new Error('provider exhausted'))
    try {
      await runAssistantTurnForConversation(CONV)
    } finally {
      mockClearActivitySnapshot.mockImplementation(async () => {})
    }
    expect(insertedMessages).toHaveLength(1)
    expect(insertedAtClear[0]).toBe(0)
    expect(lines.join()).toContain('assistant turn failed')
    expect(lines.join()).not.toContain('provider exhausted')
  })

  it('clears the snapshot only after every in-flight snapshot write has landed', async () => {
    const order: string[] = []
    let releaseWrite!: () => void
    mockWriteActivitySnapshot.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseWrite = () => {
            order.push('write')
            resolve()
          }
        })
    )
    mockClearActivitySnapshot.mockImplementation(async () => {
      order.push('clear')
    })
    assistantMock.runAssistantTurn.mockImplementation(
      async (input: { onActivity: (a: unknown) => void }) => {
        input.onActivity({ kind: 'thinking' })
        return answered({})
      }
    )
    try {
      const turn = runAssistantTurnForConversation(CONV)
      await new Promise((r) => setTimeout(r, 20))
      releaseWrite()
      await turn
    } finally {
      mockClearActivitySnapshot.mockImplementation(async () => {})
    }
    expect(order[0]).toBe('write')
    expect(order).toContain('clear')
  })

  it('clears the snapshot on the hand-off path', async () => {
    assistantMock.getLatestInvolvement.mockResolvedValue(involvementRow('active'))
    assistantMock.runAssistantTurn.mockResolvedValue(
      answered({ escalation: { ...HANDOFF_PACKET, mode: 'handoff' } })
    )
    await runAssistantTurnForConversation(CONV)
    expect(mockClearActivitySnapshot).toHaveBeenCalledWith(CONV, expect.any(String))
  })

  it('clears the snapshot when the engine suppresses on the silence rule', async () => {
    assistantMock.runAssistantTurn.mockResolvedValue({ status: 'suppressed', reason: 'silence' })
    await runAssistantTurnForConversation(CONV)
    expect(mockClearActivitySnapshot).toHaveBeenCalledWith(CONV, expect.any(String))
  })

  it('propagates cancellation without provider details or a handoff', async () => {
    assistantMock.runAssistantTurn.mockRejectedValue(
      Object.assign(new Error('private prompt'), { name: 'AbortError' })
    )
    await expect(runAssistantTurnForConversation(CONV)).rejects.toMatchObject({
      name: 'AbortError',
      message: 'AI request failed',
    })
    expect(assistantMock.recordHandoff).not.toHaveBeenCalled()
  })

  it('sanitizes the original provider failure if handoff also fails', async () => {
    assistantMock.runAssistantTurn.mockRejectedValue(
      Object.assign(new Error('private prompt'), { status: 503 })
    )
    assistantMock.recordHandoff.mockRejectedValueOnce(new Error('handoff failed'))
    await expect(runAssistantTurnForConversation(CONV)).rejects.toMatchObject({
      status: 503,
      message: 'AI request failed',
    })
  })

  it('fails over to a human handoff on a model failure: no Quinn reply, system message only', async () => {
    assistantMock.runAssistantTurn.mockRejectedValue(new Error('provider exhausted'))

    // The floor is the terminal outcome, so the orchestrator resolves rather
    // than rejecting into the caller's fire-and-forget catch.
    await expect(runAssistantTurnForConversation(CONV)).resolves.toBeUndefined()

    // The only persisted message is the visitor-visible transition marker from
    // stageAssistantHandoff — never a server-authored Quackback AI reply.
    expect(insertedMessages).toHaveLength(1)
    expect(insertedMessages[0].content).toBe('Connecting you to the team')
    expect(assistantMock.recordHandoff).toHaveBeenCalledWith(
      'assistant_involvement_1',
      'system_error',
      expect.objectContaining({ update: expect.any(Function) })
    )
    expect(mockAppendAssistantHandoffNote).not.toHaveBeenCalled()
    expect(mockEnqueueHandoff).toHaveBeenCalledWith(
      expect.objectContaining({ update: expect.any(Function) }),
      'assistant_involvement_1',
      CONV,
      null,
      'system_error',
      expect.objectContaining({ principalId: 'principal_assistant' }),
      undefined
    )
    expect(mockClearActivitySnapshot).toHaveBeenCalledWith(CONV, expect.any(String))
  })

  it.each(['a model failure', 'a requested handoff'])(
    'keeps the workflow question that started the turn after %s',
    async (kind) => {
      if (kind === 'a model failure')
        assistantMock.runAssistantTurn.mockRejectedValue(new Error('provider exhausted'))
      else
        assistantMock.runAssistantTurn.mockResolvedValue(
          answered({
            text: 'I am connecting you with a teammate now.',
            escalation: { ...HANDOFF_PACKET, mode: 'handoff' },
          })
        )
      const workflowWait = { runId: 'workflow_run_1' as const, waitSeq: 2 }
      await runAssistantTurnForConversation(CONV, { surface: 'workflow_step', workflowWait })
      expect(mockEnqueueHandoff).toHaveBeenCalledTimes(1)
      expect(mockEnqueueHandoff.mock.calls[0]).toHaveProperty('6', workflowWait)
    }
  )

  it('skips the failure-floor handoff when a human took over mid-turn', async () => {
    assistantMock.runAssistantTurn.mockRejectedValue(new Error('provider exhausted'))
    // Eligible when the turn starts, ineligible at floor time (a human replied
    // while the turn was failing).
    assistantMock.respondEligible.mockReturnValueOnce(true).mockReturnValue(false)

    await expect(runAssistantTurnForConversation(CONV)).resolves.toBeUndefined()

    expect(assistantMock.recordHandoff).not.toHaveBeenCalled()
    expect(insertedMessages).toHaveLength(0)
    expect(mockClearActivitySnapshot).toHaveBeenCalledWith(CONV, expect.any(String))
  })

  it('skips the failure-floor handoff when the conversation is already handed off', async () => {
    assistantMock.runAssistantTurn.mockRejectedValue(new Error('provider exhausted'))
    // Not handed off when the turn starts (the pre-turn handoff gate must let
    // it through), handed off by the time the floor re-checks — e.g. a
    // concurrent turn escalated while this one was failing.
    assistantMock.getLatestInvolvement
      .mockResolvedValueOnce(null)
      .mockResolvedValue(involvementRow('handed_off'))

    await expect(runAssistantTurnForConversation(CONV)).resolves.toBeUndefined()

    expect(assistantMock.recordHandoff).not.toHaveBeenCalled()
    expect(assistantMock.openInvolvement).not.toHaveBeenCalled()
    expect(insertedMessages).toHaveLength(0)
    expect(mockClearActivitySnapshot).toHaveBeenCalledWith(CONV, expect.any(String))
  })

  it('never writes or clears when the turn never starts (respond off)', async () => {
    getMessengerConfig.mockResolvedValue({ assistant: { respond: false } })
    await runAssistantTurnForConversation(CONV)
    expect(mockWriteActivitySnapshot).not.toHaveBeenCalled()
    expect(mockClearActivitySnapshot).not.toHaveBeenCalled()
  })
})

describe('runAssistantTurnForConversation Phase 2 live attribute re-check', () => {
  it('never fires when no live workflow references any AI attribute', async () => {
    mockIsFeatureEnabled.mockResolvedValue(true)
    mockGetLiveWorkflowReferencedAttributeKeys.mockResolvedValue(new Set())
    assistantMock.runAssistantTurn.mockResolvedValue(answered({}))
    await runAssistantTurnForConversation(CONV)
    await vi.waitFor(() => {
      expect(mockGetLiveWorkflowReferencedAttributeKeys).toHaveBeenCalled()
    })
    expect(mockClassifyConversationAttributes).not.toHaveBeenCalled()
  })

  it('fires with trigger live_recheck restricted to the referenced keys when referenced', async () => {
    mockIsFeatureEnabled.mockResolvedValue(true)
    mockGetLiveWorkflowReferencedAttributeKeys.mockResolvedValue(
      new Set(['issue_type', 'sentiment'])
    )
    assistantMock.runAssistantTurn.mockResolvedValue(answered({}))
    await runAssistantTurnForConversation(CONV)
    await vi.waitFor(() => {
      expect(mockClassifyConversationAttributes).toHaveBeenCalled()
    })
    expect(mockClassifyConversationAttributes).toHaveBeenCalledWith(CONV, {
      trigger: 'live_recheck',
      restrictToKeys: expect.arrayContaining(['issue_type', 'sentiment']),
    })
  })

  it('never fires when the silence rule mutes the turn (a human is handling it)', async () => {
    mockIsFeatureEnabled.mockResolvedValue(true)
    mockGetLiveWorkflowReferencedAttributeKeys.mockResolvedValue(new Set(['issue_type']))
    assistantMock.respondEligible.mockReturnValue(false)
    await runAssistantTurnForConversation(CONV)
    expect(mockClassifyConversationAttributes).not.toHaveBeenCalled()
  })

  it('still fires on a hand-off turn (independent of this turn resolving as a hand-off)', async () => {
    mockIsFeatureEnabled.mockResolvedValue(true)
    mockGetLiveWorkflowReferencedAttributeKeys.mockResolvedValue(new Set(['issue_type']))
    assistantMock.getLatestInvolvement.mockResolvedValue(involvementRow('active'))
    assistantMock.runAssistantTurn.mockResolvedValue(
      answered({ escalation: { ...HANDOFF_PACKET, mode: 'handoff' } })
    )
    await runAssistantTurnForConversation(CONV)
    await vi.waitFor(() => {
      expect(mockClassifyConversationAttributes).toHaveBeenCalled()
    })
  })

  it('a re-check failure never propagates into the turn', async () => {
    mockIsFeatureEnabled.mockResolvedValue(true)
    mockGetLiveWorkflowReferencedAttributeKeys.mockResolvedValue(new Set(['issue_type']))
    mockClassifyConversationAttributes.mockRejectedValue(new Error('classification boom'))
    assistantMock.runAssistantTurn.mockResolvedValue(answered({}))
    await expect(runAssistantTurnForConversation(CONV)).resolves.toBeUndefined()
  })
})
