/**
 * Live inbox updates for a removed teammate's conversation. Writers publish the
 * stored owner; the inbox publish reads a removed teammate as no owner before
 * the stream's scope gate sees the frame. So a teammate whose scope holds the
 * Unassigned queue (and so listed the conversation) is told when it leaves
 * their scope, the same as for any unassigned conversation. Service owners are
 * left as they are.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PrincipalId } from '@quackback/ids'
import { createDbTestFixture } from '@/lib/server/__tests__/db-test-fixture'
import type { Actor } from '@/lib/server/policy/types'
import {
  SCOPED_KEYS,
  seedConversation,
  seedPerson,
  type SeededPerson,
} from '@/lib/server/__tests__/scope-seed'

const sent = vi.hoisted(() => [] as Array<{ payload: unknown; meta: unknown }>)

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/realtime/pubsub', () => ({
  publish: vi.fn(),
  publishAsync: vi.fn(async (channel: string, payload: unknown, meta?: unknown) => {
    if (channel === 'conversation:inbox') sent.push({ payload, meta })
  }),
}))
vi.mock('@/lib/server/cache', async (original) => ({
  ...(await original<typeof import('@/lib/server/cache')>()),
  cacheDel: vi.fn(),
}))
vi.mock('@/lib/server/domains/principals/membership-sync', () => ({
  enqueueMembershipSync: vi.fn(async () => {}),
}))
vi.mock('@/lib/server/domains/conversation/conversation.webhooks', () => ({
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

import { removeTeamMember } from '@/lib/server/domains/principals/principal.service'
import { assignConversation } from '@/lib/server/domains/conversation/conversation.service'
import { inboxPublishesSettled } from '../inbox-publish'
import { createInboxScopeGate } from '../inbox-scope-gate'

const fixture = await createDbTestFixture()

let admin: SeededPerson
let colleague: SeededPerson
let scoped: SeededPerson

function adminActor(): Actor {
  return { principalId: admin.id, principalType: 'user', role: 'admin', segmentIds: new Set() }
}

/** What the stream sends a teammate whose scope is their own work and the Unassigned queue. */
function scopedStream() {
  const forwarded: string[] = []
  const removals: unknown[] = []
  const gate = createInboxScopeGate({
    actor: {
      principalId: scoped.id,
      principalType: 'user',
      role: 'member',
      segmentIds: new Set(),
      permissions: new Set(SCOPED_KEYS),
    },
    teamIds: new Set(),
    load: async () => ({ permissions: new Set(SCOPED_KEYS), teamIds: new Set() }),
    runReload: (body) => body(),
    forward: (m) => forwarded.push(m),
    sendEvent: (name, data) => {
      if (name === 'inbox_item_removed') removals.push(data)
    },
    close: () => {},
  })
  return { gate, forwarded, removals }
}

/** Run every frame published for the item through a scoped teammate's stream. */
function deliverToScoped(frames: Array<{ payload: unknown; meta: unknown }>) {
  const stream = scopedStream()
  for (const f of frames) stream.gate.onInboxFrame(JSON.stringify(f.payload), f.meta)
  return stream
}

/** The frame carrying the conversation itself (an assignment also posts a notice). */
function conversationFrame(frames: Array<{ payload: unknown; meta: unknown }>) {
  const found = frames.filter((f) => (f.payload as { kind?: string }).kind === 'conversation')
  expect(found).toHaveLength(1)
  return found[0]
}

async function framesFor(conversationId: string) {
  await inboxPublishesSettled()
  return sent.filter((f) => (f.meta as { id?: string } | undefined)?.id === conversationId)
}

beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
  sent.length = 0
  admin = await seedPerson('admin', 'admin')
  colleague = await seedPerson('colleague', 'member')
  scoped = await seedPerson('scoped', 'member', { keys: SCOPED_KEYS })
})
afterEach(async () => {
  await inboxPublishesSettled()
  await fixture.rollback()
})
afterAll(fixture.close)

describe('live updates for the conversations of a removed teammate', () => {
  it('a scoped teammate who listed it under Unassigned is told when it is assigned away', async () => {
    const leaving = await seedPerson('leaving', 'member')
    const { conversation } = await seedConversation({ assignee: leaving.id })
    await removeTeamMember(leaving.id, admin.id)
    await inboxPublishesSettled()
    sent.length = 0

    await assignConversation(conversation.id, colleague.id, adminActor())

    const frames = await framesFor(conversation.id)
    const stream = deliverToScoped(frames)
    expect(stream.forwarded).toEqual([])
    expect(stream.removals).toEqual([
      { kind: 'inbox_item_removed', itemKind: 'conversation', id: conversation.id },
    ])
    // The previous owner went out as none; the stored owner was the removed teammate.
    expect(conversationFrame(frames).meta).toMatchObject({
      assigneePrincipalId: colleague.id,
      prev: { assigneePrincipalId: null, teamId: null },
    })
  })

  it('a revoked key keeps owning its conversation, so the scoped teammate never held it', async () => {
    const revokedKey = await seedPerson('revoked-key', 'user', { type: 'service' })
    const { conversation } = await seedConversation({ assignee: revokedKey.id })

    await assignConversation(conversation.id, colleague.id, adminActor())

    const frames = await framesFor(conversation.id)
    expect(conversationFrame(frames).meta).toMatchObject({
      prev: { assigneePrincipalId: revokedKey.id as PrincipalId },
    })
    const stream = deliverToScoped(frames)
    expect(stream.forwarded).toEqual([])
    expect(stream.removals).toEqual([])
  })
})
