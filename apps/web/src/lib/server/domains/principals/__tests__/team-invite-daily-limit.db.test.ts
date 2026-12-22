/**
 * The daily team invitation limit (`teamInvitesPerDay`), against real Postgres:
 * what takes a place, what gives one back, and what is refused.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type InviteId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { eq, invitation, settings, teamInviteSends, user } from '@/lib/server/db'
import { OSS_TIER_LIMITS } from '@/lib/server/domains/settings/tier-limits.types'
import { ALL_PERMISSIONS } from '@/lib/shared/permissions'
import type { TeamGranter } from '../team-invitation'

const hoisted = vi.hoisted(() => ({
  limit: null as number | null,
  send: vi.fn(),
  mint: vi.fn(),
}))

vi.mock('@/lib/server/db', async (load) => ({
  ...(await load<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/domains/settings/tier-limits.service', () => ({
  getTierLimits: async () => ({ ...OSS_TIER_LIMITS, teamInvitesPerDay: hoisted.limit }),
}))
vi.mock('@quackback/email', () => ({ sendInvitationEmail: hoisted.send }))
vi.mock('@/lib/server/auth/magic-link-mint', () => ({
  revokeMagicLinkToken: vi.fn(),
  revokeMagicLinkTokens: vi.fn(),
}))
vi.mock('@/lib/server/functions/invitation-magic-link', async (load) => ({
  ...(await load<typeof import('@/lib/server/functions/invitation-magic-link')>()),
  generateInvitationMagicLink: hoisted.mint,
}))
vi.mock('@/lib/server/domains/plan-limits/plan-limits.cache', () => ({
  invalidatePlanLimits: vi.fn(),
}))
vi.mock('@/lib/server/email/recipient', () => ({ sealedRecipient: () => ({}) }))
vi.mock('@/lib/server/domains/onboarding/onboarding-email-copy', () => ({
  invitationCopyInMainLanguage: async () => ({}),
}))
vi.mock('@/lib/server/config', async (load) => ({
  ...(await load<typeof import('@/lib/server/config')>()),
  getBaseUrl: () => 'https://acme.example',
}))

const { addTeamMembers } = await import('../team-additions')
const { cancelTeamInvitation, resendTeamInvitation } = await import('../team-invitation-lifecycle')

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select().from(teamInviteSends).limit(0)
  },
})

const HOUR = 3_600_000
const granter: TeamGranter = {
  principalId: createId('principal'),
  userId: createId('user'),
  name: 'Pat',
  role: 'admin',
  permissions: ALL_PERMISSIONS,
}

const invite = (...names: string[]) =>
  addTeamMembers(
    { principalIds: [], emails: names.map((n) => `${n}@acme.example`), role: 'member' },
    granter,
    { workspace: { name: 'Acme' }, actor: null }
  )
const resend = (id: InviteId) => resendTeamInvitation(id, granter, 'Acme')
const sends = () => testDb.select().from(teamInviteSends)
const pending = () => testDb.select().from(invitation).where(eq(invitation.status, 'pending'))

const refused = (remaining: number, max = hoisted.limit) => ({
  code: 'TEAM_INVITE_LIMIT',
  limit: 'teamInvitesPerDay',
  statusCode: 402,
  remaining,
  max,
})

describe.skipIf(!fixture.available)('the daily team invitation limit', () => {
  beforeEach(async () => {
    await fixture.begin()
    vi.clearAllMocks()
    hoisted.limit = null
    hoisted.send.mockResolvedValue({ sent: true })
    let minted = 0
    hoisted.mint.mockImplementation(async () => {
      minted += 1
      return { url: `https://acme.example/link/${minted}`, token: `link-token-${minted}` }
    })
    await testDb.delete(teamInviteSends)
    await testDb.delete(invitation)
    await testDb
      .insert(user)
      .values({ id: granter.userId, email: 'pat@acme.example', name: granter.name })
    await testDb.insert(settings).values({
      id: createId('workspace'),
      name: 'Acme',
      slug: `acme-${Math.random().toString(36).slice(2, 8)}`,
      createdAt: new Date(),
    })
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('limits nothing by default, and still records what was sent', async () => {
    await invite('a', 'b', 'c')
    expect(await sends()).toHaveLength(3)
    hoisted.limit = 3
    await expect(invite('d')).rejects.toMatchObject(refused(0))
  })

  it('refuses a batch that does not fit as a whole, and says how many would', async () => {
    hoisted.limit = 3
    await invite('a')
    await expect(invite('b', 'c', 'd')).rejects.toMatchObject(refused(2))
    expect(await pending()).toHaveLength(1)
    expect(hoisted.send).toHaveBeenCalledTimes(1)
    await invite('b', 'c')
    expect(await sends()).toHaveLength(3)
  })

  it('does not give a place back when an invitation is canceled', async () => {
    hoisted.limit = 2
    for (const name of ['a', 'b']) {
      const { invited } = await invite(name)
      await cancelTeamInvitation(invited[0].invitationId)
    }
    expect(await pending()).toHaveLength(0)
    await expect(invite('c')).rejects.toMatchObject(refused(0))
  })

  it('counts a resend, and refuses one at the limit with the invitation as it was', async () => {
    hoisted.limit = 2
    const { invited } = await invite('a')
    const id = invited[0].invitationId
    await expect(resend(id)).resolves.toMatchObject({ emailSent: true })
    const [before] = await pending()
    await expect(resend(id)).rejects.toMatchObject(refused(0))
    expect(await pending()).toEqual([before])
    expect(hoisted.send).toHaveBeenCalledTimes(2)
    await expect(invite('b')).rejects.toMatchObject(refused(0))
  })

  it('gives the place back when an email fails, first send or resend', async () => {
    hoisted.limit = 2
    hoisted.send.mockRejectedValueOnce(new Error('provider'))
    const { invited } = await invite('a')
    expect(invited[0].emailSent).toBe(false)
    expect(await sends()).toHaveLength(0)

    hoisted.send.mockRejectedValueOnce(new Error('provider'))
    await expect(resend(invited[0].invitationId)).rejects.toThrow('provider')
    hoisted.mint.mockRejectedValueOnce(new Error('mint'))
    await expect(resend(invited[0].invitationId)).rejects.toThrow('mint')
    expect(await sends()).toHaveLength(0)
    await invite('b', 'c')
  })

  it('uses no place for a first send or a resend while email is off', async () => {
    hoisted.limit = 1
    hoisted.send.mockResolvedValue({ sent: false, reason: 'workspace_off' })
    const { invited } = await invite('a')
    expect(invited[0]).toMatchObject({ emailSent: false, inviteLink: expect.any(String) })
    expect(await sends()).toHaveLength(0)
    await expect(resend(invited[0].invitationId)).resolves.toMatchObject({ emailSent: false })
    expect(await sends()).toHaveLength(0)
  })

  it('counts only the last 24 hours, and drops older sends', async () => {
    hoisted.limit = 2
    const old = createId('invite') as InviteId
    await testDb.insert(teamInviteSends).values([
      { invitationId: old, sentAt: new Date(Date.now() - 25 * HOUR) },
      { invitationId: old, sentAt: new Date(Date.now() - 23 * HOUR) },
    ])
    await invite('a')
    expect(await sends()).toHaveLength(2)
    await expect(invite('b')).rejects.toMatchObject(refused(0))
  })
})
