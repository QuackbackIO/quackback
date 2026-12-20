/**
 * Reporter snapshot loaders against a real database (rolled back per test):
 * the snapshot keys are the user attributes that have a live conversation
 * attribute with the same key, and the person's values come from user.metadata.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { createId, type PrincipalId, type UserId } from '@quackback/ids'

process.env.BASE_URL = 'https://quackback.test'
process.env.SECRET_KEY ||= 'x'.repeat(32)

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  conversationAttributeDefinitions,
  principal,
  user,
  userAttributeDefinitions,
} from '@/lib/server/db'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

import {
  loadConversationSnapshot,
  loadPrincipalMetadata,
  loadSnapshotTargets,
} from '../reporter-snapshot'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db
      .select({ key: conversationAttributeDefinitions.key })
      .from(conversationAttributeDefinitions)
      .limit(0)
    await db.select({ key: userAttributeDefinitions.key }).from(userAttributeDefinitions).limit(0)
  },
})

async function seedPerson(metadata: Record<string, unknown>): Promise<PrincipalId> {
  const userId = createId('user') as UserId
  const principalId = createId('principal') as PrincipalId
  await testDb.insert(user).values({
    id: userId,
    name: 'Player',
    email: `${userId}@example.test`,
    metadata: JSON.stringify(metadata),
  })
  await testDb
    .insert(principal)
    .values({ id: principalId, userId, role: 'user', type: 'user', createdAt: new Date() })
  return principalId
}

async function seedDefinitions(): Promise<void> {
  for (const [key, type] of [
    ['ipc_station', 'string'],
    ['ipc_seen_at', 'date'],
    ['plan', 'string'],
  ] as const) {
    await testDb
      .insert(userAttributeDefinitions)
      .values({ id: createId('user_attr'), key, label: key, type })
  }
  await testDb.insert(conversationAttributeDefinitions).values([
    { id: createId('conversation_attribute'), key: 'ipc_station', label: 'PC', fieldType: 'text' },
    {
      id: createId('conversation_attribute'),
      key: 'ipc_seen_at',
      label: 'Seen at',
      fieldType: 'date',
    },
    // A conversation attribute with no matching user attribute: not a target.
    { id: createId('conversation_attribute'), key: 'topic', label: 'Topic', fieldType: 'text' },
    // Archived: not a target.
    {
      id: createId('conversation_attribute'),
      key: 'plan',
      label: 'Plan',
      fieldType: 'text',
      archivedAt: new Date(),
    },
  ])
}

describe.skipIf(!fixture.available)('reporter snapshot loaders (real DB, rolled back)', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('targets only live conversation attributes that match a user attribute', async () => {
    await seedDefinitions()
    const keys = (await loadSnapshotTargets()).map((t) => t.key).sort()
    expect(keys).toEqual(['ipc_seen_at', 'ipc_station'])
  })

  it("reads the person's metadata through their principal", async () => {
    const principalId = await seedPerson({ ipc_station: 'PC-07' })
    expect(JSON.parse((await loadPrincipalMetadata(principalId))!)).toEqual({
      ipc_station: 'PC-07',
    })
  })

  it('builds the conversation snapshot from both', async () => {
    await seedDefinitions()
    const principalId = await seedPerson({
      ipc_station: 'PC-07',
      ipc_seen_at: '2026-11-30T02:59:00.000Z',
      plan: 'pro',
    })
    const snapshot = await loadConversationSnapshot(principalId)
    expect(Object.keys(snapshot).sort()).toEqual(['ipc_seen_at', 'ipc_station'])
    expect(snapshot.ipc_station).toMatchObject({ v: 'PC-07', src: 'workflow' })
  })

  it('is empty when no keys match', async () => {
    const principalId = await seedPerson({ ipc_station: 'PC-07' })
    expect(await loadConversationSnapshot(principalId)).toEqual({})
  })
})
