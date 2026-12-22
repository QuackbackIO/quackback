import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { settings } from '@/lib/server/db'
import { PERMISSIONS } from '@/lib/shared/permissions'
import type { ApiKeyScope } from '@/lib/shared/api-key-scopes'
import { Route } from '@/routes/api/v1/settings/email/spam-filter'
import { personalContext } from './personal-context'
import { readSpamFilter } from '../spam-filter'

const lookup = vi.hoisted(() => ({ key: vi.fn(), authority: vi.fn() }))
vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))
vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
}))
vi.mock('@/lib/server/domains/api-keys/api-key.service', () => ({ verifyApiKey: lookup.key }))
vi.mock('@/lib/server/domains/api-keys/api-key-authority', () => ({
  resolveApiKeyAuthority: lookup.authority,
}))
vi.mock('../rate-limit', () => ({
  getClientIp: () => '127.0.0.1',
  checkRateLimit: async () => ({ allowed: true }),
}))

const fixture = await createDbTestFixture()
const grants = {
  GET: ['read:settings', 'read:chat', 'read:access'],
  PUT: ['write:settings', 'write:chat', 'write:access'],
} satisfies Record<string, ApiKeyScope[]>
type Method = keyof typeof grants
type Handler = (event: { request: Request }) => Promise<Response>
const handlers = (
  Route as unknown as { options: { server: { handlers: Record<Method, Handler> } } }
).options.server.handlers
async function call(
  method: Method,
  body?: unknown,
  scopes: ApiKeyScope[] = grants[method],
  manage = true,
  kind: 'personal' | 'workspace' = 'personal'
) {
  const auth = personalContext(scopes, ...(manage ? [PERMISSIONS.SETTINGS_MANAGE] : []))
  if (kind === 'workspace') {
    auth.apiKey.kind = 'workspace'
    delete auth.scopePrincipalId
  }
  lookup.key.mockResolvedValueOnce(auth.apiKey)
  lookup.authority.mockResolvedValueOnce(auth)
  const request = new Request('https://workspace.example.org/api/v1/settings/email/spam-filter', {
    method,
    headers: { authorization: 'Bearer synthetic', 'content-type': 'application/json' },
    ...(method === 'PUT' ? { body: JSON.stringify(body) } : {}),
  })
  return handlers[method]({ request })
}
beforeEach(async () => {
  vi.resetAllMocks()
  expect(fixture.available).toBe(true)
  await fixture.begin()
  const id = createId('workspace')
  await testDb
    .insert(settings)
    .values({ id, name: 'Spam test', slug: 'test-' + id, createdAt: new Date() })
})
afterEach(() => fixture.rollback())
afterAll(() => fixture.close())

describe('spam filter API', () => {
  it('does not accept write:access from a workspace key with settings management', async () => {
    const before = await readSpamFilter()
    const response = await call(
      'PUT',
      { revision: before.revision, aiClassifier: false },
      grants.PUT,
      true,
      'workspace'
    )
    expect(response.status).toBe(403)
    expect(await readSpamFilter()).toEqual(before)
  })
  for (const method of ['GET', 'PUT'] as const) {
    it.each(grants[method])('requires %s for ' + method, async (scope) => {
      const before = await readSpamFilter()
      const response = await call(
        method,
        { revision: before.revision, aiClassifier: false },
        grants[method].filter((s) => s !== scope)
      )
      expect(response.status).toBe(403)
      expect(await readSpamFilter()).toEqual(before)
    })
    it('requires settings management for ' + method, async () => {
      const before = await readSpamFilter()
      const response = await call(
        method,
        { revision: before.revision, aiClassifier: false },
        grants[method],
        false
      )
      expect(response.status).toBe(403)
      expect(await readSpamFilter()).toEqual(before)
    })
  }
  it('returns a new revision and rejects stale changes without reverting independent fields', async () => {
    const before = await readSpamFilter()
    const loaded = await call('GET')
    expect(loaded.status).toBe(200)
    expect(await loaded.json()).toMatchObject({ data: before })
    const changed = await call('PUT', {
      revision: before.revision,
      trustedSenders: ['Staff@Example.org', 'staff@example.org'],
    })
    expect(changed.status).toBe(200)
    const current = await readSpamFilter()
    expect(current.revision).not.toBe(before.revision)
    expect(current).toMatchObject({ trustedSenders: ['staff@example.org'], aiClassifier: true })
    expect(await changed.json()).toMatchObject({ data: current })
    const stale = await call('PUT', { revision: before.revision, aiClassifier: false })
    expect(stale.status).toBe(409)
    expect(await stale.json()).toMatchObject({ error: { code: 'STALE_REVIEW' } })
    expect(await readSpamFilter()).toEqual(current)
    const saved = await call('PUT', { revision: current.revision, aiClassifier: false })
    expect(saved.status).toBe(200)
    expect(await readSpamFilter()).toMatchObject({
      trustedSenders: ['staff@example.org'],
      aiClassifier: false,
    })
  })
  it('requires a revision and a valid change', async () => {
    const before = await readSpamFilter()
    const { revision } = before
    for (const body of [
      { aiClassifier: false },
      { revision },
      { revision, trustedSenders: ['not a domain'] },
      { revision, unknown: true, aiClassifier: false },
    ]) {
      expect((await call('PUT', body)).status).toBe(400)
      expect(await readSpamFilter()).toEqual(before)
    }
  })
})
