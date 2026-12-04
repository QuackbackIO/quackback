/**
 * The workspace email switches at fan-out: the notification resolver drops the
 * email targets of a purpose the workspace turned off and keeps every other
 * target, the bell included. The builders are stubbed; the switch read is
 * stubbed per purpose, so a purpose the test did not turn off stays on.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  off: new Set<string>(),
  asked: [] as string[],
  subscriber: [] as unknown[],
  resolved: [] as unknown[],
  replied: [] as unknown[],
}))

vi.mock('@/lib/server/domains/settings/settings.email-switches', () => ({
  isEmailPurposeOn: async (purpose: string) => {
    h.asked.push(purpose)
    return !h.off.has(purpose)
  },
}))
vi.mock('../hook-context', () => ({
  buildHookContext: async () => ({ portalBaseUrl: 'https://p', workspaceName: 'W' }),
}))
vi.mock('../targets', () => {
  const none = async () => null
  const empty = async () => []
  return {
    SUBSCRIBER_EVENT_TYPES: ['post.status_changed', 'comment.created', 'changelog.published'],
    MENTION_EVENT_TYPES: ['post.mentioned'],
    getSubscriberTargets: async () => h.subscriber,
    getMentionTargets: empty,
    getChangelogSubscriberTargets: empty,
    getStatusSubscriberTargets: empty,
    getConversationAssignedTargets: none,
    getTicketAssignedTargets: none,
    getPostOwnerAssignedTargets: none,
    getAssistantHandedOffTargets: none,
    getConversationNoteMentionedTargets: none,
    getTicketStatusChangedTargets: none,
    getTicketRepliedTargets: none,
    getTicketNoteAddedTargets: none,
    getTicketExternalStatusChangedTargets: none,
    getMessageCreatedTargets: none,
    getTicketCreatedEmailTargets: empty,
    getTicketRepliedEmailTargets: async () => h.replied,
    getTicketResolvedEmailTargets: async () => h.resolved,
    getTicketAssignedEmailTargets: empty,
    getTicketDueTargets: none,
    getTicketDueEmailTargets: empty,
    getTicketSubscriberAddedTargets: none,
    getTicketSharedEmailTargets: empty,
    getPostSubscriberAddedTargets: none,
    getSlaEmailTargets: empty,
    getConversationNoteMentionedEmailTargets: empty,
    getModerationDecisionTargets: empty,
  }
})

import { createId } from '@quackback/ids'
import { notificationResolver } from '../resolvers/notification.resolver'
import { emailPurposeOfTarget } from '../email-switch-filter'
import type { DomainEvent } from '../envelope'

function evt(type: string): DomainEvent {
  return {
    eventId: createId('event'),
    seq: 1n,
    type,
    entityType: 'post',
    entityId: createId('post'),
    actorType: 'user',
    payload: {},
    context: { depth: 0 },
    schemaVersion: 1,
    occurredAt: new Date(),
  }
}

const email = (to: string, config: Record<string, unknown> = {}) => ({
  type: 'email',
  target: { email: to },
  config,
})
const bell = (to: string) => ({ type: 'notification', target: { principalIds: [to] }, config: {} })

beforeEach(() => {
  h.off = new Set()
  h.asked = []
  h.subscriber = [email('a@x.test'), email('b@x.test'), bell('principal_a')]
  h.resolved = [
    email('customer@x.test', { kind: 'status_resolved', purpose: 'tickets.resolved' }),
    email('watcher@x.test', { kind: 'status_resolved', purpose: 'tickets.resolved_watching' }),
  ]
  h.replied = []
})

describe('email switches at fan-out', () => {
  it('drops the emails of a purpose turned off and keeps the bell', async () => {
    h.off.add('feedback.new_comment')
    const out = await notificationResolver.resolve(evt('comment.created'))
    expect(out).toEqual([bell('principal_a')])
  })

  it('keeps every target when the purpose is on', async () => {
    h.off.add('feedback.status_update')
    const out = await notificationResolver.resolve(evt('comment.created'))
    expect(out).toHaveLength(3)
    expect(h.asked).toEqual(['feedback.new_comment'])
  })

  it('decides per target: the customer copy goes, the watching teammate copy stays', async () => {
    h.off.add('tickets.resolved')
    const out = await notificationResolver.resolve(evt('ticket.status_changed'))
    expect(out.map((t) => (t.target as { email: string }).email)).toEqual(['watcher@x.test'])
  })

  it('places a ticket email built without a purpose by its copy and audience', async () => {
    h.off.add('tickets.reply')
    h.replied = [
      email('customer@x.test', { kind: 'reply', fromDisplayName: 'Acme' }),
      email('teammate@x.test', { kind: 'reply' }),
    ]
    const out = await notificationResolver.resolve(evt('ticket.replied'))
    expect(out.map((t) => (t.target as { email: string }).email)).toEqual(['customer@x.test'])
    expect(h.asked.sort()).toEqual(['support.team_reply', 'tickets.reply'])
  })

  it('does not read the switches for an event with no email targets', async () => {
    h.subscriber = [bell('principal_a')]
    await notificationResolver.resolve(evt('comment.created'))
    expect(h.asked).toEqual([])
  })
})

describe('emailPurposeOfTarget', () => {
  it.each([
    ['post.status_changed', {}, 'feedback.status_update'],
    ['comment.mentioned', {}, 'feedback.mention'],
    ['comment.rejected', { item: 'comment' }, 'feedback.moderation_decision'],
    ['conversation.note_mentioned', {}, 'support.note_mention'],
    ['changelog.published', {}, 'changelog.new_entry'],
    ['status.maintenance_scheduled', {}, 'status.incident_or_maintenance'],
    ['sla.breached', { kind: 'sla_breach' }, 'support.sla_breach'],
    ['ticket.created', { kind: 'created', fromDisplayName: 'Acme' }, 'tickets.received'],
    ['ticket.assigned', { kind: 'assigned_team' }, 'tickets.assigned'],
    ['post.created', {}, null],
  ])('%s %j sends for %s', (type, config, purpose) => {
    expect(emailPurposeOfTarget(type, config)).toBe(purpose)
  })
})
