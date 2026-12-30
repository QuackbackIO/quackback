import { afterAll, beforeEach, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import { createId } from '@quackback/ids'
import { createDbFromSql } from '@/lib/server/__tests__/db-test-fixture'
import { requireTestDatabaseUrl } from '@/lib/server/__tests__/test-database'
import { eq, inArray, invitation, portalInviteSends, user } from '@/lib/server/db'
import { withPortalInviteRows } from './portal-invite-rows-lock'

// Two concurrent transactions must see one another's committed invitations.
// Use a dedicated pool and remove just this test's rows in finally.
const pool = postgres(requireTestDatabaseUrl(), { max: 4, onnotice: () => {} })
const database = createDbFromSql(pool)
beforeEach(() => vi.resetAllMocks())
afterAll(() => pool.end())

const delivery = vi.fn(async () => ({ sent: true }))
const revoke = vi.fn()
const mint = vi.fn()
const audit = vi.fn()
vi.doMock('@/lib/server/db', async () => ({
  ...(await vi.importActual<typeof import('@/lib/server/db')>('@/lib/server/db')),
  db: database,
}))
vi.doMock('@/lib/server/audit/log', () => ({ recordAuditEvent: audit }))
vi.doMock('@quackback/email', () => ({ sendPortalInviteEmail: delivery }))
vi.doMock('@/lib/server/config', async () => ({
  ...(await vi.importActual<typeof import('@/lib/server/config')>('@/lib/server/config')),
  getBaseUrl: () => 'http://localhost',
}))
vi.doMock('@/lib/server/auth/magic-link-mint', () => ({
  mintMagicLinkUrl: mint,
  revokeMagicLinkToken: revoke,
}))
vi.doMock('@/lib/server/email/recipient', () => ({ sealedRecipient: () => ({}) }))
vi.doMock('@/lib/server/email/email-locale', () => ({ recipientEmailLocale: async () => 'en' }))
vi.doMock('@/lib/server/domains/settings/tier-limits.service', () => ({
  getTierLimits: async () => ({ portalInvitesPerDay: null }),
}))

it('sends one portal invitation when both requests pass the initial pending check', async () => {
  const { inviteCustomers } = await import('../portal-invitations')
  const id = createId('user')
  const email = `portal-${id}@example.test`
  const context = {
    auth: { user: { id }, settings: { name: 'Demo' } },
    actor: { userId: id },
    headers: new Headers(),
  }
  const tokens: string[] = []
  let release!: () => void
  const ready = new Promise<void>((resolve) => {
    release = resolve
  })
  mint.mockImplementation(async () => {
    const token = `test-link-${tokens.length}`
    tokens.push(token)
    if (tokens.length === 2) release()
    await ready
    return { token, url: 'http://localhost/test', sealedAddress: 'example' }
  })
  await database.insert(user).values({ id, name: 'Inviter', email: `inviter-${id}@example.test` })
  // The invitation is committed, so hold the lock the limit tests count under.
  const committed = async () => {
    const results = await Promise.all(
      [email, email.toUpperCase()].map((address) => inviteCustomers({ emails: [address] }, context))
    )
    const rows = results.flatMap((result) => result.results)
    expect(rows.filter((row) => row.ok)).toHaveLength(1)
    expect(rows.filter((row) => !row.ok)).toMatchObject([{ code: 'INVITE_PENDING' }])
    expect(delivery).toHaveBeenCalledTimes(1)
    expect(audit).toHaveBeenCalledTimes(1)
    expect(mint).toHaveBeenCalledTimes(2)
    const pending = await database.select().from(invitation).where(eq(invitation.email, email))
    expect(pending).toMatchObject([{ kind: 'portal', status: 'pending', role: null }])
    expect(pending[0].magicLinkTokens).toHaveLength(1)
    const unused = tokens.filter((token) => !pending[0].magicLinkTokens.includes(token))
    expect(unused).toHaveLength(1)
    expect(revoke).toHaveBeenCalledExactlyOnceWith(unused[0])
  }
  try {
    await withPortalInviteRows(pool, async () => {
      try {
        await committed()
      } finally {
        release()
        const own = database
          .select({ id: invitation.id })
          .from(invitation)
          .where(eq(invitation.email, email))
        await database.delete(portalInviteSends).where(inArray(portalInviteSends.invitationId, own))
        await database.delete(invitation).where(eq(invitation.email, email))
      }
    })
  } finally {
    await database.delete(user).where(eq(user.id, id))
  }
})

it.each(['cancel', 'resend'] as const)(
  'refuses to %s a team invitation through the portal',
  async (action) => {
    const { cancelPortalInvitation, resendPortalInvitation } = await import('../portal-invitations')
    const id = createId('user')
    const inviteId = createId('invite')
    const context = {
      auth: { user: { id }, settings: { name: 'Demo' } },
      actor: { userId: id },
      headers: new Headers(),
    }
    await database.insert(user).values({ id, name: 'Inviter', email: `inviter-${id}@example.test` })
    try {
      // Team and portal invitations share the same identifier format.
      const [before] = await database
        .insert(invitation)
        .values({
          id: inviteId,
          inviterId: id,
          email: `team-${id}@example.test`,
          kind: 'team',
          role: 'admin',
          status: 'pending',
          expiresAt: new Date(Date.now() + 3_600_000),
          lastSentAt: new Date(Date.now() - 3_600_000),
        })
        .returning()
      const update = action === 'cancel' ? cancelPortalInvitation : resendPortalInvitation
      await expect(update(inviteId, context)).rejects.toMatchObject({
        code: 'PORTAL_INVITE_NOT_FOUND',
        statusCode: 404,
      })
      expect(await database.select().from(invitation).where(eq(invitation.id, inviteId))).toEqual([
        before,
      ])
      expect(mint).not.toHaveBeenCalled()
      expect(revoke).not.toHaveBeenCalled()
      expect(delivery).not.toHaveBeenCalled()
      expect(audit).not.toHaveBeenCalled()
    } finally {
      await database.delete(invitation).where(eq(invitation.id, inviteId))
      await database.delete(user).where(eq(user.id, id))
    }
  }
)
