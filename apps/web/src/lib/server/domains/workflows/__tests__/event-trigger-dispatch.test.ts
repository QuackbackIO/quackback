/**
 * Coverage for dispatchWorkflowsForEvent's interrupt-then-dispatch ordering
 * (§4.6): a reply or close interrupts pending waits BEFORE new workflows start;
 * other events don't interrupt. The dispatcher + engine are mocked so this pins
 * only the ordering + gating.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createId } from '@quackback/ids'
import type { EventData } from '@/lib/server/events/types'

const {
  dispatchWorkflowTrigger,
  interruptWaitingRuns,
  resumeWorkflowRun,
  resumeRunWaitingOnRating,
  findWaitingCustomerFacingRun,
  savedHandoffBeforeClose,
  readMessageBlockReply,
} = vi.hoisted(() => ({
  dispatchWorkflowTrigger: vi.fn(),
  interruptWaitingRuns: vi.fn(),
  resumeWorkflowRun: vi.fn(),
  resumeRunWaitingOnRating: vi.fn(),
  findWaitingCustomerFacingRun: vi.fn(),
  savedHandoffBeforeClose: vi.fn(async () => false),
  readMessageBlockReply: vi.fn(),
}))
vi.mock('../dispatcher', () => ({ dispatchWorkflowTrigger }))
vi.mock('../workflow.engine', () => ({
  interruptWaitingRuns,
  resumeWorkflowRun,
  resumeRunWaitingOnRating,
}))
// No waiting run by default: every pre-existing test in this file exercises a
// message with no parked customer-facing run to match against, so the
// resume-vs-interrupt check falls through to the interrupt path exactly as
// before it existed.
vi.mock('../dispatcher.guards', () => ({
  findWaitingCustomerFacingRun,
  savedHandoffBeforeClose,
  readMessageBlockReply,
}))
// No service principal here is a personal API key (personal-key-trigger.db.test.ts
// covers one that is), so every service actor stays automated.
vi.mock('@/lib/server/messages/reply-rule', () => ({ keyActsAsPerson: vi.fn(async () => false) }))

// Ticket triggers' own async pre-resolution (resolveTicketConversationId):
// one indexed ticket_conversations lookup, mocked at the db chain — every
// pre-existing test above never touches this (no ticket event).
const mockTicketConversationRow = vi.hoisted(() => ({
  current: null as { conversationId: string } | null,
}))
const mockDbSelect = vi.hoisted(() => vi.fn())
vi.mock('@/lib/server/db', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/server/db')>()
  return {
    ...original,
    db: { select: (...args: unknown[]) => mockDbSelect(...args) },
  }
})

import { DispatchProgress } from '../workflow-dispatch-progress'
import { dispatchWorkflowsForEvent } from '../event-trigger'

const order: string[] = []

beforeEach(() => {
  vi.clearAllMocks()
  order.length = 0
  interruptWaitingRuns.mockImplementation(async () => {
    order.push('interrupt')
  })
  dispatchWorkflowTrigger.mockImplementation(async () => {
    order.push('dispatch')
  })
  findWaitingCustomerFacingRun.mockResolvedValue(null)
  readMessageBlockReply.mockResolvedValue(null)

  mockTicketConversationRow.current = null
  mockDbSelect.mockImplementation(() => {
    const chain = {
      from: () => chain,
      where: () => chain,
      limit: async () =>
        mockTicketConversationRow.current ? [mockTicketConversationRow.current] : [],
    }
    return chain
  })
})

const base = { id: 'evt', timestamp: '2026-01-05T10:00:00Z', actor: { type: 'user' as const } }

describe('dispatchWorkflowsForEvent', () => {
  it('rechecks the customer-facing slot on retry after handling a teammate reply', async () => {
    const progress = new DispatchProgress({
      id: '1',
      leaseToken: 'two',
      payload: { progress: { wait: 'handled' } },
    })
    await dispatchWorkflowsForEvent(
      {
        ...base,
        type: 'message.created',
        data: {
          message: { conversationId: 'conversation_1', senderType: 'agent', content: 'Done' },
        },
      } as unknown as EventData,
      progress
    )
    expect(interruptWaitingRuns).not.toHaveBeenCalled()
    expect(dispatchWorkflowTrigger).toHaveBeenCalledWith(
      expect.objectContaining({ triggerType: 'message.created' }),
      { progress }
    )
  })

  it('finishes a partial interrupt without claiming the next question or cancelling the answered run', async () => {
    const progress = new DispatchProgress({
      id: '1',
      leaseToken: 'two',
      payload: { progress: { wait: 'workflow_run_answered' } },
    })
    await dispatchWorkflowsForEvent(
      {
        ...base,
        type: 'message.created',
        data: {
          message: {
            id: 'conversation_message_retry',
            conversationId: 'conversation_1',
            senderType: 'visitor',
            content: 'Yes',
          },
        },
      } as unknown as EventData,
      progress
    )
    expect(findWaitingCustomerFacingRun).not.toHaveBeenCalled()
    expect(resumeWorkflowRun).not.toHaveBeenCalled()
    expect(interruptWaitingRuns).toHaveBeenCalledWith('conversation_1', {
      visitorEventId: base.id,
      visitorMessageId: 'conversation_message_retry',
      excludeRunId: 'workflow_run_answered',
      progress,
    })
    expect(order).toEqual(['interrupt', 'dispatch'])
  })

  it('interrupts pending waits before dispatching on a message (reply)', async () => {
    await dispatchWorkflowsForEvent({
      ...base,
      type: 'message.created',
      data: { message: { conversationId: 'conversation_1', senderType: 'visitor', content: 'hi' } },
    } as unknown as EventData)
    // A visitor message never interrupts a parked assistant-wait (Phase C,
    // slice C-6) — see the dedicated describe block below.
    expect(interruptWaitingRuns).toHaveBeenCalledWith('conversation_1', {
      visitorEventId: base.id,
      excludeWaitKind: 'assistant',
    })
    expect(order).toEqual(['interrupt', 'dispatch']) // interrupt strictly first
  })

  it('does NOT interrupt on a service-authored message (Quinn/a block send) — only a human reply counts', async () => {
    // Phase C, slice C-1 regression: without this, a workflow's own
    // send_block action would self-interrupt the run that just parked,
    // since appendAssistantReply fires this same message.created event for
    // the block message it just posted.
    await dispatchWorkflowsForEvent({
      ...base,
      type: 'message.created',
      actor: { type: 'service' as const, principalId: 'principal_quinn' },
      data: {
        message: {
          id: 'conversation_message_block1',
          conversationId: 'conversation_1',
          senderType: 'agent',
          content: 'Pick one',
        },
      },
    } as unknown as EventData)
    expect(interruptWaitingRuns).not.toHaveBeenCalled()
    expect(order).toEqual(['dispatch'])
  })

  it('interrupts on a close (no parked assistant-wait to resume instead)', async () => {
    await dispatchWorkflowsForEvent({
      ...base,
      type: 'conversation.status_changed',
      data: { conversation: { id: 'conversation_2' }, newStatus: 'closed' },
    } as unknown as EventData)
    expect(findWaitingCustomerFacingRun).toHaveBeenCalledWith('conversation_2', {
      type: 'conversation.status_changed',
      id: base.id,
    })
    expect(interruptWaitingRuns).toHaveBeenCalledWith('conversation_2', {
      closeEventId: base.id,
      excludeWaitKind: undefined,
    })
    expect(order).toEqual(['interrupt', 'dispatch'])
  })

  it('a delayed Close from this run cannot answer its own assistant wait', async () => {
    const id = createId('workflow_run')
    findWaitingCustomerFacingRun.mockResolvedValue({
      id,
      cursor: { waitKind: 'assistant', waitSeq: 2 },
    })
    await dispatchWorkflowsForEvent({
      ...base,
      actor: { type: 'service' },
      type: 'conversation.status_changed',
      data: {
        conversation: { id: 'conversation_1' },
        previousStatus: 'open',
        newStatus: 'closed',
        workflowRunId: id,
      },
    } as unknown as EventData)

    expect(resumeWorkflowRun).not.toHaveBeenCalled()
    expect(order).toEqual(['interrupt', 'dispatch'])
  })

  it('does NOT interrupt on a non-close status change or other events', async () => {
    await dispatchWorkflowsForEvent({
      ...base,
      type: 'conversation.status_changed',
      data: { conversation: { id: 'conversation_3' }, newStatus: 'snoozed' },
    } as unknown as EventData)
    await dispatchWorkflowsForEvent({
      ...base,
      type: 'conversation.assigned',
      data: { conversation: { id: 'conversation_3' } },
    } as unknown as EventData)
    expect(interruptWaitingRuns).not.toHaveBeenCalled()
    expect(dispatchWorkflowTrigger).toHaveBeenCalledTimes(2)
  })

  it('dispatches assistant.handed_off (service-authored) without interrupting waits', async () => {
    await dispatchWorkflowsForEvent({
      ...base,
      type: 'assistant.handed_off',
      actor: { type: 'service' as const, principalId: 'principal_assistant' },
      data: { conversationId: 'conversation_4', reason: 'frustration' },
    } as unknown as EventData)
    expect(interruptWaitingRuns).not.toHaveBeenCalled()
    expect(dispatchWorkflowTrigger).toHaveBeenCalledWith(
      expect.objectContaining({
        triggerType: 'assistant.handed_off',
        conversationId: 'conversation_4',
        actorType: 'service',
        allowServiceActor: true,
      })
    )
  })

  it('dispatches conversation.attribute_changed (service-actored AI write) without interrupting waits, subject null for the frequency cap', async () => {
    await dispatchWorkflowsForEvent({
      ...base,
      type: 'conversation.attribute_changed',
      actor: { type: 'service' as const, principalId: 'principal_assistant' },
      data: { conversationId: 'conversation_5', key: 'plan', value: 'pro', source: 'ai' },
    } as unknown as EventData)
    expect(interruptWaitingRuns).not.toHaveBeenCalled()
    expect(dispatchWorkflowTrigger).toHaveBeenCalledWith(
      expect.objectContaining({
        triggerType: 'conversation.attribute_changed',
        conversationId: 'conversation_5',
        actorType: 'service',
        allowServiceActor: true,
        subjectPrincipalId: null,
      })
    )
  })

  it('a rating, however it arrived, resumes the csat step waiting for it, then dispatches', async () => {
    resumeRunWaitingOnRating.mockResolvedValue({ id: 'run_1', state: 'done' })
    await dispatchWorkflowsForEvent({
      ...base,
      type: 'conversation.csat_submitted',
      data: {
        conversation: { id: 'conversation_1' },
        rating: 2,
        comment: null,
        submittedAt: '2026-01-05T10:00:00.000Z',
      },
    } as unknown as EventData)
    expect(resumeRunWaitingOnRating).toHaveBeenCalledWith('conversation_1', {
      rating: 2,
      comment: null,
      submittedAt: new Date('2026-01-05T10:00:00.000Z'),
    })
    // A rating is not a reply: nothing else waiting is interrupted.
    expect(interruptWaitingRuns).not.toHaveBeenCalled()
    expect(dispatchWorkflowTrigger).toHaveBeenCalledTimes(1)
  })

  it('does nothing for a non-conversation event (no trigger, no interrupt)', async () => {
    await dispatchWorkflowsForEvent({
      ...base,
      type: 'post.created',
      data: {},
    } as unknown as EventData)
    expect(interruptWaitingRuns).not.toHaveBeenCalled()
    expect(dispatchWorkflowTrigger).not.toHaveBeenCalled()
  })

  it('propagates a dispatch failure instead of swallowing it, so the workflow-dispatch queue job can retry', async () => {
    dispatchWorkflowTrigger.mockRejectedValueOnce(new Error('transient db error'))
    await expect(
      dispatchWorkflowsForEvent({
        ...base,
        type: 'conversation.assigned',
        data: { conversation: { id: 'conversation_6' } },
      } as unknown as EventData)
    ).rejects.toThrow('transient db error')
  })

  it('propagates an interrupt failure the same way', async () => {
    interruptWaitingRuns.mockRejectedValueOnce(new Error('lock timeout'))
    await expect(
      dispatchWorkflowsForEvent({
        ...base,
        type: 'message.created',
        data: {
          message: { conversationId: 'conversation_7', senderType: 'visitor', content: 'hi' },
        },
      } as unknown as EventData)
    ).rejects.toThrow('lock timeout')
    expect(dispatchWorkflowTrigger).not.toHaveBeenCalled() // never reached — interrupt threw first
  })

  // Phase C conversational block layer (slice C-1): resume-vs-interrupt.
  describe('resume-vs-interrupt on a visitor message matching a parked input wait', () => {
    const waitingRun = {
      id: 'workflow_run_1',
      cursor: { waitKind: 'input', waitSeq: 3, blockMessageId: 'conversation_message_block1' },
    }

    it('does not use the confirmation handled by the closing turn as the next answer', async () => {
      findWaitingCustomerFacingRun.mockResolvedValue({
        ...waitingRun,
        cursor: {
          ...waitingRun.cursor,
          assistantConfirmationMessageId: 'conversation_message_reply1',
        },
      })
      await dispatchWorkflowsForEvent({
        ...base,
        type: 'message.created',
        data: {
          message: {
            id: 'conversation_message_reply1',
            conversationId: 'conversation_1',
            senderType: 'visitor',
            content: 'Solved',
          },
        },
      } as unknown as EventData)
      expect(readMessageBlockReply).not.toHaveBeenCalled()
      expect(resumeWorkflowRun).not.toHaveBeenCalled()
      expect(interruptWaitingRuns).toHaveBeenCalledWith(
        'conversation_1',
        expect.objectContaining({ visitorMessageId: 'conversation_message_reply1' })
      )
      expect(dispatchWorkflowTrigger).toHaveBeenCalledOnce()
    })

    it('resumes the run AND still interrupts every other waiting run (e.g. a sibling background idle-close timer), excluding only the resumed run', async () => {
      // SF2(b): a matched structured reply is genuine customer activity, same
      // as any other reply — it must not leave OTHER waiting runs (which
      // never touch findWaitingCustomerFacingRun, since that's scoped to the
      // one exclusive customer-facing slot) stranded. Before this fix,
      // interruptWaitingRuns was skipped entirely on this path.
      findWaitingCustomerFacingRun.mockResolvedValue(waitingRun)
      readMessageBlockReply.mockResolvedValue({
        kind: 'buttons',
        inReplyToMessageId: 'conversation_message_block1',
        buttonKey: 'yes',
      })
      resumeWorkflowRun.mockResolvedValue({
        id: 'workflow_run_1',
        workflowId: 'workflow_abc',
        subjectPrincipalId: 'principal_visitor',
        state: 'done',
      })

      await dispatchWorkflowsForEvent({
        ...base,
        type: 'message.created',
        data: {
          message: {
            id: 'conversation_message_reply1',
            conversationId: 'conversation_1',
            senderType: 'visitor',
            content: 'Yes',
          },
        },
      } as unknown as EventData)

      expect(findWaitingCustomerFacingRun).toHaveBeenCalledWith('conversation_1')
      expect(readMessageBlockReply).toHaveBeenCalledWith('conversation_message_reply1')
      expect(resumeWorkflowRun).toHaveBeenCalledWith('workflow_run_1', {
        claimEvent: 'block_engaged',
        blockAnswer: { kind: 'buttons', buttonKey: 'yes' },
        expectedWaitSeq: 3,
      })
      // The resumed run itself is excluded; every OTHER waiting run (the
      // sibling timer) still interrupts.
      expect(interruptWaitingRuns).toHaveBeenCalledWith('conversation_1', {
        visitorEventId: base.id,
        visitorMessageId: 'conversation_message_reply1',
        excludeRunId: 'workflow_run_1',
      })
      expect(order).toEqual(['interrupt', 'dispatch'])
      // The run resumed-and-finished (state 'done'): the hint is omitted (not
      // "still active"), so dispatchWorkflowTrigger's own probe evaluates
      // normally for any same-event customer-facing workflow instead of
      // trusting a stale "active" signal.
      expect(dispatchWorkflowTrigger).toHaveBeenCalledWith(
        expect.objectContaining({ conversationId: 'conversation_1' })
      )
    })

    it('passes activeCustomerFacingRunHint: true only when the resumed run is still running/waiting post-resume', async () => {
      findWaitingCustomerFacingRun.mockResolvedValue(waitingRun)
      readMessageBlockReply.mockResolvedValue({
        kind: 'buttons',
        inReplyToMessageId: 'conversation_message_block1',
        buttonKey: 'yes',
      })
      resumeWorkflowRun.mockResolvedValue({ id: 'workflow_run_1', state: 'waiting' })

      await dispatchWorkflowsForEvent({
        ...base,
        type: 'message.created',
        data: {
          message: {
            id: 'conversation_message_reply1',
            conversationId: 'conversation_1',
            senderType: 'visitor',
            content: 'Yes',
          },
        },
      } as unknown as EventData)

      expect(dispatchWorkflowTrigger).toHaveBeenCalledWith(
        expect.objectContaining({ conversationId: 'conversation_1' }),
        { activeCustomerFacingRunHint: true }
      )
    })

    it('omits the hint (does not crash) when the resume attempt no-ops (claimed/settled by something else concurrently)', async () => {
      findWaitingCustomerFacingRun.mockResolvedValue(waitingRun)
      readMessageBlockReply.mockResolvedValue({
        kind: 'buttons',
        inReplyToMessageId: 'conversation_message_block1',
        buttonKey: 'yes',
      })
      resumeWorkflowRun.mockResolvedValue(null)

      await dispatchWorkflowsForEvent({
        ...base,
        type: 'message.created',
        data: {
          message: {
            id: 'conversation_message_reply1',
            conversationId: 'conversation_1',
            senderType: 'visitor',
            content: 'Yes',
          },
        },
      } as unknown as EventData)

      expect(interruptWaitingRuns).toHaveBeenCalledWith('conversation_1', {
        visitorEventId: base.id,
        visitorMessageId: 'conversation_message_reply1',
        excludeRunId: 'workflow_run_1',
      })
      expect(dispatchWorkflowTrigger).toHaveBeenCalledWith(
        expect.objectContaining({ conversationId: 'conversation_1' })
      )
      expect(resumeWorkflowRun).toHaveBeenCalledTimes(1)
    })

    it('maps each blockReply kind to its BlockAnswer shape', async () => {
      findWaitingCustomerFacingRun.mockResolvedValue(waitingRun)
      const cases: Array<[unknown, unknown]> = [
        [
          { kind: 'collect', inReplyToMessageId: 'conversation_message_block1', value: 'a@b.com' },
          { kind: 'collect', value: 'a@b.com' },
        ],
        [
          {
            kind: 'collectReply',
            inReplyToMessageId: 'conversation_message_block1',
            value: 'thanks',
          },
          { kind: 'collectReply', value: 'thanks' },
        ],
        [
          {
            kind: 'csat',
            inReplyToMessageId: 'conversation_message_block1',
            rating: 4,
            comment: 'ok',
          },
          { kind: 'csat', rating: 4, comment: 'ok' },
        ],
      ]
      for (const [blockReply, expectedAnswer] of cases) {
        vi.clearAllMocks()
        findWaitingCustomerFacingRun.mockResolvedValue(waitingRun)
        readMessageBlockReply.mockResolvedValue(blockReply)
        await dispatchWorkflowsForEvent({
          ...base,
          type: 'message.created',
          data: {
            message: {
              id: 'conversation_message_reply1',
              conversationId: 'conversation_1',
              senderType: 'visitor',
              content: 'x',
            },
          },
        } as unknown as EventData)
        expect(resumeWorkflowRun).toHaveBeenCalledWith('workflow_run_1', {
          claimEvent: 'block_engaged',
          blockAnswer: expectedAnswer,
          expectedWaitSeq: 3,
        })
      }
    })

    it('falls through to interrupt when no customer-facing run is waiting', async () => {
      findWaitingCustomerFacingRun.mockResolvedValue(null)
      await dispatchWorkflowsForEvent({
        ...base,
        type: 'message.created',
        data: {
          message: {
            id: 'conversation_message_reply1',
            conversationId: 'conversation_1',
            senderType: 'visitor',
            content: 'hi',
          },
        },
      } as unknown as EventData)
      expect(readMessageBlockReply).not.toHaveBeenCalled() // narrow PK read never reached
      expect(resumeWorkflowRun).not.toHaveBeenCalled()
      expect(interruptWaitingRuns).toHaveBeenCalledWith('conversation_1', {
        visitorEventId: base.id,
        visitorMessageId: 'conversation_message_reply1',
        excludeWaitKind: 'assistant',
      })
    })

    it('falls through to interrupt when the waiting run is parked at a TIMER wait, not an input wait', async () => {
      findWaitingCustomerFacingRun.mockResolvedValue({
        id: 'workflow_run_1',
        cursor: { waitKind: 'timer' },
      })
      await dispatchWorkflowsForEvent({
        ...base,
        type: 'message.created',
        data: {
          message: {
            id: 'conversation_message_reply1',
            conversationId: 'conversation_1',
            senderType: 'visitor',
            content: 'hi',
          },
        },
      } as unknown as EventData)
      expect(readMessageBlockReply).not.toHaveBeenCalled()
      expect(resumeWorkflowRun).not.toHaveBeenCalled()
      expect(interruptWaitingRuns).toHaveBeenCalledWith('conversation_1', {
        visitorEventId: base.id,
        visitorMessageId: 'conversation_message_reply1',
        excludeWaitKind: 'assistant',
      })
    })

    it('falls through to interrupt on free-typed text (no blockReply at all)', async () => {
      findWaitingCustomerFacingRun.mockResolvedValue(waitingRun)
      readMessageBlockReply.mockResolvedValue(null)
      await dispatchWorkflowsForEvent({
        ...base,
        type: 'message.created',
        data: {
          message: {
            id: 'conversation_message_reply1',
            conversationId: 'conversation_1',
            senderType: 'visitor',
            content: 'just typing, not tapping a button',
          },
        },
      } as unknown as EventData)
      expect(resumeWorkflowRun).not.toHaveBeenCalled()
      expect(interruptWaitingRuns).toHaveBeenCalledWith('conversation_1', {
        visitorEventId: base.id,
        visitorMessageId: 'conversation_message_reply1',
        excludeWaitKind: 'assistant',
      })
    })

    it('falls through to interrupt on a stale/mismatched reply (a different, older block message)', async () => {
      findWaitingCustomerFacingRun.mockResolvedValue(waitingRun)
      readMessageBlockReply.mockResolvedValue({
        kind: 'buttons',
        inReplyToMessageId: 'conversation_message_SOME_OTHER_block',
        buttonKey: 'yes',
      })
      await dispatchWorkflowsForEvent({
        ...base,
        type: 'message.created',
        data: {
          message: {
            id: 'conversation_message_reply1',
            conversationId: 'conversation_1',
            senderType: 'visitor',
            content: 'Yes',
          },
        },
      } as unknown as EventData)
      expect(resumeWorkflowRun).not.toHaveBeenCalled()
      expect(interruptWaitingRuns).toHaveBeenCalledWith('conversation_1', {
        visitorEventId: base.id,
        visitorMessageId: 'conversation_message_reply1',
        excludeWaitKind: 'assistant',
      })
    })

    it('checks the manual start boundary before a teammate reply interrupts a wait', async () => {
      await dispatchWorkflowsForEvent({
        ...base,
        type: 'message.created',
        data: {
          message: {
            id: 'conversation_message_reply1',
            conversationId: 'conversation_1',
            senderType: 'agent',
            content: 'I can take it from here',
          },
        },
      } as unknown as EventData)
      expect(findWaitingCustomerFacingRun).not.toHaveBeenCalled()
      expect(interruptWaitingRuns).toHaveBeenCalledWith('conversation_1', {
        teammateEventId: base.id,
        teammateReply: true,
        excludeWaitKind: undefined,
      })
      expect(dispatchWorkflowTrigger).toHaveBeenCalledWith(
        expect.objectContaining({
          triggerType: 'message.created',
        })
      )
      expect(resumeWorkflowRun).not.toHaveBeenCalled()
    })
  })

  // Phase C conversational block layer (slice C-6): the let_assistant_answer
  // park/resume matrix — assistant.handed_off resumes down the escalated
  // edge, a close resumes down the default edge INSTEAD of interrupting that
  // run (but still interrupts every other waiting run on the conversation), a
  // visitor message never interrupts a parked assistant-wait, and a teammate
  // message does.
  describe('assistant-wait resume (let_assistant_answer)', () => {
    const assistantWaitingRun = {
      id: 'workflow_run_assistant',
      cursor: { waitKind: 'assistant', waitSeq: 4 },
    }

    it.each([
      ['vacant at handoff', '7', null, undefined, false],
      ['another run', '7', 'workflow_run_older', 2, false],
      ['empty history', '0', null, undefined, false],
      ['same question', '7', assistantWaitingRun.id, 2, true],
      ['earlier question in the same run', '7', assistantWaitingRun.id, 1, false],
      ['previous producer', '7', undefined, undefined, true],
      ['automatic workflow', undefined, null, undefined, false],
    ] as const)(
      'checks which question was transferred: %s',
      async (_, manualThroughEvent, handoffRunId, handoffWaitSeq, resume) => {
        findWaitingCustomerFacingRun.mockResolvedValue({
          ...assistantWaitingRun,
          cursor: { ...assistantWaitingRun.cursor, waitSeq: 2, manualThroughEvent },
        })
        resumeWorkflowRun.mockResolvedValue(null)
        await dispatchWorkflowsForEvent({
          ...base,
          type: 'assistant.handed_off',
          actor: { type: 'service', principalId: 'principal_assistant' },
          ...(handoffRunId !== undefined ? { handoffRunId } : {}),
          ...(handoffWaitSeq !== undefined ? { handoffWaitSeq } : {}),
          data: { conversationId: 'conversation_1', reason: 'frustration' },
        } as unknown as EventData)
        expect(resumeWorkflowRun).toHaveBeenCalledTimes(resume ? 1 : 0)
        expect(interruptWaitingRuns).not.toHaveBeenCalled()
        expect(order).toEqual(['dispatch'])
      }
    )

    it('assistant.handed_off resumes the parked assistant-wait down the escalated edge, without interrupting, and logs the funnel block_engaged event', async () => {
      findWaitingCustomerFacingRun.mockResolvedValue(assistantWaitingRun)
      resumeWorkflowRun.mockResolvedValue({
        id: 'workflow_run_assistant',
        workflowId: 'workflow_abc',
        subjectPrincipalId: 'principal_visitor',
        state: 'running',
      })
      await dispatchWorkflowsForEvent({
        ...base,
        type: 'assistant.handed_off',
        actor: { type: 'service' as const, principalId: 'principal_assistant' },
        data: { conversationId: 'conversation_1', reason: 'frustration' },
      } as unknown as EventData)

      expect(findWaitingCustomerFacingRun).toHaveBeenCalledWith('conversation_1', {
        type: 'assistant.handed_off',
        id: base.id,
      })
      expect(resumeWorkflowRun).toHaveBeenCalledWith('workflow_run_assistant', {
        assistantOutcome: 'escalated',
        claimEvent: 'block_engaged',
        resumedHandoff: true,
        expectedWaitSeq: 4,
      })
      expect(interruptWaitingRuns).not.toHaveBeenCalled()
      expect(order).toEqual(['dispatch']) // the assistant.handed_off trigger itself still dispatches
    })

    it('passes the resolution event ID to the parked run lookup', async () => {
      findWaitingCustomerFacingRun.mockResolvedValue(assistantWaitingRun)
      resumeWorkflowRun.mockResolvedValue({ ...assistantWaitingRun, state: 'done' })
      await dispatchWorkflowsForEvent({
        ...base,
        type: 'assistant.resolved',
        actor: { type: 'service' },
        data: { conversationId: 'conversation_1', outcome: 'resolved_confirmed' },
      })

      expect(findWaitingCustomerFacingRun).toHaveBeenCalledExactlyOnceWith('conversation_1', {
        type: 'assistant.resolved',
        id: base.id,
      })
      expect(resumeWorkflowRun).toHaveBeenCalledExactlyOnceWith(assistantWaitingRun.id, {
        assistantOutcome: 'resolved',
        expectedWaitSeq: 4,
        claimEvent: undefined,
      })
      expect(interruptWaitingRuns).not.toHaveBeenCalled()
      expect(order).toEqual(['dispatch'])
    })

    it.each(['teammate', 'workflow'] as const)(
      'a %s close cannot claim the AI confirmation message',
      async (source) => {
        findWaitingCustomerFacingRun.mockResolvedValue(assistantWaitingRun)
        resumeWorkflowRun.mockResolvedValue({
          id: assistantWaitingRun.id,
          workflowId: 'workflow_abc',
          subjectPrincipalId: 'principal_visitor',
          state: 'running',
        })
        await dispatchWorkflowsForEvent({
          ...base,
          actor: source === 'teammate' ? base.actor : { type: 'service' },
          type: 'conversation.status_changed',
          assistantConfirmationMessageId: 'conversation_message_reply1',
          data: {
            conversation: { id: 'conversation_1' },
            previousStatus: 'open',
            newStatus: 'closed',
            assistantResolution: true,
            ...(source === 'workflow' ? { workflowRunId: 'workflow_run_other' } : {}),
          },
        } as unknown as EventData)
        expect(resumeWorkflowRun).toHaveBeenCalledOnce()
        expect(resumeWorkflowRun.mock.calls[0][1]).not.toHaveProperty(
          'assistantConfirmationMessageId'
        )
      }
    )

    it.each([
      ['spam', {}, 'escalated'],
      ['the AI closing tool', { assistantResolution: true }, 'resolved'],
      [
        'the AI closing tool after a visitor reply',
        {
          assistantResolution: true,
          assistantConfirmationMessageId: 'conversation_message_reply1',
        },
        'resolved',
      ],
    ] as const)(
      'a close by %s selects the assistant outcome without counting engagement',
      async (_source, attribution, expected) => {
        findWaitingCustomerFacingRun.mockResolvedValue({
          ...assistantWaitingRun,
          cursor: { ...assistantWaitingRun.cursor, waitStartedAt: base.timestamp },
        })
        resumeWorkflowRun.mockResolvedValue({
          id: assistantWaitingRun.id,
          workflowId: 'workflow_abc',
          subjectPrincipalId: 'principal_visitor',
          state: 'running',
        })
        // The actor alone cannot distinguish a spam close from a solved chat.
        await dispatchWorkflowsForEvent({
          ...base,
          actor: { type: 'service' },
          type: 'conversation.status_changed',
          ...('assistantConfirmationMessageId' in attribution
            ? { assistantConfirmationMessageId: attribution.assistantConfirmationMessageId }
            : {}),
          data: {
            ...('assistantResolution' in attribution ? { assistantResolution: true as const } : {}),
            conversation: {
              id: 'conversation_1',
              status: 'closed',
              channel: 'messenger',
              priority: 'none',
            },
            previousStatus: 'open',
            newStatus: 'closed',
          },
        })

        expect(findWaitingCustomerFacingRun).toHaveBeenCalledExactlyOnceWith('conversation_1', {
          type: 'conversation.status_changed',
          id: base.id,
        })
        expect(savedHandoffBeforeClose).not.toHaveBeenCalled()
        expect(resumeWorkflowRun).toHaveBeenCalledExactlyOnceWith(assistantWaitingRun.id, {
          assistantOutcome: expected,
          ...('assistantConfirmationMessageId' in attribution
            ? { assistantConfirmationMessageId: 'conversation_message_reply1' }
            : {}),
          claimEvent: undefined,
          expectedWaitSeq: 4,
        })
        expect(interruptWaitingRuns).toHaveBeenCalledWith('conversation_1', {
          closeEventId: base.id,
          excludeRunId: assistantWaitingRun.id,
        })
        expect(order).toEqual(['interrupt', 'dispatch'])
      }
    )

    it('a pending transfer keeps only its own wait when a teammate closes', async () => {
      findWaitingCustomerFacingRun.mockResolvedValue({
        ...assistantWaitingRun,
        cursor: { ...assistantWaitingRun.cursor, waitStartedAt: base.timestamp },
      })
      savedHandoffBeforeClose.mockResolvedValueOnce(true)
      await dispatchWorkflowsForEvent({
        ...base,
        type: 'conversation.status_changed',
        data: { conversation: { id: 'conversation_1' }, newStatus: 'closed' },
      } as unknown as EventData)
      expect(savedHandoffBeforeClose).toHaveBeenCalledWith('conversation_1', base.id, {
        runId: assistantWaitingRun.id,
        waitSeq: 4,
      })
      expect(resumeWorkflowRun).not.toHaveBeenCalled()
      expect(interruptWaitingRuns).toHaveBeenCalledWith('conversation_1', {
        closeEventId: base.id,
        excludeRunId: assistantWaitingRun.id,
      })
      expect(order).toEqual(['interrupt', 'dispatch'])
    })

    it('a close resumes the parked assistant-wait down the default edge INSTEAD of interrupting it, but still interrupts every other waiting run, and does NOT log the funnel event', async () => {
      findWaitingCustomerFacingRun.mockResolvedValue(assistantWaitingRun)
      // A close still claims/resumes the run (resumed is truthy) — the point
      // of this test is that 'resolved' must not count as engagement even so.
      resumeWorkflowRun.mockResolvedValue({
        id: 'workflow_run_assistant',
        workflowId: 'workflow_abc',
        subjectPrincipalId: 'principal_visitor',
        state: 'done',
      })
      await dispatchWorkflowsForEvent({
        ...base,
        type: 'conversation.status_changed',
        data: { conversation: { id: 'conversation_1' }, newStatus: 'closed' },
      } as unknown as EventData)

      expect(resumeWorkflowRun).toHaveBeenCalledWith('workflow_run_assistant', {
        assistantOutcome: 'resolved',
        claimEvent: undefined,
        expectedWaitSeq: 4,
      })
      // The resumed run itself is excluded; every OTHER waiting run on the
      // conversation still interrupts on close exactly as before.
      expect(interruptWaitingRuns).toHaveBeenCalledWith('conversation_1', {
        closeEventId: base.id,
        excludeRunId: 'workflow_run_assistant',
      })
      expect(order).toEqual(['interrupt', 'dispatch'])
    })

    it('a close with NO parked assistant-wait falls through to the ordinary blunt interrupt', async () => {
      findWaitingCustomerFacingRun.mockResolvedValue(null)
      await dispatchWorkflowsForEvent({
        ...base,
        type: 'conversation.status_changed',
        data: { conversation: { id: 'conversation_1' }, newStatus: 'closed' },
      } as unknown as EventData)
      expect(resumeWorkflowRun).not.toHaveBeenCalled()
      expect(interruptWaitingRuns).toHaveBeenCalledWith('conversation_1', {
        closeEventId: base.id,
        excludeWaitKind: undefined,
      })
    })

    it('a close where the parked run is an INPUT wait (not assistant): no assistantOutcome resume, ordinary interrupt', async () => {
      findWaitingCustomerFacingRun.mockResolvedValue({
        id: 'workflow_run_input',
        cursor: { waitKind: 'input', blockMessageId: 'conversation_message_block1' },
      })
      await dispatchWorkflowsForEvent({
        ...base,
        type: 'conversation.status_changed',
        data: { conversation: { id: 'conversation_1' }, newStatus: 'closed' },
      } as unknown as EventData)
      expect(resumeWorkflowRun).not.toHaveBeenCalled()
      expect(interruptWaitingRuns).toHaveBeenCalledWith('conversation_1', {
        closeEventId: base.id,
        excludeWaitKind: undefined,
      })
    })

    it('a visitor message never interrupts a parked assistant-wait: multi-turn Quinn conversations are normal', async () => {
      // No input-wait match (waitKind is 'assistant', not 'input'), so
      // tryResumeInputWait falls through — but the interrupt call itself must
      // still spare the assistant-wait row.
      findWaitingCustomerFacingRun.mockResolvedValue(assistantWaitingRun)
      await dispatchWorkflowsForEvent({
        ...base,
        type: 'message.created',
        data: {
          message: {
            id: 'conversation_message_reply1',
            conversationId: 'conversation_1',
            senderType: 'visitor',
            content: 'actually, one more question',
          },
        },
      } as unknown as EventData)
      expect(resumeWorkflowRun).not.toHaveBeenCalled()
      expect(interruptWaitingRuns).toHaveBeenCalledWith('conversation_1', {
        visitorEventId: base.id,
        visitorMessageId: 'conversation_message_reply1',
        excludeWaitKind: 'assistant',
      })
    })

    it('passes the teammate reply to the interrupt check for an assistant wait', async () => {
      findWaitingCustomerFacingRun.mockResolvedValue(assistantWaitingRun)
      await dispatchWorkflowsForEvent({
        ...base,
        type: 'message.created',
        data: {
          message: {
            id: 'conversation_message_reply1',
            conversationId: 'conversation_1',
            senderType: 'agent',
            content: "I'll take it from here",
          },
        },
      } as unknown as EventData)
      expect(interruptWaitingRuns).toHaveBeenCalledWith('conversation_1', {
        teammateEventId: base.id,
        teammateReply: true,
        excludeWaitKind: undefined,
      })
    })
  })

  // Ticket triggers (ticket.created / ticket.status_changed): conversation-
  // linked tickets only — the async pre-resolution (ticket_conversations
  // join) runs BEFORE eventToWorkflowTrigger builds the real trigger, and
  // dispatches straight through (no interrupt/resume machinery), mirroring
  // the unresponsive pair's own early-return branch above.
  describe('ticket triggers', () => {
    const ticketEvent = (
      type: 'ticket.created' | 'ticket.status_changed',
      extra: Record<string, unknown> = {}
    ): EventData =>
      ({
        ...base,
        type,
        data: {
          ticket: { id: 'ticket_1', number: 1, type: 'customer', priority: 'none' },
          ...(type === 'ticket.status_changed'
            ? { previousStatus: 'open', newStatus: 'closed', stage: 'new' }
            : {
                ticket: {
                  id: 'ticket_1',
                  number: 1,
                  type: 'customer',
                  priority: 'none',
                  title: 'A ticket',
                  status: 'open',
                  stage: 'new',
                  requesterPrincipalId: null,
                  companyId: null,
                  createdAt: '2026-01-05T09:00:00Z',
                  updatedAt: '2026-01-05T09:00:00Z',
                  resolvedAt: null,
                },
              }),
          ...extra,
        },
      }) as unknown as EventData

    it('dispatches straight through (no interrupt) when the ticket has a linked customer conversation', async () => {
      mockTicketConversationRow.current = { conversationId: 'conversation_linked' }
      await dispatchWorkflowsForEvent(ticketEvent('ticket.created'))
      expect(interruptWaitingRuns).not.toHaveBeenCalled()
      expect(dispatchWorkflowTrigger).toHaveBeenCalledWith(
        expect.objectContaining({
          triggerType: 'ticket.created',
          conversationId: 'conversation_linked',
        })
      )
    })

    it.each(['back_office', 'tracker'])(
      'ticket.created: skips all retries for %s',
      async (type) => {
        mockTicketConversationRow.current = null
        await dispatchWorkflowsForEvent(
          ticketEvent('ticket.created', { ticket: { id: 'ticket_1', type } })
        )
        expect(mockDbSelect).toHaveBeenCalledTimes(1)
        expect(dispatchWorkflowTrigger).not.toHaveBeenCalled()
        expect(interruptWaitingRuns).not.toHaveBeenCalled()
      }
    )

    it('ticket.created: never finds the link even after the bounded re-poll -> returns without dispatching', async () => {
      vi.useFakeTimers()
      try {
        mockTicketConversationRow.current = null
        const dispatched = dispatchWorkflowsForEvent(ticketEvent('ticket.created'))
        // 3 extra polls, ~1.5s apart (see resolveTicketConversationIdForDispatch) —
        // advance past all of them so the pending promise actually settles.
        await vi.advanceTimersByTimeAsync(1500 * 3)
        await dispatched
        expect(dispatchWorkflowTrigger).not.toHaveBeenCalled()
        expect(interruptWaitingRuns).not.toHaveBeenCalled()
        // The initial lookup + exactly 3 bounded retries, never more.
        expect(mockDbSelect).toHaveBeenCalledTimes(4)
      } finally {
        vi.useRealTimers()
      }
    })

    it('ticket.created race: the link is missing on the first lookup but present by the second poll -> dispatches', async () => {
      vi.useFakeTimers()
      try {
        // Simulates createTicketCore's event firing before its caller links the
        // conversation (§4.6 "ticket.created race" — see the module doc): the
        // very first lookup misses.
        mockTicketConversationRow.current = null
        const dispatched = dispatchWorkflowsForEvent(ticketEvent('ticket.created'))
        // Let the initial (missing) lookup run, then land the link before the
        // first retry's delay elapses.
        await vi.advanceTimersByTimeAsync(0)
        mockTicketConversationRow.current = { conversationId: 'conversation_linked' }
        await vi.advanceTimersByTimeAsync(1500)
        await dispatched
        expect(dispatchWorkflowTrigger).toHaveBeenCalledWith(
          expect.objectContaining({
            triggerType: 'ticket.created',
            conversationId: 'conversation_linked',
          })
        )
        // The initial miss + exactly one retry that found it — no third lookup.
        expect(mockDbSelect).toHaveBeenCalledTimes(2)
      } finally {
        vi.useRealTimers()
      }
    })

    it('resolves ticket.status_changed the same way, carrying the entered category', async () => {
      mockTicketConversationRow.current = { conversationId: 'conversation_linked' }
      await dispatchWorkflowsForEvent(ticketEvent('ticket.status_changed'))
      expect(dispatchWorkflowTrigger).toHaveBeenCalledWith(
        expect.objectContaining({
          triggerType: 'ticket.status_changed',
          conversationId: 'conversation_linked',
          ticketStatusCategory: 'closed',
        })
      )
    })

    it('ticket.status_changed with no linked conversation does not dispatch, with no bounded re-poll (immediate single lookup only)', async () => {
      mockTicketConversationRow.current = null
      await dispatchWorkflowsForEvent(ticketEvent('ticket.status_changed'))
      expect(dispatchWorkflowTrigger).not.toHaveBeenCalled()
      // Exactly one lookup — the ticket.created-only bounded re-poll never
      // applies here.
      expect(mockDbSelect).toHaveBeenCalledTimes(1)
    })
  })
})
