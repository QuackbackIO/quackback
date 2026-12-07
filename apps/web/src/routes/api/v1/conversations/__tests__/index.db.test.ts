/**
 * Real-DB proof that GET /api/v1/conversations narrows by visitorPrincipalId
 * and companyId (the visitor's company), alone and combined. Auth is stubbed to
 * a workspace key; the route, the list query and the serializer run for real
 * inside the db-test-fixture rollback transaction.
 */
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'
import {
  createId,
  type CompanyId,
  type ConversationId,
  type PrincipalId,
  type UserId,
} from '@quackback/ids'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createFileRoute: vi.fn(() => (opts: unknown) => ({ options: opts })),
}))

vi.mock('@/lib/server/domains/api/auth', () => ({
  withApiKeyAuth: vi.fn(),
}))

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { companies, conversations, principal, user } from '@/lib/server/db'
import { ALL_PERMISSIONS } from '@/lib/shared/permissions'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { Route } from '../index'

type RouteOpts = { server: { handlers: { GET: (a: { request: Request }) => Promise<Response> } } }
const GET = (Route as unknown as { options: RouteOpts }).options.server.handlers.GET

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: conversations.id }).from(conversations).limit(0)
    await db.select({ id: companies.id }).from(companies).limit(0)
  },
})

async function seedVisitor(companyId: CompanyId | null): Promise<PrincipalId> {
  const userId = createId('user') as UserId
  const principalId = createId('principal') as PrincipalId
  await testDb.insert(user).values({ id: userId, name: `Filter visitor ${principalId}` })
  await testDb.insert(principal).values({
    id: principalId,
    userId,
    role: 'user',
    type: 'anonymous',
    companyId,
    createdAt: new Date(),
  })
  return principalId
}

async function seedConversation(visitorPrincipalId: PrincipalId): Promise<ConversationId> {
  const id = createId('conversation') as ConversationId
  await testDb.insert(conversations).values({
    id,
    visitorPrincipalId,
    channel: 'messenger',
    status: 'open',
  })
  return id
}

async function listIds(query: string): Promise<string[]> {
  const res = await GET({ request: new Request(`http://test/api/v1/conversations?${query}`) })
  expect(res.status).toBe(200)
  const body = (await res.json()) as { data: { id: string }[] }
  return body.data.map((c) => c.id).sort()
}

describe.skipIf(!fixture.available)(
  'GET /api/v1/conversations filters (real DB, rolled back)',
  () => {
    beforeEach(async () => {
      await fixture.begin()
      vi.mocked(withApiKeyAuth).mockResolvedValue({
        principalId: createId('principal') as PrincipalId,
        role: 'admin',
        permissions: new Set(ALL_PERMISSIONS),
      } as unknown as Awaited<ReturnType<typeof withApiKeyAuth>>)
    })
    afterEach(fixture.rollback)
    afterAll(fixture.close)

    it('narrows by visitorPrincipalId, companyId and both', async () => {
      const companyId = createId('company') as CompanyId
      await testDb.insert(companies).values({ id: companyId, name: 'Filter Co' })
      const memberA = await seedVisitor(companyId)
      const memberB = await seedVisitor(companyId)
      const outsider = await seedVisitor(null)
      const a = await seedConversation(memberA)
      const b = await seedConversation(memberB)
      await seedConversation(outsider)

      expect(await listIds(`visitorPrincipalId=${memberA}`)).toEqual([a])
      expect(await listIds(`companyId=${companyId}`)).toEqual([a, b].sort())
      expect(await listIds(`companyId=${companyId}&visitorPrincipalId=${memberB}`)).toEqual([b])
      expect(await listIds(`companyId=${companyId}&visitorPrincipalId=${outsider}`)).toEqual([])
    })
  }
)
