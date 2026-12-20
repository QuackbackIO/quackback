import { afterAll, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import { createId } from '@quackback/ids'
import { createDbFromSql } from '@/lib/server/__tests__/db-test-fixture'
import { requireTestDatabaseUrl } from '@/lib/server/__tests__/test-database'
import { eq, invitation, user } from '@/lib/server/db'

// Two concurrent transactions must see one another's committed invitations.
// Use a dedicated pool and remove just this test's rows in finally.
const pool = postgres(requireTestDatabaseUrl(), { max: 3, onnotice: () => {} })
const database = createDbFromSql(pool)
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
  try {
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
    expect(pending).toMatchObject([{ kind: 'portal', status: 'pending' }])
    expect(pending[0].magicLinkTokens).toHaveLength(1)
    const unused = tokens.filter((token) => !pending[0].magicLinkTokens.includes(token))
    expect(unused).toHaveLength(1)
    expect(revoke).toHaveBeenCalledExactlyOnceWith(unused[0])
  } finally {
    release()
    await database.delete(invitation).where(eq(invitation.email, email))
    await database.delete(user).where(eq(user.id, id))
  }
})
