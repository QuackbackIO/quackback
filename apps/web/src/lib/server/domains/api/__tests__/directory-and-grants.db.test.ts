import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type PrincipalId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { principal, settings, user } from '@/lib/server/db'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { personalContext } from './personal-context'
import { person } from '../person'
import { createApiRole } from '../access'
import { inviteTeamMember } from '../invitations'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
const services = vi.hoisted(() => ({ createRole: vi.fn(), invite: vi.fn() }))
vi.mock('../../roles/role.service', () => ({ listRoles: vi.fn(), createRole: services.createRole }))
vi.mock('../../principals/team-additions', () => ({ addTeamMembers: services.invite }))
vi.mock('../../onboarding/onboarding-email-copy', () => ({
  invitationCopyInMainLanguage: async () => ({}),
}))

const fixture = await createDbTestFixture()
if (fixture.available) {
  beforeEach(async () => {
    vi.clearAllMocks()
    await fixture.begin()
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)
}

async function teammate(id: PrincipalId) {
  const userId = createId('user')
  await testDb.insert(user).values({ id: userId, name: 'Member', email: 'member@example.com' })
  await testDb
    .insert(principal)
    .values({ id, userId, role: 'admin', type: 'user', createdAt: new Date() })
}

describe.skipIf(!fixture.available)('directory lookup and delegation', () => {
  it('distinguishes people from service principals and missing IDs', async () => {
    const member = createId('principal')
    await teammate(member)
    const service = createId('principal')
    await testDb
      .insert(principal)
      .values({ id: service, type: 'service', displayName: 'Automation', createdAt: new Date() })
    expect(await person(member)).toBe(member)
    for (const id of [service, createId('principal')]) {
      await expect(person(id)).rejects.toMatchObject({ code: 'PERSON_NOT_FOUND' })
    }
  })
  it.each([null, 'read:billing', 'write:billing'] as const)(
    'passes only delegable permissions to roles and invitations with %s',
    async (scope) => {
      const { BILLING_MANAGE, MEMBER_VIEW } = PERMISSIONS
      const auth = personalContext(
        scope ? ['write:access', scope] : ['write:access'],
        MEMBER_VIEW,
        BILLING_MANAGE
      )
      const principalId = auth.scopePrincipalId!
      await teammate(principalId)
      await testDb.insert(settings).values({
        id: createId('workspace'),
        name: 'Example',
        slug: 'example',
        createdAt: new Date(),
      })
      services.createRole.mockResolvedValue({ role: {}, droppedKeys: [] })
      services.invite.mockResolvedValue({ invited: [{ id: createId('invite') }] })
      await createApiRole(auth, { name: 'New role' }, new Headers())
      await inviteTeamMember(auth, { email: 'new@example.com', role: 'member' }, new Headers())
      for (const service of [services.createRole, services.invite]) {
        expect(service).toHaveBeenCalledTimes(1)
        const granter = service.mock.calls[0][1]
        expect(granter.principalId).toBe(principalId)
        expect(granter.permissions).toContain(MEMBER_VIEW)
        expect(granter.permissions.includes(BILLING_MANAGE)).toBe(scope === 'write:billing')
      }
    }
  )
})
