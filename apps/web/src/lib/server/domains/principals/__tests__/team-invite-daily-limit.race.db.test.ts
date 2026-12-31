/**
 * Two requests after the last place in the daily team invitation limit, on
 * independent Postgres connections. The shared fixture keeps a test in one
 * transaction, where nothing can race, so this file uses an isolated schema.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import { createId, type InviteId } from '@quackback/ids'
import { createDbFromSql } from '@/lib/server/__tests__/db-test-fixture'
import { requireTestDatabaseUrl } from '@/lib/server/__tests__/test-database'
import { eq, invitation, settings, teamInviteSends, user } from '@/lib/server/db'
import { OSS_TIER_LIMITS } from '@/lib/server/domains/settings/tier-limits.types'
import { ALL_PERMISSIONS } from '@/lib/shared/permissions'
import type { TeamGranter } from '../team-invitation'

const state = vi.hoisted(() => ({ db: null as unknown, send: vi.fn(), mint: vi.fn() }))

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: new Proxy(
    {},
    {
      get(_, key) {
        const pool = state.db as Record<string | symbol, unknown>
        const value = pool[key]
        return typeof value === 'function' ? value.bind(pool) : value
      },
    }
  ),
}))
vi.mock('@/lib/server/domains/settings/tier-limits.service', () => ({
  getTierLimits: async () => ({ ...OSS_TIER_LIMITS, teamInvitesPerDay: 1 }),
}))
vi.mock('@quackback/email', () => ({ sendInvitationEmail: state.send }))
vi.mock('@/lib/server/auth/magic-link-mint', () => ({
  revokeMagicLinkToken: vi.fn(),
  revokeMagicLinkTokens: vi.fn(),
}))
vi.mock('@/lib/server/functions/invitation-magic-link', async (original) => ({
  ...(await original<typeof import('@/lib/server/functions/invitation-magic-link')>()),
  generateInvitationMagicLink: state.mint,
}))
vi.mock('@/lib/server/domains/plan-limits/plan-limits.cache', () => ({
  invalidatePlanLimits: vi.fn(),
}))
vi.mock('@/lib/server/email/recipient', () => ({ sealedRecipient: () => ({}) }))
vi.mock('@/lib/server/domains/onboarding/onboarding-email-copy', () => ({
  invitationCopyInMainLanguage: async () => ({}),
}))
vi.mock('@/lib/server/config', async (original) => ({
  ...(await original<typeof import('@/lib/server/config')>()),
  getBaseUrl: () => 'https://acme.example',
}))

const { addTeamMembers } = await import('../team-additions')
const { resendTeamInvitation } = await import('../team-invitation-lifecycle')

const schema = 'team_invite_race_' + randomUUID().replaceAll('-', '')
const pool = postgres(requireTestDatabaseUrl(), {
  max: 6,
  prepare: false,
  onnotice: () => {},
  connection: { search_path: schema },
})
const db = createDbFromSql(pool)
state.db = db

const granter: TeamGranter = {
  principalId: createId('principal'),
  userId: createId('user'),
  name: 'Pat',
  role: 'admin',
  permissions: ALL_PERMISSIONS,
}
const first = createId('invite') as InviteId
const second = createId('invite') as InviteId
const resend = (id: InviteId) => resendTeamInvitation(id, granter, 'Acme')

beforeAll(async () => {
  await pool`create schema ${pool(schema)}`
  for (const table of ['settings', 'user', 'principal', 'invitation', 'team_invite_sends']) {
    await pool`create table ${pool(table)} (like public.${pool(table)} including all)`
  }
  await db
    .insert(settings)
    .values({ id: createId('workspace'), name: 'Acme', slug: 'acme', createdAt: new Date() })
  await db
    .insert(user)
    .values({ id: granter.userId, email: 'pat@acme.example', name: granter.name })
})
beforeEach(async () => {
  vi.clearAllMocks()
  state.send.mockResolvedValue({ sent: true })
  state.mint.mockImplementation(async () => {
    const token = randomUUID()
    return { url: `https://acme.example/link/${token}`, token }
  })
  await db.delete(teamInviteSends)
  await db.delete(invitation)
  // Two invitations emailed long enough ago to leave the whole limit free.
  await db.insert(invitation).values(
    [first, second].map((id, n) => ({
      id,
      email: `invited${n}@acme.example`,
      role: 'member',
      status: 'pending',
      expiresAt: new Date(Date.now() + 86_400_000),
      lastSentAt: new Date(Date.now() - 2 * 86_400_000),
      createdAt: new Date(Date.now() - 2 * 86_400_000),
      inviterId: granter.userId,
    }))
  )
})
afterAll(async () => {
  try {
    await pool`drop schema if exists ${pool(schema)} cascade`
  } finally {
    await pool.end()
  }
})

/**
 * Hold the seat ledger until both requests are queued behind it, then let them
 * go. A request that reads the count without queuing fails the wait.
 */
async function race(...requests: Array<() => Promise<unknown>>) {
  let running!: Promise<PromiseSettledResult<unknown>[]>
  await pool.begin(async (holder) => {
    const [{ pid }] = await holder<{ pid: number }[]>`select pg_backend_pid() as pid`
    await holder`select id from settings for update`
    running = Promise.allSettled(requests.map((request) => request()))
    await vi.waitFor(
      async () => {
        const [{ waiting }] = await pool<{ waiting: number }[]>`
          with recursive queued as (
            select pid from pg_stat_activity where ${pid} = any(pg_blocking_pids(pid))
            union
            select a.pid from pg_stat_activity a join queued q on q.pid = any(pg_blocking_pids(a.pid))
          )
          select count(*)::int as waiting from queued`
        expect(waiting, 'requests waiting for the seat ledger').toBe(requests.length)
      },
      { timeout: 10_000, interval: 50 }
    )
  })
  return running
}

async function expectOnePlaceTaken(results: PromiseSettledResult<unknown>[]) {
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
  expect(results.find((r) => r.status === 'rejected')).toMatchObject({
    reason: { code: 'TEAM_INVITE_LIMIT', remaining: 0 },
  })
  expect(await db.select().from(teamInviteSends)).toHaveLength(1)
  expect(state.send).toHaveBeenCalledTimes(1)
}

it('gives the last place to one of two resends', async () => {
  await expectOnePlaceTaken(
    await race(
      () => resend(first),
      () => resend(second)
    )
  )
}, 20_000)

it('gives the last place to an added person or a resend, not both', async () => {
  const results = await race(
    () =>
      addTeamMembers({ principalIds: [], emails: ['new@acme.example'], role: 'member' }, granter, {
        workspace: { name: 'Acme' },
        actor: null,
      }),
    () => resend(first)
  )
  await expectOnePlaceTaken(results)
  const added = await db.select().from(invitation).where(eq(invitation.email, 'new@acme.example'))
  expect(added).toHaveLength(results[0].status === 'fulfilled' ? 1 : 0)
}, 20_000)
