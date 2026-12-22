/**
 * Real-DB coverage for the attribute value breakdown aggregate (C2.7 /
 * AI-ATTRIBUTES-PARITY-SPEC.md Phase 4): per-option counts including the
 * unset bucket, multi_select fan-out, envelope + legacy-bare-value handling,
 * and the date-range window filter. Runs inside the db-test-fixture rollback
 * transaction (see server/__tests__/README.md).
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { createId, type ConversationId, type PrincipalId, type UserId } from '@quackback/ids'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import type { Actor } from '@/lib/server/policy/types'
import {
  conversations,
  conversationAttributeDefinitions,
  eq,
  principal,
  user,
} from '@/lib/server/db'
import { attributeValueBreakdown } from '../attribute-reporting'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: conversations.id }).from(conversations).limit(0)
  },
})

const suffix = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

async function seedVisitor(): Promise<PrincipalId> {
  const userId = createId('user') as UserId
  const principalId = createId('principal') as PrincipalId
  await testDb.insert(user).values({ id: userId, name: `V-${suffix()}` })
  await testDb
    .insert(principal)
    .values({ id: principalId, userId, role: 'member', type: 'user', createdAt: new Date() })
  return principalId
}

describe.skipIf(!fixture.available)('attributeValueBreakdown (real DB, rolled back)', () => {
  const admin: Actor = {
    principalId: createId('principal'),
    role: 'admin',
    principalType: 'user',
    segmentIds: new Set(),
  }
  beforeEach(async () => {
    await fixture.begin()
    await testDb.insert(conversationAttributeDefinitions).values([
      { key: 'test_issue_type', label: 'Topic', fieldType: 'select' },
      { key: 'tags_topic', label: 'Tags', fieldType: 'multi_select' },
      { key: 'seats', label: 'Seats', fieldType: 'number' },
      { key: 'never_used', label: 'Unused', fieldType: 'text' },
      { key: 'note', label: 'Note', fieldType: 'text' },
    ])
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  async function seed(
    customAttributes: Record<string, unknown>,
    createdAt: Date
  ): Promise<ConversationId> {
    const visitor = await seedVisitor()
    const id = createId('conversation') as ConversationId
    await testDb.insert(conversations).values({
      id,
      visitorPrincipalId: visitor,
      channel: 'messenger',
      customAttributes,
      createdAt,
    })
    return id
  }

  const inWindow = new Date('2026-06-15T00:00:00Z')
  const from = new Date('2026-06-01T00:00:00Z')
  const to = new Date('2026-07-01T00:00:00Z')

  it('counts per option id, folding missing/null/empty into unset', async () => {
    await seed(
      { test_issue_type: { v: 'opt_billing', src: 'ai', at: inWindow.toISOString() } },
      inWindow
    )
    await seed(
      { test_issue_type: { v: 'opt_billing', src: 'teammate', at: inWindow.toISOString() } },
      inWindow
    )
    await seed(
      { test_issue_type: { v: 'opt_bug', src: 'ai', at: inWindow.toISOString() } },
      inWindow
    )
    await seed({}, inWindow) // key entirely absent
    await seed({ test_issue_type: { v: null, src: 'ai', at: inWindow.toISOString() } }, inWindow)

    const result = await attributeValueBreakdown('test_issue_type', from, to, admin)
    expect(result.unset).toBe(2)
    expect(result.values).toEqual([
      { value: 'opt_billing', count: 2 },
      { value: 'opt_bug', count: 1 },
    ])
  })

  it('unwraps a bare legacy value the same as an envelope', async () => {
    await seed({ test_issue_type: 'opt_billing' }, inWindow)

    const result = await attributeValueBreakdown('test_issue_type', from, to, admin)
    expect(result.values).toEqual([{ value: 'opt_billing', count: 1 }])
  })

  it('fans a multi_select conversation out across every selected option', async () => {
    await seed(
      { tags_topic: { v: ['opt_a', 'opt_b'], src: 'ai', at: inWindow.toISOString() } },
      inWindow
    )
    await seed({ tags_topic: { v: ['opt_b'], src: 'ai', at: inWindow.toISOString() } }, inWindow)
    await seed({ tags_topic: { v: [], src: 'ai', at: inWindow.toISOString() } }, inWindow) // empty = unset

    const result = await attributeValueBreakdown('tags_topic', from, to, admin)
    expect(result.unset).toBe(1)
    expect(result.values).toEqual([
      { value: 'opt_b', count: 2 },
      { value: 'opt_a', count: 1 },
    ])
  })

  it('counts a checkbox/number/text value by its stringified form', async () => {
    await seed({ seats: { v: 12, src: 'teammate', at: inWindow.toISOString() } }, inWindow)
    await seed({ seats: { v: 12, src: 'teammate', at: inWindow.toISOString() } }, inWindow)
    await seed({ seats: { v: 3, src: 'teammate', at: inWindow.toISOString() } }, inWindow)

    const result = await attributeValueBreakdown('seats', from, to, admin)
    expect(result.values).toEqual([
      { value: '12', count: 2 },
      { value: '3', count: 1 },
    ])
  })

  it('excludes conversations created outside the window', async () => {
    const before = new Date('2026-05-01T00:00:00Z')
    const after = new Date('2026-08-01T00:00:00Z')
    await seed(
      { test_issue_type: { v: 'opt_billing', src: 'ai', at: inWindow.toISOString() } },
      inWindow
    )
    await seed(
      { test_issue_type: { v: 'opt_billing', src: 'ai', at: before.toISOString() } },
      before
    )
    await seed({ test_issue_type: { v: 'opt_billing', src: 'ai', at: after.toISOString() } }, after)

    const result = await attributeValueBreakdown('test_issue_type', from, to, admin)
    expect(result.values).toEqual([{ value: 'opt_billing', count: 1 }])
  })

  it('returns everything as unset for a key nothing sets', async () => {
    await seed({ other_key: { v: 'x', src: 'ai', at: inWindow.toISOString() } }, inWindow)

    const result = await attributeValueBreakdown('never_used', from, to, admin)
    expect(result.unset).toBe(1)
    expect(result.values).toEqual([])
  })

  it('rejects missing and archived definitions without listing historical values', async () => {
    await seed({ deleted: 'private', archived: 'prior' }, inWindow)
    await testDb.insert(conversationAttributeDefinitions).values({
      key: 'archived',
      label: 'Archived',
      fieldType: 'text',
      archivedAt: new Date(),
    })
    for (const key of ['deleted', 'archived']) {
      await expect(attributeValueBreakdown(key, from, to, admin)).rejects.toMatchObject({
        code: 'ATTRIBUTE_NOT_FOUND',
      })
    }
  })

  it('scopes both stored values and unset counts to the inbox of the requester', async () => {
    const viewer = await seedVisitor()
    const other = await seedVisitor()
    for (const [owner, value] of [
      [viewer, 'visible'],
      [other, 'private'],
      [other, null],
    ] as const) {
      const id = await seed({ note: value }, inWindow)
      await testDb
        .update(conversations)
        .set({ assignedAgentPrincipalId: owner })
        .where(eq(conversations.id, id))
    }
    await seed({}, inWindow)
    const member: Actor = {
      principalId: viewer,
      role: 'member',
      principalType: 'user',
      segmentIds: new Set(),
      permissions: new Set(['conversation.view', 'analytics.view']),
    }
    const personal: Actor = {
      ...member,
      principalType: 'service',
      principalId: createId('principal'),
      scopePrincipalId: viewer,
    }
    for (const actor of [member, personal]) {
      expect(await attributeValueBreakdown('note', from, to, actor)).toEqual({
        unset: 1,
        values: [{ value: 'visible', count: 1 }],
      })
    }
    expect(await attributeValueBreakdown('note', from, to, admin)).toEqual({
      unset: 2,
      values: [
        { value: 'private', count: 1 },
        { value: 'visible', count: 1 },
      ],
    })
  })

  it('counts a repeated choice once and folds empty or malformed selections into unset', async () => {
    await seed({ tags_topic: ['opt_a', 'opt_a', null] }, inWindow)
    await seed({ tags_topic: [null, '', {}] }, inWindow)
    await seed({ tags_topic: {} }, inWindow)
    expect(await attributeValueBreakdown('tags_topic', from, to, admin)).toEqual({
      unset: 2,
      values: [{ value: 'opt_a', count: 1 }],
    })
  })

  it('never silently truncates a high-cardinality report', async () => {
    const visitor = await seedVisitor()
    await testDb.insert(conversations).values(
      Array.from({ length: 200 }, (_, i) => ({
        visitorPrincipalId: visitor,
        channel: 'messenger' as const,
        customAttributes: { note: 'value-' + i },
        createdAt: inWindow,
      }))
    )
    await seed({}, inWindow)
    const result = await attributeValueBreakdown('note', from, to, admin)
    expect(result.values).toHaveLength(200)
    expect(result.unset).toBe(1)
    await seed({ note: 'one more' }, inWindow)
    await expect(attributeValueBreakdown('note', from, to, admin)).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      cause: { reason: 'ATTRIBUTE_VALUE_LIMIT', limit: 200 },
    })
  })
})
