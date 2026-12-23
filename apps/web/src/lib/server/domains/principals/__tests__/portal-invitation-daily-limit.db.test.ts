/**
 * The daily portal invitation limit (`portalInvitesPerDay`), against real
 * Postgres: what is sent, what is held, how each reader of an invitation's
 * status treats a held one, and how held invitations are released.
 *
 * Mail, link minting and the audit log are doubles; every query is real.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type InviteId, type UserId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { asc, eq, invitation, portalInviteSends, settings, user } from '@/lib/server/db'
import { OSS_TIER_LIMITS } from '@/lib/server/domains/settings/tier-limits.types'
import { lockPortalInviteRowsInTransaction } from './portal-invite-rows-lock'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

const hoisted = vi.hoisted(() => ({
  limit: null as number | null,
  delivery: vi.fn(),
  mint: vi.fn(),
  revoke: vi.fn(),
  revokeAll: vi.fn(),
  audit: vi.fn(),
}))

vi.mock('@/lib/server/domains/settings/tier-limits.service', () => ({
  getTierLimits: async () => ({ ...OSS_TIER_LIMITS, portalInvitesPerDay: hoisted.limit }),
}))
vi.mock('@/lib/server/audit/log', () => ({ recordAuditEvent: hoisted.audit }))
vi.mock('@quackback/email', () => ({ sendPortalInviteEmail: hoisted.delivery }))
vi.mock('@/lib/server/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/config')>()),
  getBaseUrl: () => 'https://acme.example',
}))
vi.mock('@/lib/server/auth/magic-link-mint', () => ({
  mintMagicLinkUrl: hoisted.mint,
  revokeMagicLinkToken: hoisted.revoke,
  revokeMagicLinkTokens: hoisted.revokeAll,
}))
vi.mock('@/lib/server/email/recipient', () => ({ sealedRecipient: () => ({}) }))
vi.mock('@/lib/server/email/email-locale', () => ({ recipientEmailLocale: async () => 'en' }))

const {
  inviteCustomers,
  cancelPortalInvitation,
  resendPortalInvitation,
  recentPortalInvitations,
  portalInvitationLink,
} = await import('../portal-invitations')
const { appendInviteMagicLinkToken } = await import('@/lib/server/functions/invitation-magic-link')
const { sweepExpiredPortalInvites } = await import('@/lib/server/audit/invite-sweep')
const {
  releaseHeldPortalInvitations,
  hasHeldPortalInvitations,
  portalInviteReleaseDue,
  runPortalInviteRelease,
  HELD_INVITES_REQUIRE_MIGRATION,
} = await import('../portal-invite-release')
const { JOB_DEFINITIONS } = await import('@/lib/server/jobs/definitions')

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ heldMessage: invitation.heldMessage }).from(invitation).limit(0)
    await db.select().from(portalInviteSends).limit(0)
  },
})

const HOUR = 3_600_000
const DAY = 24 * HOUR
const LIFETIME = 30 * DAY

let inviterId: UserId
let minted = 0

function context() {
  return {
    auth: { user: { id: inviterId }, settings: { name: 'Acme' } },
    actor: { userId: inviterId },
    headers: new Headers(),
  }
}

async function seedInvite(values: {
  email: string
  status?: string
  lastSentAt?: Date | null
  createdAt?: Date
  expiresAt?: Date
  heldMessage?: string | null
  magicLinkTokens?: string[]
}): Promise<InviteId> {
  const id = createId('invite') as InviteId
  const createdAt = values.createdAt ?? new Date()
  const lastSentAt = values.lastSentAt === undefined ? createdAt : values.lastSentAt
  // A sent invitation has its send on record, as the real paths leave it.
  if (lastSentAt)
    await testDb.insert(portalInviteSends).values({ invitationId: id, sentAt: lastSentAt })
  await testDb.insert(invitation).values({
    id,
    email: values.email,
    kind: 'portal',
    role: null,
    status: values.status ?? 'pending',
    createdAt,
    expiresAt: values.expiresAt ?? new Date(createdAt.getTime() + LIFETIME),
    lastSentAt,
    heldMessage: values.heldMessage ?? null,
    magicLinkTokens: values.magicLinkTokens ?? [],
    inviterId,
  })
  return id
}

const seedHeld = (email: string, createdAt: Date, heldMessage: string | null = null) =>
  seedInvite({ email, status: 'held', lastSentAt: null, createdAt, heldMessage })

async function rowOf(email: string) {
  const [row] = await testDb.select().from(invitation).where(eq(invitation.email, email))
  return row
}

const sendsOf = (id: InviteId) =>
  testDb.select().from(portalInviteSends).where(eq(portalInviteSends.invitationId, id))

const auditEvents = () => hoisted.audit.mock.calls.map(([event]) => event.event)

describe.skipIf(!fixture.available)('the daily portal invitation limit', () => {
  beforeEach(async () => {
    await fixture.begin()
    // No other file's committed invitations while this test counts them.
    await testDb.execute(lockPortalInviteRowsInTransaction)
    vi.clearAllMocks()
    hoisted.limit = null
    minted = 0
    hoisted.delivery.mockResolvedValue({ sent: true })
    hoisted.audit.mockResolvedValue(undefined)
    hoisted.mint.mockImplementation(async () => {
      minted += 1
      return {
        token: `link-token-${minted}`,
        url: `https://acme.example/link/${minted}`,
        sealedAddress: 'sealed',
      }
    })
    inviterId = createId('user') as UserId
    await testDb.insert(user).values({
      id: inviterId,
      name: 'Inviter',
      email: `inviter-${inviterId}@acme.example`,
    })
    await testDb.insert(settings).values({
      id: createId('workspace'),
      name: 'Acme',
      slug: `acme-${Math.random().toString(36).slice(2, 8)}`,
      createdAt: new Date(),
    })
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  describe('sending', () => {
    it('never holds an invitation when no limit is set', async () => {
      const emails = ['a@acme.example', 'b@acme.example', 'c@acme.example']
      const { results } = await inviteCustomers({ emails, message: 'Welcome' }, context())

      expect(results).toEqual(
        emails.map((email) => ({ email, ok: true, inviteId: expect.any(String), emailSent: true }))
      )
      expect(hoisted.delivery).toHaveBeenCalledTimes(3)
      for (const email of emails) {
        expect(await rowOf(email)).toMatchObject({ status: 'pending', heldMessage: null })
      }
      expect(auditEvents()).toEqual(Array(3).fill('portal.invite.sent'))
    })

    it('sends as usual under the limit', async () => {
      hoisted.limit = 2
      const before = Date.now()
      const { results } = await inviteCustomers(
        { emails: ['a@acme.example'], message: 'Welcome' },
        context()
      )

      expect(results).toEqual([
        { email: 'a@acme.example', ok: true, inviteId: expect.any(String), emailSent: true },
      ])
      const row = await rowOf('a@acme.example')
      expect(row).toMatchObject({
        status: 'pending',
        kind: 'portal',
        heldMessage: null,
        magicLinkTokens: ['link-token-1'],
      })
      expect(row.lastSentAt!.getTime()).toBeGreaterThanOrEqual(before)
      expect(hoisted.delivery).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          workspaceName: 'Acme',
          inviteLink: 'https://acme.example/link/1',
          personalMessage: 'Welcome',
        })
      )
      expect(auditEvents()).toEqual(['portal.invite.sent'])
    })

    it('holds an invitation at the limit: no link, no email, the message kept', async () => {
      hoisted.limit = 1
      await seedInvite({ email: 'earlier@acme.example' })
      const before = Date.now()

      const { results } = await inviteCustomers(
        { emails: ['held@acme.example'], message: 'Welcome' },
        context()
      )

      expect(results).toEqual([
        {
          email: 'held@acme.example',
          ok: true,
          inviteId: expect.any(String),
          emailSent: false,
          held: true,
        },
      ])
      const row = await rowOf('held@acme.example')
      expect(row).toMatchObject({
        status: 'held',
        kind: 'portal',
        heldMessage: 'Welcome',
        lastSentAt: null,
        magicLinkTokens: [],
      })
      // A held invitation expires a full lifetime after it was created.
      expect(row.expiresAt.getTime()).toBeGreaterThanOrEqual(before + LIFETIME)
      expect(hoisted.mint).not.toHaveBeenCalled()
      expect(hoisted.delivery).not.toHaveBeenCalled()
      expect(hoisted.audit).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          event: 'portal.invite.held',
          target: { type: 'invitation', id: row.id },
          metadata: expect.objectContaining({ email: 'held@acme.example', hasMessage: true }),
        })
      )
    })

    it('sends a batch up to the limit and holds the rest', async () => {
      hoisted.limit = 2
      const emails = ['a@acme.example', 'b@acme.example', 'c@acme.example']
      const { results } = await inviteCustomers({ emails }, context())

      expect(results.map((result) => (result.ok ? !!result.held : null))).toEqual([
        false,
        false,
        true,
      ])
      expect(hoisted.delivery).toHaveBeenCalledTimes(2)
      expect(await rowOf('c@acme.example')).toMatchObject({ status: 'held', heldMessage: null })
      expect(auditEvents()).toEqual([
        'portal.invite.sent',
        'portal.invite.sent',
        'portal.invite.held',
      ])
    })

    it('counts every portal invitation sent in the last 24 hours, whatever became of it', async () => {
      hoisted.limit = 3
      await seedInvite({ email: 'pending@acme.example', lastSentAt: new Date(Date.now() - HOUR) })
      await seedInvite({
        email: 'canceled@acme.example',
        status: 'canceled',
        lastSentAt: new Date(Date.now() - 2 * HOUR),
      })
      await seedInvite({
        email: 'accepted@acme.example',
        status: 'accepted',
        lastSentAt: new Date(Date.now() - 23 * HOUR),
      })

      const { results } = await inviteCustomers({ emails: ['next@acme.example'] }, context())
      expect(results).toMatchObject([{ ok: true, held: true }])
    })

    it('does not count invitations sent more than 24 hours ago, or held ones', async () => {
      hoisted.limit = 1
      await seedInvite({
        email: 'old@acme.example',
        createdAt: new Date(Date.now() - 3 * DAY),
        lastSentAt: new Date(Date.now() - 25 * HOUR),
      })
      await seedHeld('waiting@acme.example', new Date(Date.now() - HOUR))

      const { results } = await inviteCustomers({ emails: ['next@acme.example'] }, context())
      expect(results).toMatchObject([{ ok: true, emailSent: true }])
      expect(results[0]).not.toHaveProperty('held')
    })

    it('refuses a second invitation to an address whose invitation is held', async () => {
      await seedHeld('held@acme.example', new Date())
      const { results } = await inviteCustomers({ emails: ['Held@acme.example'] }, context())

      expect(results).toMatchObject([{ ok: false, code: 'INVITE_PENDING' }])
      expect(hoisted.mint).not.toHaveBeenCalled()
      expect(hoisted.delivery).not.toHaveBeenCalled()
    })

    it('gives the place back when the link cannot be minted', async () => {
      hoisted.limit = 1
      hoisted.mint.mockRejectedValueOnce(new Error('mint failed'))

      const failed = await inviteCustomers({ emails: ['a@acme.example'] }, context())
      expect(failed.results).toMatchObject([{ ok: false }])
      expect(await rowOf('a@acme.example')).toBeUndefined()

      const retried = await inviteCustomers({ emails: ['a@acme.example'] }, context())
      expect(retried.results).toMatchObject([{ ok: true, emailSent: true }])
    })

    it('gives the place back when the email fails, and leaves the invitation to be resent', async () => {
      hoisted.limit = 1
      hoisted.delivery.mockRejectedValueOnce(new Error('provider'))

      const failed = await inviteCustomers({ emails: ['a@acme.example'] }, context())
      expect(failed.results).toMatchObject([{ ok: false }])
      const { id, status, magicLinkTokens } = await rowOf('a@acme.example')
      expect(status).toBe('pending')
      expect(magicLinkTokens).toEqual(['link-token-1'])
      expect(await sendsOf(id as InviteId)).toHaveLength(0)

      await expect(resendPortalInvitation(id as InviteId, context())).resolves.toMatchObject({
        emailSent: true,
      })
      const next = await inviteCustomers({ emails: ['b@acme.example'] }, context())
      expect(next.results).toMatchObject([{ ok: true, held: true }])
    })

    it('records no send for a failed email when no limit is set', async () => {
      hoisted.delivery.mockRejectedValueOnce(new Error('provider'))
      await inviteCustomers({ emails: ['a@acme.example'] }, context())
      const { id } = await rowOf('a@acme.example')
      expect(await sendsOf(id as InviteId)).toHaveLength(0)
    })

    it('uses no place for a first send or a resend while email is off', async () => {
      hoisted.limit = 1
      hoisted.delivery.mockResolvedValue({ sent: false, reason: 'workspace_off' })
      await inviteCustomers({ emails: ['a@acme.example'] }, context())
      const id = (await rowOf('a@acme.example')).id as InviteId
      expect(await sendsOf(id)).toHaveLength(0)
      await expect(resendPortalInvitation(id, context())).resolves.toMatchObject({
        emailSent: false,
      })
      expect(await sendsOf(id)).toHaveLength(0)
    })

    it('gives the place back when the invitation is canceled before its email', async () => {
      hoisted.limit = 1
      hoisted.mint.mockImplementationOnce(async () => {
        await testDb
          .update(invitation)
          .set({ status: 'canceled' })
          .where(eq(invitation.email, 'a@acme.example'))
        return { token: 'late', url: 'https://acme.example/link/late', sealedAddress: 'sealed' }
      })
      const { results } = await inviteCustomers({ emails: ['a@acme.example'] }, context())
      expect(results).toMatchObject([{ ok: false, code: 'INVITE_NOT_PENDING' }])
      expect(hoisted.revoke).toHaveBeenCalledWith('late')
      const { id } = await rowOf('a@acme.example')
      expect(await sendsOf(id as InviteId)).toHaveLength(0)
    })
  })

  describe('resending', () => {
    it('counts a resend, since it sends an email', async () => {
      hoisted.limit = 1
      const id = await seedInvite({
        email: 'old@acme.example',
        createdAt: new Date(Date.now() - 3 * DAY),
      })

      await expect(resendPortalInvitation(id, context())).resolves.toMatchObject({
        emailSent: true,
      })
      const { results } = await inviteCustomers({ emails: ['next@acme.example'] }, context())
      expect(results).toMatchObject([{ ok: true, held: true }])
    })

    it('refuses a resend at the limit and leaves the invitation as it was', async () => {
      hoisted.limit = 1
      await seedInvite({ email: 'today@acme.example' })
      const id = await seedInvite({
        email: 'old@acme.example',
        createdAt: new Date(Date.now() - 3 * DAY),
      })
      const before = await rowOf('old@acme.example')

      await expect(resendPortalInvitation(id, context())).rejects.toMatchObject({
        name: 'TierLimitError',
        code: 'PORTAL_INVITE_LIMIT',
        statusCode: 402,
        limit: 'portalInvitesPerDay',
        current: 1,
        max: 1,
      })
      expect(await rowOf('old@acme.example')).toEqual(before)
      expect(hoisted.mint).not.toHaveBeenCalled()
      expect(hoisted.delivery).not.toHaveBeenCalled()
      expect(hoisted.audit).not.toHaveBeenCalled()
    })

    it('resends when no limit is set, and still records the send', async () => {
      const id = await seedInvite({ email: 'today@acme.example' })
      await expect(resendPortalInvitation(id, context())).resolves.toMatchObject({
        emailSent: true,
      })
      expect(await sendsOf(id)).toHaveLength(2)
    })

    it('gives a resend a place of its own, so a held invitation waits', async () => {
      hoisted.limit = 2
      const first = await inviteCustomers({ emails: ['a@acme.example'] }, context())
      expect(first.results).toMatchObject([{ ok: true, emailSent: true }])
      const { id } = await rowOf('a@acme.example')
      await expect(resendPortalInvitation(id as InviteId, context())).resolves.toMatchObject({
        emailSent: true,
      })
      await seedHeld('b@acme.example', new Date())
      hoisted.delivery.mockClear()

      expect(await releaseHeldPortalInvitations()).toEqual({ released: 0, failed: 0 })
      expect(await rowOf('b@acme.example')).toMatchObject({ status: 'held', lastSentAt: null })
      expect(hoisted.delivery).not.toHaveBeenCalled()
      const next = await inviteCustomers({ emails: ['c@acme.example'] }, context())
      expect(next.results).toMatchObject([{ ok: true, held: true }])
    })

    it.each([
      ['its link cannot be minted', () => hoisted.mint.mockRejectedValueOnce(new Error('mint'))],
      ['its email fails', () => hoisted.delivery.mockRejectedValueOnce(new Error('provider'))],
    ])('gives the place back when a resend fails because %s', async (_why, fail) => {
      hoisted.limit = 2
      await inviteCustomers({ emails: ['a@acme.example'] }, context())
      const { id } = await rowOf('a@acme.example')
      fail()

      await expect(resendPortalInvitation(id as InviteId, context())).rejects.toThrow()
      expect(await sendsOf(id as InviteId)).toHaveLength(1)
      const { results } = await inviteCustomers({ emails: ['b@acme.example'] }, context())
      expect(results).toMatchObject([{ ok: true, emailSent: true }])
    })

    it('records two resends in one instant as two sends', async () => {
      const id = await seedInvite({
        email: 'a@acme.example',
        createdAt: new Date(Date.now() - HOUR),
      })
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
      try {
        await resendPortalInvitation(id, context())
        await resendPortalInvitation(id, context())
      } finally {
        vi.useRealTimers()
      }
      const sends = await sendsOf(id)
      expect(sends).toHaveLength(3)
      expect(new Set(sends.map((send) => send.sentAt.getTime())).size).toBe(3)
    })

    it('refuses a second resend of one invitation once the two fill the limit', async () => {
      hoisted.limit = 2
      await inviteCustomers({ emails: ['a@acme.example'] }, context())
      const { id } = await rowOf('a@acme.example')
      await resendPortalInvitation(id as InviteId, context())

      await expect(resendPortalInvitation(id as InviteId, context())).rejects.toMatchObject({
        code: 'PORTAL_INVITE_LIMIT',
        current: 2,
        max: 2,
      })
    })

    it('counts what was sent before a limit was set', async () => {
      await inviteCustomers({ emails: ['a@acme.example'] }, context())
      const { id } = await rowOf('a@acme.example')
      await resendPortalInvitation(id as InviteId, context())

      hoisted.limit = 2
      const { results } = await inviteCustomers({ emails: ['b@acme.example'] }, context())
      expect(results).toMatchObject([{ ok: true, held: true }])
    })

    it('reports expiry instead of promising delivery of an expired held invitation', async () => {
      const email = 'expired-held@acme.example'
      const id = await seedHeld(email, new Date(Date.now() - LIFETIME - HOUR))
      const before = await rowOf(email)
      const expired = { code: 'INVITE_EXPIRED', statusCode: 409 }

      await expect(resendPortalInvitation(id, context())).rejects.toMatchObject(expired)
      await expect(portalInvitationLink(id, context())).rejects.toMatchObject(expired)
      expect(await rowOf(email)).toEqual(before)
      expect(hoisted.mint).not.toHaveBeenCalled()
      expect(hoisted.delivery).not.toHaveBeenCalled()
    })

    it('refuses to resend a held invitation', async () => {
      const id = await seedHeld('held@acme.example', new Date(), 'Welcome')
      const before = await rowOf('held@acme.example')

      await expect(resendPortalInvitation(id, context())).rejects.toMatchObject({
        code: 'INVITE_HELD',
        statusCode: 409,
      })
      expect(await rowOf('held@acme.example')).toEqual(before)
      expect(hoisted.mint).not.toHaveBeenCalled()
      expect(hoisted.delivery).not.toHaveBeenCalled()
    })
  })

  describe('the other readers of a held invitation', () => {
    it('cancels a held invitation and forgets its message', async () => {
      const id = await seedHeld('held@acme.example', new Date(), 'Welcome')

      await expect(cancelPortalInvitation(id, context())).resolves.toEqual({
        inviteId: id,
        status: 'canceled',
      })
      expect(await rowOf('held@acme.example')).toMatchObject({
        status: 'canceled',
        heldMessage: null,
      })
      expect(hoisted.audit).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          event: 'portal.invite.revoked',
          before: { email: 'held@acme.example', status: 'held' },
          after: { email: 'held@acme.example', status: 'canceled' },
        })
      )
    })

    it('lists held invitations with the pending ones, ahead of the rest', async () => {
      const now = Date.now()
      await seedInvite({
        email: 'accepted@acme.example',
        status: 'accepted',
        createdAt: new Date(now - HOUR),
      })
      await seedInvite({ email: 'pending@acme.example', createdAt: new Date(now - 2 * HOUR) })
      await seedHeld('held@acme.example', new Date(now - 3 * HOUR), 'Welcome')

      const listed = await recentPortalInvitations()
      expect(listed.map(({ email, status }) => [email, status])).toEqual([
        ['pending@acme.example', 'pending'],
        ['held@acme.example', 'held'],
        ['accepted@acme.example', 'accepted'],
      ])
      // The personal message stays on the server.
      expect(listed[1]).not.toHaveProperty('heldMessage')
      expect(listed[1].lastSentAt).toBeNull()
    })

    it('mints no link for a held invitation', async () => {
      const id = await seedHeld('held@acme.example', new Date())

      await expect(portalInvitationLink(id, context())).rejects.toMatchObject({
        code: 'INVITE_HELD',
        statusCode: 409,
      })
      expect(hoisted.mint).not.toHaveBeenCalled()
      expect(hoisted.audit).not.toHaveBeenCalled()
    })

    it('records no link token on a held invitation', async () => {
      const id = await seedHeld('held@acme.example', new Date())

      expect(await appendInviteMagicLinkToken(id, 'stray-token')).toBe(false)
      expect((await rowOf('held@acme.example')).magicLinkTokens).toEqual([])
    })

    it('lists both sent and held portal invitations after the daily expiry sweep', async () => {
      const createdAt = new Date(Date.now() - LIFETIME - HOUR)
      const sent = await seedInvite({ email: 'sent@acme.example', createdAt })
      const held = await seedHeld(
        'waiting@acme.example',
        new Date(createdAt.getTime() - HOUR),
        'Welcome'
      )
      expect(await sweepExpiredPortalInvites()).toBe(2)

      const rows = await recentPortalInvitations()
      expect(rows.map((row) => [row.id, row.status, row.lastSentAt])).toEqual([
        [sent, 'expired', createdAt.toISOString()],
        [held, 'expired', null],
      ])
      for (const row of rows) {
        expect(row).not.toHaveProperty('heldMessage')
        expect(row).not.toHaveProperty('magicLinkTokens')
      }
    })

    it('includes a recently expired held invitation ahead of older completed invitations', async () => {
      const now = Date.now()
      for (let i = 0; i < 100; i++) {
        await seedInvite({
          email: 'accepted-' + i + '@acme.example',
          createdAt: new Date(now - LIFETIME - (i + 2) * DAY),
          status: 'accepted',
        })
      }
      const held = await seedHeld('unsent@acme.example', new Date(now - LIFETIME - HOUR))
      expect(await sweepExpiredPortalInvites()).toBe(1)

      const rows = await recentPortalInvitations()
      expect(rows).toHaveLength(100)
      expect(rows[0]).toMatchObject({ id: held, status: 'expired', lastSentAt: null })
      expect(rows.at(-1)?.email).toBe('accepted-98@acme.example')
    })

    it('keeps pending and held invitations first when expired rows fill the list', async () => {
      const now = Date.now()
      const pending = await seedInvite({
        email: 'pending@acme.example',
        createdAt: new Date(now - HOUR),
      })
      const held = await seedHeld('queued@acme.example', new Date(now - 2 * HOUR))
      for (let i = 0; i < 101; i++) {
        await seedInvite({
          email: 'expired-' + i + '@acme.example',
          createdAt: new Date(now - LIFETIME - (i + 1) * HOUR),
          status: 'expired',
        })
      }
      const rows = await recentPortalInvitations()
      expect(rows).toHaveLength(100)
      expect(rows.slice(0, 2).map((row) => row.id)).toEqual([pending, held])
      expect(rows.slice(2).every((row) => row.status === 'expired')).toBe(true)
      expect(rows.at(-1)?.email).toBe('expired-97@acme.example')
    })

    it('expires a held invitation a lifetime after it was created', async () => {
      const created = new Date(Date.now() - LIFETIME - HOUR)
      await seedHeld('stale@acme.example', created, 'Welcome')
      await seedHeld('fresh@acme.example', new Date())

      expect(await sweepExpiredPortalInvites()).toBe(1)
      expect(await rowOf('stale@acme.example')).toMatchObject({
        status: 'expired',
        heldMessage: null,
      })
      expect(await rowOf('fresh@acme.example')).toMatchObject({ status: 'held' })
      expect(hoisted.audit).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          event: 'portal.invite.expired',
          metadata: expect.objectContaining({ email: 'stale@acme.example', held: true }),
        })
      )
    })
  })

  describe('releasing held invitations', () => {
    it('sends the oldest first, as far as the limit allows', async () => {
      hoisted.limit = 3
      const now = Date.now()
      await seedInvite({ email: 'sent@acme.example', lastSentAt: new Date(now - HOUR) })
      await seedHeld('third@acme.example', new Date(now - HOUR))
      await seedHeld('first@acme.example', new Date(now - 3 * HOUR), 'Welcome')
      await seedHeld('second@acme.example', new Date(now - 2 * HOUR))

      expect(await releaseHeldPortalInvitations()).toEqual({ released: 2, failed: 0 })

      const first = await rowOf('first@acme.example')
      expect(first).toMatchObject({
        status: 'pending',
        heldMessage: null,
        magicLinkTokens: ['link-token-1'],
      })
      expect(first.lastSentAt!.getTime()).toBeGreaterThanOrEqual(now)
      // A released invitation lives a full lifetime from its send.
      expect(first.expiresAt.getTime()).toBeGreaterThanOrEqual(now + LIFETIME)
      expect(await rowOf('second@acme.example')).toMatchObject({ status: 'pending' })
      expect(await rowOf('third@acme.example')).toMatchObject({
        status: 'held',
        lastSentAt: null,
        magicLinkTokens: [],
      })

      expect(hoisted.delivery.mock.calls.map(([mail]) => mail)).toEqual([
        expect.objectContaining({
          workspaceName: 'Acme',
          inviteLink: 'https://acme.example/link/1',
          personalMessage: 'Welcome',
        }),
        expect.objectContaining({ inviteLink: 'https://acme.example/link/2' }),
      ])
      expect(hoisted.delivery.mock.calls[1][0].personalMessage).toBeUndefined()
      expect(hoisted.audit.mock.calls.map(([event]) => event)).toEqual([
        expect.objectContaining({
          event: 'portal.invite.sent',
          actor: { type: 'system' },
          target: { type: 'invitation', id: first.id },
          metadata: expect.objectContaining({
            email: 'first@acme.example',
            released: true,
            hasMessage: true,
          }),
        }),
        expect.objectContaining({ event: 'portal.invite.sent' }),
      ])
    })

    it('sends every held invitation once no limit is set', async () => {
      const now = Date.now()
      for (const [index, name] of ['a', 'b', 'c'].entries()) {
        await seedHeld(`${name}@acme.example`, new Date(now - (3 - index) * HOUR))
      }

      expect(await releaseHeldPortalInvitations()).toEqual({ released: 3, failed: 0 })
      const rows = await testDb.select().from(invitation).orderBy(asc(invitation.createdAt))
      expect(rows.map((row) => row.status)).toEqual(['pending', 'pending', 'pending'])
      expect(hoisted.delivery).toHaveBeenCalledTimes(3)
    })

    it('sends nothing while the limit is used up', async () => {
      hoisted.limit = 1
      await seedInvite({ email: 'sent@acme.example' })
      await seedHeld('held@acme.example', new Date(Date.now() - HOUR))

      expect(await releaseHeldPortalInvitations()).toEqual({ released: 0, failed: 0 })
      expect(await rowOf('held@acme.example')).toMatchObject({ status: 'held' })
      expect(hoisted.mint).not.toHaveBeenCalled()
      expect(hoisted.delivery).not.toHaveBeenCalled()
    })

    it('leaves an invitation held when its email fails, and sends the others', async () => {
      const now = Date.now()
      const created = new Date(now - 2 * HOUR)
      hoisted.limit = 2
      const failedId = await seedHeld('fails@acme.example', created, 'Welcome')
      await seedHeld('works@acme.example', new Date(now - HOUR))
      hoisted.delivery.mockRejectedValueOnce(new Error('provider unavailable'))

      expect(await releaseHeldPortalInvitations()).toEqual({ released: 1, failed: 1 })
      // The send its release recorded is taken back with it.
      expect(await sendsOf(failedId)).toHaveLength(0)

      expect(await rowOf('fails@acme.example')).toMatchObject({
        status: 'held',
        heldMessage: 'Welcome',
        lastSentAt: null,
        magicLinkTokens: [],
        expiresAt: new Date(created.getTime() + LIFETIME),
      })
      // The link that never went out is revoked.
      expect(hoisted.revoke).toHaveBeenCalledExactlyOnceWith('link-token-1')
      expect(await rowOf('works@acme.example')).toMatchObject({ status: 'pending' })
      expect(auditEvents()).toEqual(['portal.invite.sent'])

      // The failed one does not use up the limit: the next run sends it.
      expect(await releaseHeldPortalInvitations()).toEqual({ released: 1, failed: 0 })
      expect(await rowOf('fails@acme.example')).toMatchObject({
        status: 'pending',
        heldMessage: null,
      })
    })

    it('takes one invitation at a time, so a run that stops leaves the rest held', async () => {
      const now = Date.now()
      await seedHeld('first@acme.example', new Date(now - 3 * HOUR))
      await seedHeld('second@acme.example', new Date(now - 2 * HOUR))
      await seedHeld('third@acme.example', new Date(now - HOUR))
      const duringFirstEmail: Array<{ status: string; magicLinkTokens: string[] }> = []
      hoisted.delivery.mockImplementationOnce(async () => {
        const rows = await testDb.select().from(invitation).orderBy(asc(invitation.createdAt))
        duringFirstEmail.push(
          ...rows.map(({ status, magicLinkTokens }) => ({ status, magicLinkTokens }))
        )
        return { sent: true }
      })

      expect(await releaseHeldPortalInvitations()).toEqual({ released: 3, failed: 0 })

      // Only the invitation being emailed has left `held`, and its link is
      // already on the row, where a cancel revokes it.
      expect(duringFirstEmail).toEqual([
        { status: 'pending', magicLinkTokens: ['link-token-1'] },
        { status: 'held', magicLinkTokens: [] },
        { status: 'held', magicLinkTokens: [] },
      ])
    })

    it('releases an invitation whose email is not delivered, as a first send does', async () => {
      const id = await seedHeld('held@acme.example', new Date(Date.now() - HOUR), 'Welcome')
      hoisted.delivery.mockResolvedValue({ sent: false, reason: 'no_provider' })

      expect(await releaseHeldPortalInvitations()).toEqual({ released: 0, failed: 0 })

      // Pending with its link on the row, so the link can be copied.
      expect(await rowOf('held@acme.example')).toMatchObject({
        status: 'pending',
        magicLinkTokens: ['link-token-1'],
      })
      expect(hoisted.revoke).not.toHaveBeenCalled()
      // No email went out: it uses no place, and the audit entry says so.
      expect(await sendsOf(id)).toHaveLength(0)
      expect(hoisted.audit.mock.calls.map(([event]) => event)).toMatchObject([
        { event: 'portal.invite.sent', metadata: { released: true, emailSent: false } },
      ])
    })

    it('leaves an invitation held when its link cannot be minted, and sends the others', async () => {
      const now = Date.now()
      await seedHeld('fails@acme.example', new Date(now - 2 * HOUR), 'Welcome')
      await seedHeld('works@acme.example', new Date(now - HOUR))
      hoisted.mint.mockRejectedValueOnce(new Error('mint unavailable'))

      expect(await releaseHeldPortalInvitations()).toEqual({ released: 1, failed: 1 })

      expect(await rowOf('fails@acme.example')).toMatchObject({
        status: 'held',
        heldMessage: 'Welcome',
        lastSentAt: null,
        magicLinkTokens: [],
      })
      expect(await rowOf('works@acme.example')).toMatchObject({ status: 'pending' })
    })

    it('does not send a held invitation that has expired', async () => {
      await seedHeld('stale@acme.example', new Date(Date.now() - LIFETIME - HOUR))

      expect(await releaseHeldPortalInvitations()).toEqual({ released: 0, failed: 0 })
      expect(hoisted.delivery).not.toHaveBeenCalled()
    })

    it('does not send an invitation canceled while it waited for its email', async () => {
      const id = await seedHeld('held@acme.example', new Date(Date.now() - HOUR), 'Welcome')
      hoisted.mint.mockImplementationOnce(async () => {
        await testDb.update(invitation).set({ status: 'canceled' }).where(eq(invitation.id, id))
        return { token: 'late-token', url: 'https://acme.example/link/late', sealedAddress: 's' }
      })

      expect(await releaseHeldPortalInvitations()).toEqual({ released: 0, failed: 0 })
      expect(await rowOf('held@acme.example')).toMatchObject({ status: 'canceled' })
      expect(hoisted.revoke).toHaveBeenCalledExactlyOnceWith('late-token')
      expect(hoisted.delivery).not.toHaveBeenCalled()
    })
  })

  describe('the release job', () => {
    it('is scheduled only while an invitation is held', async () => {
      expect(await hasHeldPortalInvitations()).toBe(false)
      await seedInvite({ email: 'pending@acme.example' })
      expect(await hasHeldPortalInvitations()).toBe(false)
      await seedHeld('held@acme.example', new Date())
      expect(await hasHeldPortalInvitations()).toBe(true)
      expect(await portalInviteReleaseDue()).toBe(true)
    })

    it('drops recorded sends too old to count each time the schedule is checked', async () => {
      const old = await seedInvite({
        email: 'old@acme.example',
        createdAt: new Date(Date.now() - 3 * DAY),
        lastSentAt: new Date(Date.now() - 25 * HOUR),
      })
      const recent = await seedInvite({
        email: 'recent@acme.example',
        lastSentAt: new Date(Date.now() - 23 * HOUR),
      })

      expect(await portalInviteReleaseDue()).toBe(false)
      expect(await sendsOf(old)).toHaveLength(0)
      expect(await sendsOf(recent)).toHaveLength(1)
    })

    it('sends what the limit allows when it runs', async () => {
      await seedHeld('held@acme.example', new Date(Date.now() - HOUR), 'Welcome')

      await runPortalInviteRelease({} as Parameters<typeof runPortalInviteRelease>[0])
      expect(await rowOf('held@acme.example')).toMatchObject({ status: 'pending' })
      expect(hoisted.delivery).toHaveBeenCalledTimes(1)
      expect(await hasHeldPortalInvitations()).toBe(false)
    })

    it('runs every 15 minutes, a few workspaces at a time, and retries after a pause', async () => {
      const job = JOB_DEFINITIONS.find((definition) => definition.name === 'portal-invite-release')
      expect(job).toMatchObject({ cron: '*/15 * * * *', concurrency: 1 })
      expect(job!.fleetConcurrency).toBeGreaterThanOrEqual(2)
      expect(job!.fleetConcurrency).toBeLessThanOrEqual(4)
      expect(job!.retryBackoffMs).toBeGreaterThan(0)
      expect(await job!.handler()).toBe(runPortalInviteRelease)
      expect(HELD_INVITES_REQUIRE_MIGRATION).toBe('0376_portal_invite_sends')
    })
  })
})
