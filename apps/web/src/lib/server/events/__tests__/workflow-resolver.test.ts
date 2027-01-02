import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({
  eventToWorkflowTrigger: vi.fn(),
  hasAnyLiveWorkflow: vi.fn(),
  enqueueWorkflowDispatch: vi.fn(),
}))
vi.mock('@/lib/server/domains/workflows/event-trigger', () => ({
  eventToWorkflowTrigger: h.eventToWorkflowTrigger,
}))
vi.mock('@/lib/server/domains/workflows/workflow.service', () => ({
  hasAnyLiveWorkflow: h.hasAnyLiveWorkflow,
}))
vi.mock('@/lib/server/domains/workflows/workflow-dispatch-queue', () => ({
  enqueueWorkflowDispatch: h.enqueueWorkflowDispatch,
}))

import { createId } from '@quackback/ids'
import { workflowTriggerResolver } from '../resolvers/workflow.resolver'
import { webhookEventData } from '../hook-utils'
import { toLegacyEvent } from '../to-legacy-event'
import { workflowHook } from '../handlers/workflow'
import type { DomainEvent } from '../envelope'
import type { EventData } from '../types'

function evt(type: string): DomainEvent {
  return {
    eventId: createId('event'),
    seq: 1n,
    type,
    entityType: 'conversation',
    entityId: createId('conversation'),
    actorType: 'user',
    payload: {},
    context: { depth: 0 },
    schemaVersion: 1,
    occurredAt: new Date(),
  }
}
const legacy = { id: createId('event'), type: 'conversation.created' } as unknown as EventData

