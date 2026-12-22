import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { auditLog, eq, identityProvider, settings, ssoVerifiedDomain } from '@/lib/server/db'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { personalContext } from './personal-context'
import { removeDomain } from '../identity-admin'
import { resetAuth } from '@/lib/server/auth'
import { invalidateSettingsCache } from '../../settings/settings.helpers'
import { recordAuditEventInTransaction } from '@/lib/server/audit/log'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/auth', () => ({ resetAuth: vi.fn() }))
vi.mock('../../settings/settings.helpers', async (original) => ({
  ...(await original<typeof import('../../settings/settings.helpers')>()),
  invalidateSettingsCache: vi.fn(async () => {}),
}))
vi.mock('@/lib/server/audit/log', async (original) => {
  const lib = await original<typeof import('@/lib/server/audit/log')>()
  return { ...lib, recordAuditEventInTransaction: vi.fn(lib.recordAuditEventInTransaction) }
})

const fixture = await createDbTestFixture()
if (fixture.available) {
  beforeEach(async () => {
    vi.clearAllMocks()
    await fixture.begin()
    await testDb.insert(settings).values({
      id: createId('workspace'),
      name: 'Example',
      slug: 'example',
      createdAt: new Date(),
    })
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)
}

async function seed() {
  const [provider] = await testDb
    .insert(identityProvider)
    .values({
      registrationId: 'oidc_local',
      label: 'Synthetic',
      clientId: 'local',
    })
    .returning()
  const [domain] = await testDb
    .insert(ssoVerifiedDomain)
    .values({
      name: 'synthetic.example.com',
      verificationToken: 'verification-only',
      verifiedAt: new Date(),
      providerId: provider.id,
      enforced: true,
    })
    .returning()
  return domain
}

async function version() {
  const [row] = await testDb.select({ v: settings.authConfigVersion }).from(settings).limit(1)
  return row.v
}
const auth = personalContext(['write:access', 'write:settings'], PERMISSIONS.AUTH_MANAGE)
const headers = new Headers({ 'user-agent': 'local-test' })
const events = (id: string) => testDb.select().from(auditLog).where(eq(auditLog.targetId, id))

describe.skipIf(!fixture.available)('sign-in domain removal', () => {
  it('audits the deleted enforcement state and reports a stale second delete without invalidating again', async () => {
    const domain = await seed()
    const before = await version()
    await expect(removeDomain(auth, domain.id, headers)).resolves.toEqual({ success: true })
    const rows = await events(domain.id)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      eventType: 'idp.domain.removed',
      eventOutcome: 'success',
      targetType: 'sso_verified_domain',
      actorUserAgent: 'local-test',
      authMethod: 'api_key',
      beforeValue: { enforced: true },
      metadata: { providerId: domain.providerId },
    })
    expect(JSON.stringify(rows)).not.toContain(domain.verificationToken)
    await expect(removeDomain(auth, domain.id, headers)).rejects.toMatchObject({
      code: 'VERIFIED_DOMAIN_NOT_FOUND',
    })
    expect(await events(domain.id)).toHaveLength(1)
    expect(await version()).toBe(before + 1)
    expect(resetAuth).toHaveBeenCalledTimes(1)
    expect(invalidateSettingsCache).toHaveBeenCalledTimes(1)
  })
  it('retains enforcement if the audit cannot be written', async () => {
    const domain = await seed()
    const before = await version()
    vi.mocked(recordAuditEventInTransaction).mockRejectedValueOnce(new Error('audit unavailable'))
    await expect(removeDomain(auth, domain.id, headers)).rejects.toMatchObject({
      code: 'DATABASE_ERROR',
    })
    const [row] = await testDb
      .select()
      .from(ssoVerifiedDomain)
      .where(eq(ssoVerifiedDomain.id, domain.id))
    expect(row.enforced).toBe(true)
    expect(await events(domain.id)).toHaveLength(0)
    expect(await version()).toBe(before)
    expect(resetAuth).not.toHaveBeenCalled()
    expect(invalidateSettingsCache).not.toHaveBeenCalled()
  })
})
