/**
 * setConversationStatus (the conversation close service used by BOTH the
 * teammate inbox close path and Quackback AI's end_conversation tool, plus workflow
 * `close` actions): when a real teammate is the one closing the conversation,
 * fire the detectOnClose classification pass (AI-ATTRIBUTES-PARITY-SPEC.md
 * Phase 1, trigger 'teammate_close'), fire-and-forget. Never fires for a
 * service actor (Quackback AI or a workflow) closing through this same function —
 * those moments are covered by their own dedicated hooks.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { ConversationId, PrincipalId } from '@quackback/ids'
import type { Actor } from '@/lib/server/policy/types'

const classifyConversationAttributes = vi.fn()
vi.mock('@/lib/server/domains/conversation-attributes/ai-classification.service', () => ({
  classifyConversationAttributes: (...a: unknown[]) => classifyConversationAttributes(...a),
}))

vi.mock('@/lib/server/realtime/conversation-channels', () => ({
  publishConversationEvent: vi.fn(),
  publishConversationMessage: vi.fn(),
  publishAgentConversationEvent: vi.fn(),
  publishConversationUpdate: vi.fn(),
  publishTyping: vi.fn(),
}))

vi.mock('../conversation.query', () => ({
  conversationToDTO: vi.fn(async (c: { id: string }) => ({ id: c.id })),
  toMessageDTO: vi.fn((m: Record<string, unknown>) => m),
  authorFromInput: vi.fn(),
  resolveAuthor: vi.fn(),
}))

vi.mock('../../workflows/workflow-silence', () => ({
  publicReplyCount: vi.fn(async () => 3),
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

let conversationRow: Record<string, unknown> = {
  id: 'conversation_1',
  customAttributes: null,
  status: 'open',
}

vi.mock('@/lib/server/db', async (importOriginal) => {
  function chain(): Record<string, unknown> {
    const c: Record<string, unknown> = {}
    let setPayload: Record<string, unknown> = {}
    c.from = () => c
    c.set = (payload: Record<string, unknown>) => {
      setPayload = payload
      return c
    }
    c.where = () => c
    c.values = (payload: Record<string, unknown>) => {
      setPayload = payload
      return c
    }
    c.for = c.limit = async () => [conversationRow]
    // update(...).set({status, ...}).where().returning() reflects the
    // requested status, matching the real UPDATE this mocks.
    c.returning = async () => [{ ...conversationRow, ...setPayload }]
    return c
  }
  return {
    ...(await importOriginal<typeof import('@/lib/server/db')>()),
    db: {
      transaction<T>(run: (tx: unknown) => Promise<T>) {
        return run({ ...this })
      },
      select: () => chain(),
      update: () => chain(),
      insert: () => chain(),
    },
    eq: vi.fn(),
    and: vi.fn(),
    isNull: vi.fn(),
  }
})

import { db } from '@/lib/server/db'
import { publicReplyCount } from '../../workflows/workflow-silence'
import { setConversationStatus } from '../conversation.service'
import { emitConversationStatusChanged } from '../conversation.webhooks'

const convId = 'conversation_1' as ConversationId

const teammateActor: Actor = {
  principalId: 'principal_teammate' as PrincipalId,
  role: 'admin',
  principalType: 'user',
  segmentIds: new Set(),
}

const serviceActor: Actor = {
  principalId: null,
  role: 'admin',
  principalType: 'service',
  segmentIds: new Set(),
}

beforeEach(() => {
  vi.clearAllMocks()
  classifyConversationAttributes.mockResolvedValue([])
  conversationRow = { id: 'conversation_1', customAttributes: null, status: 'open' }
})

describe('setConversationStatus: teammate-close classification hook', () => {
  it('classifies (trigger teammate_close) when a real teammate closes the conversation', async () => {
    await setConversationStatus(convId, 'closed', teammateActor)
    expect(publicReplyCount).not.toHaveBeenCalled()
    expect(classifyConversationAttributes).toHaveBeenCalledWith(convId, {
      trigger: 'teammate_close',
    })
  })

  it('keeps an automated close out of teammate classification', async () => {
    const origin = { workflowRunId: 'run_1' }
    await setConversationStatus(convId, 'closed', serviceActor, origin)
    expect(publicReplyCount).toHaveBeenCalledOnce()
    const tx = vi.mocked(publicReplyCount).mock.calls[0]![0]
    expect(tx).not.toBe(db)
    expect(publicReplyCount).toHaveBeenCalledWith(tx, convId)
    expect(vi.mocked(emitConversationStatusChanged).mock.calls[0]?.[4]).toBe(tx)
    expect(emitConversationStatusChanged).toHaveBeenCalledWith(
      serviceActor,
      expect.objectContaining({ status: 'closed' }),
      'open',
      { ...origin, closeReplies: 3 },
      tx
    )
    expect(classifyConversationAttributes).not.toHaveBeenCalled()
  })

  it('keeps the confirmed assistant outcome separate from an automated close', async () => {
    const origin = { assistantResolution: true as const }
    await setConversationStatus(convId, 'closed', serviceActor, origin)
    expect(publicReplyCount).not.toHaveBeenCalled()
    expect(emitConversationStatusChanged).toHaveBeenCalledWith(
      serviceActor,
      expect.objectContaining({ status: 'closed' }),
      'open',
      origin,
      expect.anything()
    )
    expect(classifyConversationAttributes).not.toHaveBeenCalled()
  })

  it('never fires when the status does not actually change to closed', async () => {
    conversationRow = { id: 'conversation_1', customAttributes: null, status: 'closed' }
    await setConversationStatus(convId, 'closed', teammateActor)
    expect(classifyConversationAttributes).not.toHaveBeenCalled()
  })

  it('never fires for a non-close status transition', async () => {
    await setConversationStatus(convId, 'snoozed', teammateActor)
    expect(classifyConversationAttributes).not.toHaveBeenCalled()
  })

  it('never lets a classification failure affect the close result', async () => {
    classifyConversationAttributes.mockRejectedValue(new Error('classifier exploded'))
    const result = await setConversationStatus(convId, 'closed', teammateActor)
    expect(result.status).toBe('closed')
  })
})