describe('workflow trigger resolver + hook (WO-8e)', () => {
  beforeEach(() => Object.values(h).forEach((fn) => fn.mockReset()))

  it('interestedIn is catalogue-derived (exposure.workflow)', () => {
    expect(workflowTriggerResolver.interestedIn('conversation.created')).toBe(true)
    expect(workflowTriggerResolver.interestedIn('ticket.status_changed')).toBe(true)
    // not workflow-exposed
    expect(workflowTriggerResolver.interestedIn('post.created')).toBe(false)
    expect(workflowTriggerResolver.interestedIn('changelog.published')).toBe(false)
  })

  it('yields a workflow target only when a live workflow exists', async () => {
    h.hasAnyLiveWorkflow.mockResolvedValue(true)
    expect(await workflowTriggerResolver.resolve(evt('conversation.created'))).toEqual([
      { type: 'workflow', target: {}, config: {} },
    ])
    h.hasAnyLiveWorkflow.mockResolvedValue(false)
    expect(await workflowTriggerResolver.resolve(evt('conversation.created'))).toEqual([])
  })

  it('hook enqueues dispatch when the event maps to a trigger + a live workflow exists', async () => {
    h.eventToWorkflowTrigger.mockReturnValue({ triggerType: 'conversation.created' })
    h.hasAnyLiveWorkflow.mockResolvedValue(true)
    const res = await workflowHook.run(legacy, {}, {})
    expect(res.success).toBe(true)
    expect(h.enqueueWorkflowDispatch).toHaveBeenCalledWith(legacy)
  })

  it('keeps the fallback job when the last workflow is paused before the relay runs', async () => {
    const data = { conversation: { id: 'conversation_1' }, routeAfterWorkflows: true }
    h.eventToWorkflowTrigger.mockReturnValue({ triggerType: 'conversation.created' })
    h.hasAnyLiveWorkflow.mockResolvedValue(false)
    const targets = await workflowTriggerResolver.resolve({
      ...evt('conversation.created'),
      payload: data,
    })
    expect(targets).toEqual([{ type: 'workflow', target: {}, config: {} }])
    const event = { ...legacy, data } as unknown as EventData
    expect(webhookEventData(event)).toEqual({ conversation: data.conversation })
    await workflowHook.run(event, {}, {})
    expect(h.enqueueWorkflowDispatch).toHaveBeenCalledWith(event)
  })

  it.each([null, createId('workflow_run')])(
    'keeps the active slot (%s) private to workflow jobs',
    async (handoffRunId) => {
      h.eventToWorkflowTrigger.mockReturnValue({ triggerType: 'assistant.handed_off' })
      h.hasAnyLiveWorkflow.mockResolvedValue(true)
      const data = { conversationId: createId('conversation'), reason: 'explicit_request' }
      const event: DomainEvent = {
        ...evt('assistant.handed_off'),
        payload: data,
        context: { depth: 0, handoffRunId, handoffWaitSeq: handoffRunId ? 1 : undefined },
      }
      const publicEvent = toLegacyEvent(event)
      expect(publicEvent).not.toHaveProperty('handoffRunId')
      expect(webhookEventData(publicEvent)).toEqual(data)
      const job = toLegacyEvent(event, 'workflow')
      expect(job).toHaveProperty('handoffRunId', handoffRunId)
      expect(job.data).toEqual(data)
      await workflowHook.run(job, {}, {})
      expect(h.enqueueWorkflowDispatch).toHaveBeenCalledWith(job)
    }
  )

  it('leaves the active slot unknown for a pre-upgrade handoff', () => {
    expect(toLegacyEvent(evt('assistant.handed_off'), 'workflow')).not.toHaveProperty(
      'handoffRunId'
    )
  })

  it('keeps a deferred handoff routable if the last rule is paused before delivery', async () => {
    const original = { conversationId: createId('conversation'), reason: 'explicit_request' }
    const type = 'assistant.handed_off'
    const data = { ...original, routeAfterWorkflows: true }
    h.eventToWorkflowTrigger.mockReturnValue({ triggerType: type })
    h.hasAnyLiveWorkflow.mockResolvedValue(false)
    expect(await workflowTriggerResolver.resolve({ ...evt(type), payload: data })).toEqual([
      { type: 'workflow', target: {}, config: {} },
    ])
    const event = { ...legacy, type, data } as EventData
    expect(webhookEventData(event)).toEqual(original)
    await workflowHook.run(event, {}, {})
    expect(h.enqueueWorkflowDispatch).toHaveBeenCalledWith(event)
  })

  it('relays an automated close count outside the public event body', () => {
    const data = {
      conversation: { id: 'conversation_1' },
      previousStatus: 'open',
      newStatus: 'closed',
    }
    const event = toLegacyEvent({
      ...evt('conversation.status_changed'),
      actorType: 'service',
      payload: data,
      context: { depth: 0, closeReplies: 0 },
    })
    expect(event).toMatchObject({ closeReplies: 0 })
    expect(event.data).toEqual(data)
    expect(webhookEventData(event)).toEqual(data)
    expect(toLegacyEvent(evt('conversation.status_changed'))).not.toHaveProperty('closeReplies')
  })

  it('omits the private AI confirmation from webhook and app status deliveries', () => {
    const data = {
      conversation: { id: 'conversation_1' },
      previousStatus: 'open',
      newStatus: 'closed',
    }
    const id = createId('conversation_message')
    const close: DomainEvent = {
      ...evt('conversation.status_changed'),
      actorType: 'service',
      context: { depth: 0, assistantConfirmationMessageId: id },
      payload: { ...data, assistantResolution: true },
    }
    const event = toLegacyEvent(close)
    expect(webhookEventData(event)).toEqual(data)
    expect(JSON.stringify(event)).not.toContain(id)
    const workflow = toLegacyEvent(close, 'workflow')
    expect(workflow.data).not.toHaveProperty('assistantConfirmationMessageId')
    expect(workflow).toHaveProperty('assistantConfirmationMessageId', id)
  })

  it('keeps the closing run private when delivering a status change to webhooks', () => {
    const data = {
      conversation: { id: 'conversation_1' },
      previousStatus: 'open',
      newStatus: 'closed',
    }
    const event = {
      ...legacy,
      type: 'conversation.status_changed',
      data: { ...data, workflowRunId: createId('workflow_run') },
    } as unknown as EventData
    expect(webhookEventData(event)).toEqual(data)
    expect(event.data).toHaveProperty('workflowRunId')
  })

  it('hook no-ops (no enqueue) when the event maps to no trigger', async () => {
    h.eventToWorkflowTrigger.mockReturnValue(null)
    const res = await workflowHook.run(legacy, {}, {})
    expect(res.success).toBe(true)
    expect(h.enqueueWorkflowDispatch).not.toHaveBeenCalled()
  })

  it('omits bound values from a dispatch failure', async () => {
    h.eventToWorkflowTrigger.mockReturnValue({ triggerType: 'x' })
    h.hasAnyLiveWorkflow.mockResolvedValue(true)
    h.enqueueWorkflowDispatch.mockRejectedValue(
      new Error('Failed query: select $1\nparams: private-9fb4')
    )
    expect(await workflowHook.run(legacy, {}, {})).toMatchObject({
      error: 'Failed query: select $1',
    })
  })

  it('hook asks to retry on dispatch failure', async () => {
    h.eventToWorkflowTrigger.mockReturnValue({ triggerType: 'x' })
    h.hasAnyLiveWorkflow.mockResolvedValue(true)
    h.enqueueWorkflowDispatch.mockRejectedValue(new Error('redis down'))
    const res = await workflowHook.run(legacy, {}, {})
    expect(res).toMatchObject({ success: false, shouldRetry: true })
  })
})
