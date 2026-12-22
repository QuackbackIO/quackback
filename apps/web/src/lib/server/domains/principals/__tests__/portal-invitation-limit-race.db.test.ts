import { afterAll, beforeEach, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import { createId, type UserId } from '@quackback/ids'
import { createDbFromSql } from '@/lib/server/__tests__/db-test-fixture'
import { requireTestDatabaseUrl } from '@/lib/server/__tests__/test-database'
import { eq, gt, inArray, invitation, portalInviteSends, sql, user } from '@/lib/server/db'
import { OSS_TIER_LIMITS } from '@/lib/server/domains/settings/tier-limits.types'
import { withPortalInviteRows } from './portal-invite-rows-lock'

// Concurrent requests must see one another's committed invitations, so these
// run on a dedicated pool and remove just their own rows in finally. The limit
// is set above whatever else the database already counts as sent today.
const pool = postgres(requireTestDatabaseUrl(), { max: 6, onnotice: () => {} })
const database = createDbFromSql(pool)
afterAll(() => pool.end())

// A release reads the workspace's name. Committing a settings row here would
// show through to every other test file, so that one read is answered instead.
const databaseWithWorkspace = new Proxy(database, {
  get(target, prop, receiver) {
    if (prop !== 'query') return Reflect.get(target, prop, receiver)
    return { ...target.query, settings: { findFirst: async () => ({ name: 'Acme' }) } }
  },
})

let limit: number | null = null
let minted = 0
const delivery = vi.fn(async (_mail: { inviteLink: string }) => ({ sent: true }))
const mint = vi.fn(async ({ email }: { email: string }) => {
  minted += 1
  return {
    token: `race-link-${email}-${minted}`,
    url: `https://acme.example/${email}`,
    sealedAddress: 's',
  }
})
vi.doMock('@/lib/server/db', async () => ({
  ...(await vi.importActual<typeof import('@/lib/server/db')>('@/lib/server/db')),
  db: databaseWithWorkspace,
}))
vi.doMock('@/lib/server/domains/settings/tier-limits.service', () => ({
  getTierLimits: async () => ({ ...OSS_TIER_LIMITS, portalInvitesPerDay: limit }),
}))
vi.doMock('@/lib/server/audit/log', () => ({ recordAuditEvent: vi.fn(async () => undefined) }))
vi.doMock('@quackback/email', () => ({ sendPortalInviteEmail: delivery }))
vi.doMock('@/lib/server/config', async () => ({
  ...(await vi.importActual<typeof import('@/lib/server/config')>('@/lib/server/config')),
  getBaseUrl: () => 'https://acme.example',
}))
vi.doMock('@/lib/server/auth/magic-link-mint', () => ({
  mintMagicLinkUrl: mint,
  revokeMagicLinkToken: vi.fn(),
  revokeMagicLinkTokens: vi.fn(),
}))
vi.doMock('@/lib/server/email/recipient', () => ({ sealedRecipient: () => ({}) }))
vi.doMock('@/lib/server/email/email-locale', () => ({ recipientEmailLocale: async () => 'en' }))

beforeEach(() => {
  delivery.mockClear()
  mint.mockClear()
})

const DAY = 24 * 3_600_000

/** Portal invitation emails the database already counts as sent in the last 24 hours. */
async function sentToday(): Promise<number> {
  const [row] = await database
    .select({ count: sql<number>`count(*)::int` })
    .from(portalInviteSends)
    .where(gt(portalInviteSends.sentAt, new Date(Date.now() - DAY)))
  return row.count
}

async function withInviter<T>(run: (inviterId: UserId, tag: string) => Promise<T>): Promise<T> {
  const inviterId = createId('user') as UserId
  const tag = inviterId.slice(-12)
  await database
    .insert(user)
    .values({ id: inviterId, name: 'Inviter', email: `inviter-${tag}@acme.example` })
  try {
    return await withPortalInviteRows(pool, async () => {
      try {
        return await run(inviterId, tag)
      } finally {
        const own = database
          .select({ id: invitation.id })
          .from(invitation)
          .where(eq(invitation.inviterId, inviterId))
        await database.delete(portalInviteSends).where(inArray(portalInviteSends.invitationId, own))
        await database.delete(invitation).where(eq(invitation.inviterId, inviterId))
      }
    })
  } finally {
    await database.delete(user).where(eq(user.id, inviterId))
  }
}

it('lets two concurrent batches send no more than the limit between them', async () => {
  const { inviteCustomers } = await import('../portal-invitations')
  await withInviter(async (inviterId, tag) => {
    const context = {
      auth: { user: { id: inviterId }, settings: { name: 'Acme' } },
      actor: { userId: inviterId },
      headers: new Headers(),
    }
    limit = (await sentToday()) + 3
    const batch = (name: string) =>
      [1, 2, 3, 4].map((n) => `${name}${n}-${tag}@acme.example`.toLowerCase())

    const outcomes = await Promise.all(
      ['first', 'second'].map((name) => inviteCustomers({ emails: batch(name) }, context))
    )

    const results = outcomes.flatMap((outcome) => outcome.results)
    expect(results.every((result) => result.ok)).toBe(true)
    const held = results.filter((result) => result.ok && result.held)
    expect(held).toHaveLength(5)
    expect(delivery).toHaveBeenCalledTimes(3)
    expect(mint).toHaveBeenCalledTimes(3)

    const rows = await database.select().from(invitation).where(eq(invitation.inviterId, inviterId))
    expect(rows.filter((row) => row.status === 'pending')).toHaveLength(3)
    expect(rows.filter((row) => row.status === 'held')).toHaveLength(5)
    for (const row of rows.filter((row) => row.status === 'held')) {
      expect(row).toMatchObject({ lastSentAt: null, magicLinkTokens: [] })
    }
  })
})

it('releases each held invitation once when two runs overlap, within the limit', async () => {
  const { releaseHeldPortalInvitations } = await import('../portal-invite-release')
  await withInviter(async (inviterId, tag) => {
    const emails = [1, 2, 3, 4, 5].map((n) => `held${n}-${tag}@acme.example`.toLowerCase())
    const start = Date.now() - 10 * DAY
    await database.insert(invitation).values(
      emails.map((email, index) => ({
        id: createId('invite'),
        email,
        kind: 'portal' as const,
        role: null,
        status: 'held',
        // Older than any invitation another test file holds, so these go first.
        createdAt: new Date(start + index * 1000),
        expiresAt: new Date(Date.now() + DAY),
        lastSentAt: null,
        heldMessage: `Welcome ${index}`,
        inviterId,
      }))
    )
    limit = (await sentToday()) + 3

    const runs = await Promise.all([
      releaseHeldPortalInvitations(),
      releaseHeldPortalInvitations(),
      releaseHeldPortalInvitations(),
    ])

    expect(runs.reduce((total, run) => total + run.released, 0)).toBe(3)
    expect(runs.reduce((total, run) => total + run.failed, 0)).toBe(0)
    const sentTo = delivery.mock.calls.map(([mail]) => mail.inviteLink)
    // Oldest first, and nobody is emailed twice.
    expect([...sentTo].sort()).toEqual(emails.slice(0, 3).map((e) => `https://acme.example/${e}`))

    const rows = await database
      .select()
      .from(invitation)
      .where(inArray(invitation.email, emails))
      .orderBy(invitation.createdAt)
    expect(rows.map((row) => row.status)).toEqual(['pending', 'pending', 'pending', 'held', 'held'])
    for (const row of rows.slice(0, 3)) {
      expect(row.heldMessage).toBeNull()
      expect(row.magicLinkTokens).toHaveLength(1)
    }
    expect(rows[3]).toMatchObject({ heldMessage: 'Welcome 3', magicLinkTokens: [] })

    // A later run with the limit used up changes nothing.
    delivery.mockClear()
    expect(await releaseHeldPortalInvitations()).toEqual({ released: 0, failed: 0 })
    expect(delivery).not.toHaveBeenCalled()
  })
})
