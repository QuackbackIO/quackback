/**
 * Role changes, team admissions and removals use independent connections.
 * Hold the team or account lock until both writers have queued, then
 * release the writes. A missing lock fails the queue check.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import { createId, type UserId, type InviteId, type RoleId } from '@quackback/ids'
import { createDbFromSql } from '@/lib/server/__tests__/db-test-fixture'
import { requireTestDatabaseUrl } from '@/lib/server/__tests__/test-database'
import {
  type Transaction,
  account,
  apiKeys,
  eq,
  invitation,
  settings,
  principal,
  principalRoleAssignments,
  roles,
  session,
  user,
} from '@/lib/server/db'
import { ALL_PERMISSIONS } from '@/lib/shared/permissions'
import { acceptInvitationFn } from '../../../functions/invitations'
import { REATTRIBUTE_STEPS } from '../principal-reattribute'
import { vouchForEnforcedAddress } from '@/lib/server/auth/enforcing-provider-email'
import { identifyPortalUser, updatePortalUser, writeUserUpdates } from '../../users/user.identify'
import { reevaluateSegmentsForPerson } from '../../segments/segment-person-change'
import { removePortalUser } from '../../users/user.service'
import { deleteAnonymousIdentity, setPrincipalRole } from '../principal.factory'
import { updateMemberRole, removeTeamMember } from '../principal.service'
import { deleteRole } from '../../roles/role.service'
import { createApiKey, setWorkspaceKeyRole } from '../../api-keys/api-key.service'
import { lockTeamRoles } from '../../roles/role-write-lock'

const state = vi.hoisted(() => ({ db: null as unknown, session: vi.fn() }))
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
vi.mock('@tanstack/react-start', () => ({
  createServerFn: () => {
    const chain: Record<string, unknown> = {}
    chain.validator = () => chain
    chain.handler = (handler: (args: { data?: unknown }) => Promise<unknown>) =>
      Object.assign((args?: { data?: unknown }) => handler(args ?? {}), chain)
    return chain
  },
}))
vi.mock('@tanstack/react-start/server', () => ({ getRequestHeaders: () => new Headers() }))
vi.mock('@/lib/server/auth/session', () => ({ getSession: state.session }))
vi.mock('@/lib/server/domains/settings/tier-limits.service', () => ({
  getTierLimits: async () => ({ maxTeamSeats: null }),
}))
vi.mock('@/lib/server/domains/teams', () => ({ addPrincipalToDefaultTeam: vi.fn() }))
vi.mock('@/lib/server/auth/magic-link-mint', () => ({
  revokeMagicLinkTokens: vi.fn(async () => {}),
}))
vi.mock('@/lib/server/storage/s3', () => ({ getPublicUrlOrNull: () => null }))
vi.mock('@/lib/server/cache', () => ({
  cacheDel: vi.fn(),
  CACHE_KEYS: { PRINCIPAL_BY_USER: (id: string) => `principal:user:${id}` },
}))
vi.mock('@/lib/server/domains/plan-limits/plan-limits.service', () => ({
  isCapEnforced: async () => false,
}))
vi.mock('../../segments/segment-person-change', () => ({
  reevaluateSegmentsForPerson: vi.fn(),
  reevaluateSegmentsForAudience: vi.fn(),
  reevaluateSegmentsForNewcomer: vi.fn(),
}))
vi.mock('../membership-sync', () => ({ enqueueMembershipSync: vi.fn(async () => {}) }))

const schema = 'role_save_' + randomUUID().replaceAll('-', '')
const pool = postgres(requireTestDatabaseUrl(), {
  max: 5,
  prepare: false,
  onnotice: () => {},
  connection: { search_path: schema, application_name: schema },
})
const db = createDbFromSql(pool)
state.db = db

beforeAll(async () => {
  await pool`create schema ${pool(schema)}`
  for (const table of [
    'user',
    'principal',
    'roles',
    'permissions',
    'role_permissions',
    'principal_role_assignments',
    'sso_recovery_code',
    'api_keys',
    'events',
    'job_queue',
    'invitation',
    'settings',
    'session',
    'account',
    'audit_log',
    'post_votes',
    ...new Set(REATTRIBUTE_STEPS.map((step) => step.table)),
  ]) {
    await pool`create table ${pool(table)} (like public.${pool(table)} including all)`
  }
  await db
    .insert(settings)
    .values({ id: createId('workspace'), name: 'Test', slug: 'test', createdAt: new Date() })
  // LIKE copies indexes but leaves out these cascades.
  await pool`alter table principal_role_assignments add foreign key (role_id) references roles (id) on delete cascade`
  await pool`alter table session add foreign key (user_id) references "user" (id) on delete cascade`
}, 60_000)
afterAll(async () => {
  try {
    await pool`drop schema if exists ${pool(schema)} cascade`
  } finally {
    await pool.end()
  }
})

async function waitForWriters(count: number, teamLock = true) {
  await vi.waitFor(
    async () => {
      const [{ waiting }] = await pool<{ waiting: number }[]>`
      select count(distinct pid)::int as waiting from pg_locks l join pg_stat_activity a using(pid)
      where a.application_name = ${schema} and not l.granted and (not ${teamLock} or l.locktype = 'advisory')`
      expect(waiting, teamLock ? 'writers queued on the team lock' : 'blocked writers').toBe(count)
    },
    { timeout: 10_000, interval: 50 }
  )
}

// Both writers must finish their preliminary reads before either can write.
// Wait for the real Postgres lock queue instead of assuming a fixed delay.
async function queued(
  first: () => Promise<unknown>,
  second: () => Promise<unknown>,
  hold?: (tx: Transaction) => Promise<unknown>
) {
  const pending: Array<Promise<PromiseSettledResult<unknown>>> = []
  try {
    await db.transaction(async (tx) => {
      if (hold) await hold(tx)
      else await lockTeamRoles(tx)
      for (const write of [first, second]) {
        pending.push(Promise.allSettled([write()]).then(([result]) => result))
        await waitForWriters(pending.length, !hold)
      }
    })
  } finally {
    await Promise.all(pending)
  }
  return Promise.all(pending)
}

async function seedMember() {
  const userId = createId('user')
  const email = userId + '@example.test'
  const target = createId('principal')
  const admin = createId('principal')
  const source = createId('role')
  const replacement = createId('role')
  await db.insert(user).values({ id: userId, email, emailVerified: true, name: 'Pat' })
  await db.insert(principal).values([
    { id: target, userId, role: 'member', type: 'user', createdAt: new Date() },
    { id: admin, role: 'admin', type: 'user', createdAt: new Date() },
  ])
  await db.insert(roles).values([
    { id: source, key: source, name: source, isSystem: false },
    { id: replacement, key: replacement, name: replacement, isSystem: false },
  ])
  await db.insert(principalRoleAssignments).values({ principalId: target, roleId: source })
  const editor = { principalId: admin, permissions: ALL_PERMISSIONS }
  const save = () =>
    updateMemberRole(target, 'member', admin, null, undefined, {
      assignRoleId: source,
      granterPermissions: ALL_PERMISSIONS,
      granterRole: 'admin',
    })
  const remove = () => removeTeamMember(target, admin, null, undefined, { granterRole: 'admin' })
  const drop = () => deleteRole(source, { reassignToRoleId: replacement }, editor)
  const held = async () => {
    const rows = await db
      .select({ roleId: principalRoleAssignments.roleId })
      .from(principalRoleAssignments)
      .where(eq(principalRoleAssignments.principalId, target))
    return rows.map((row) => row.roleId)
  }
  return { target, userId, email, source, replacement, editor, save, remove, drop, held }
}
const ok = { status: 'fulfilled' }
const missing = (code: string) => ({ status: 'rejected', reason: { code } })

it.each(['save', 'delete'])(
  'serializes role changes with %s first',
  async (first) => {
    const { save, drop, replacement, held } = await seedMember()
    const results = first === 'save' ? await queued(save, drop) : await queued(drop, save)
    const deleted = { ...ok, value: { reassignedCount: 1 } }
    expect(results).toMatchObject(
      first === 'save' ? [ok, deleted] : [deleted, missing('ROLE_NOT_FOUND')]
    )
    expect(await held()).toEqual([replacement])
  },
  30000
)

it.each(['create', 'delete'])(
  'serializes creation of a workspace key with role deletion, %s first',
  async (first) => {
    const { source, replacement, editor, drop } = await seedMember()
    const create = () =>
      createApiKey(
        { name: 'Reader', kind: 'workspace', roleId: source, scopes: ['read:feedback'] },
        editor.principalId,
        { ...editor, role: 'admin' }
      )
    const results = first === 'create' ? await queued(create, drop) : await queued(drop, create)
    expect(results).toMatchObject(
      first === 'create'
        ? [ok, { ...ok, value: { reassignedCount: 2 } }]
        : [{ ...ok, value: { reassignedCount: 1 } }, missing('ROLE_NOT_FOUND')]
    )
    const issued = await db
      .select({ principalId: apiKeys.principalId })
      .from(apiKeys)
      .where(eq(apiKeys.createdById, editor.principalId))
    expect(issued).toHaveLength(first === 'create' ? 1 : 0)
    if (issued.length) {
      const grants = await db
        .select({
          roleId: principalRoleAssignments.roleId,
          teamId: principalRoleAssignments.teamId,
        })
        .from(principalRoleAssignments)
        .where(eq(principalRoleAssignments.principalId, issued[0].principalId))
      expect(grants).toEqual([{ roleId: replacement, teamId: null }])
    }
  },
  30000
)

it.each(['edit', 'delete'])(
  'serializes a workspace key edit with role deletion, %s first',
  async (first) => {
    const { source, replacement, editor, drop } = await seedMember()
    const granter = { ...editor, role: 'admin' as const }
    const { apiKey } = await createApiKey(
      { name: 'Reader', kind: 'workspace', roleId: replacement, scopes: ['read:feedback'] },
      editor.principalId,
      granter
    )
    const edit = () => setWorkspaceKeyRole(apiKey.id, source, granter, editor.principalId)
    const results = first === 'edit' ? await queued(edit, drop) : await queued(drop, edit)
    expect(results).toMatchObject(
      first === 'edit'
        ? [ok, { ...ok, value: { reassignedCount: 2 } }]
        : [{ ...ok, value: { reassignedCount: 1 } }, missing('ROLE_NOT_FOUND')]
    )
    const grants = await db
      .select({ roleId: principalRoleAssignments.roleId, teamId: principalRoleAssignments.teamId })
      .from(principalRoleAssignments)
      .where(eq(principalRoleAssignments.principalId, apiKey.principalId))
    expect(grants).toEqual([{ roleId: replacement, teamId: null }])
  },
  30000
)

it.each(['duplicate', 'opposite'])(
  'rejects a second deletion (%s) after the first one commits',
  async (variant) => {
    const { drop, source, replacement, editor, held } = await seedMember()
    const again =
      variant === 'duplicate'
        ? drop
        : () => deleteRole(replacement, { reassignToRoleId: source }, editor)
    expect(await queued(drop, again)).toMatchObject([
      { ...ok, value: { reassignedCount: 1 } },
      missing('ROLE_NOT_FOUND'),
    ])
    expect(await held()).toEqual([replacement])
  },
  30000
)

it.each(['save', 'remove'])(
  'does not restore a removed teammate with %s first',
  async (first) => {
    const { save, remove, target, held } = await seedMember()
    const results = first === 'save' ? await queued(save, remove) : await queued(remove, save)
    expect(results).toMatchObject([ok, first === 'save' ? ok : missing('MEMBER_NOT_FOUND')])
    expect((await db.query.principal.findFirst({ where: eq(principal.id, target) }))?.role).toBe(
      'user'
    )
    expect(await held()).toEqual([])
  },
  30000
)

it.each(['promote', 'remove'])(
  'does not restore a removed teammate as Admin with %s first',
  async (first) => {
    const { target, editor, remove, held } = await seedMember()
    const promote = () =>
      updateMemberRole(target, 'admin', editor.principalId, null, undefined, {
        granterPermissions: ALL_PERMISSIONS,
        granterRole: 'admin',
      })
    const results =
      first === 'promote' ? await queued(promote, remove) : await queued(remove, promote)
    expect(results).toMatchObject([ok, first === 'promote' ? ok : missing('MEMBER_NOT_FOUND')])
    expect((await db.query.principal.findFirst({ where: eq(principal.id, target) }))?.role).toBe(
      'user'
    )
    expect(await held()).toEqual([])
  },
  30000
)

async function invite(
  { userId, email, source }: { userId: UserId; email: string; source: RoleId },
  invitationId: InviteId
) {
  await db.insert(invitation).values({
    id: invitationId,
    email,
    role: 'member',
    roleId: source,
    kind: 'team',
    status: 'pending',
    expiresAt: new Date(Date.now() + 86_400_000),
    createdAt: new Date(),
    inviterId: userId,
  })
  state.session.mockResolvedValue({
    user: { id: userId, email, emailVerified: true, name: 'Pat' },
    session: { id: randomUUID() },
  })
}

// Accepting a pending invitation or provisioning on sign-in can admit a
// former teammate. A record edit above must never do that.
it.each(['accept', 'provision'] as const)(
  'serializes %s with removal in both orders',
  async (method) => {
    for (const removeFirst of [true, false]) {
      const { remove, target, source, userId, email, held } = await seedMember()
      const invitationId = createId('invite')
      if (method === 'accept') await invite({ userId, email, source }, invitationId)
      const admit =
        method === 'accept'
          ? () => acceptInvitationFn({ data: { invitationId } })
          : () => setPrincipalRole({ userId }, 'member', { assignRoleId: source })
      const results = removeFirst ? await queued(remove, admit) : await queued(admit, remove)
      expect(results).toMatchObject([ok, ok])
      expect((await db.query.principal.findFirst({ where: eq(principal.id, target) }))?.role).toBe(
        removeFirst ? 'member' : 'user'
      )
      expect(await held()).toEqual(removeFirst ? [source] : [])
      if (method === 'accept') {
        expect(
          (await db.query.invitation.findFirst({ where: eq(invitation.id, invitationId) }))?.status
        ).toBe('accepted')
      }
    }
  },
  45000
)

it.each(['member', 'admin'] as const)(
  'keeps a portal user promoted to %s while deletion waits',
  async (role) => {
    const { target, userId, remove } = await seedMember()
    await remove()
    const results = await queued(
      () => setPrincipalRole({ principalId: target }, role),
      () => removePortalUser(target)
    )
    expect(results).toMatchObject([ok, missing('USER_NOT_FOUND')])
    expect(await db.query.principal.findFirst({ where: eq(principal.id, target) })).toMatchObject({
      userId,
      role,
    })
  },
  30000
)

it.each([
  ['member', 'without'],
  ['admin', 'without'],
  ['member', 'with'],
  ['admin', 'with'],
] as const)(
  'serializes admission as %s and portal removal in either order, %s a previous personal key',
  async (role, history) => {
    for (const removeFirst of [false, true]) {
      const { target, userId, editor, remove } = await seedMember()
      if (history === 'with')
        await createApiKey({ kind: 'personal', name: 'Own', scopes: ['read:feedback'] }, target)
      await remove()
      const keys = await db
        .select({ kind: apiKeys.kind, revokedAt: apiKeys.revokedAt })
        .from(apiKeys)
        .where(eq(apiKeys.createdById, target))
      expect(keys).toEqual(
        history === 'without' ? [] : [{ kind: 'personal', revokedAt: expect.any(Date) }]
      )
      await db.insert(account).values({
        userId,
        accountId: randomUUID(),
        providerId: 'github',
        updatedAt: new Date(),
      })
      const admit = () =>
        updateMemberRole(target, role, editor.principalId, null, undefined, {
          granterRole: 'admin',
          granterPermissions: ALL_PERMISSIONS,
        })
      const erase = () => removePortalUser(target)
      const results = await queued(removeFirst ? erase : admit, removeFirst ? admit : erase)
      expect(results).toMatchObject([
        ok,
        missing(removeFirst ? 'ALREADY_MEMBER' : 'USER_NOT_FOUND'),
      ])
      const saved = await db.query.principal.findFirst({ where: eq(principal.id, target) })
      if (removeFirst) expect(saved).toBeUndefined()
      else expect(saved).toMatchObject({ userId, role })
    }
  },
  45000
)

function newSession(userId: UserId) {
  return {
    id: randomUUID(),
    userId,
    token: randomUUID(),
    expiresAt: new Date(Date.now() + 86_400_000),
    updatedAt: new Date(),
  }
}

it.each([
  ['identify', 'verify'],
  ['identify', 'remove'],
  ['SSO', 'verify'],
  ['SSO', 'remove'],
])(
  'clears old sessions when %s races portal removal with %s first',
  async (proof, first) => {
    const { target, userId, remove } = await seedMember()
    await remove()
    // SSO rejects reserved suffixes such as .test.
    const email = `${userId}@example.com`
    await db.update(user).set({ email, emailVerified: false }).where(eq(user.id, userId))
    await db.insert(session).values(newSession(userId))

    const verify = () =>
      proof === 'identify'
        ? writeUserUpdates(userId, { emailVerified: true }, false)
        : vouchForEnforcedAddress({
            registrationId: 'oidc_test',
            accountId: randomUUID(),
            email,
            providers: [
              {
                id: 'idp_test',
                registrationId: 'oidc_test',
                showButton: true,
                domains: [
                  { name: 'example.com', enforced: true, verifiedAt: '2026-01-01T00:00:00Z' },
                ],
              },
            ],
          })
    const erase = () => removePortalUser(target)
    // If removal locks a session before it can update the account, it
    // deadlocks with the verification that is waiting to clear that session.
    const results = await queued(
      first === 'verify' ? verify : erase,
      first === 'verify' ? erase : verify,
      (tx) => tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for('update')
    )

    expect(results).toMatchObject([ok, ok])
    expect(
      await db.query.principal.findFirst({ where: eq(principal.userId, userId) })
    ).toBeUndefined()
    expect(await db.query.user.findFirst({ where: eq(user.id, userId) })).toMatchObject({
      emailVerified: true,
    })
    expect(await db.select().from(session).where(eq(session.userId, userId))).toHaveLength(0)
  },
  30_000
)

it('revokes a session committed just before portal removal gets the account lock', async () => {
  const { target, userId, remove } = await seedMember()
  await remove()
  await db.update(user).set({ emailVerified: false }).where(eq(user.id, userId))
  await db.insert(session).values(newSession(userId))

  const pending: Array<Promise<PromiseSettledResult<void>[]>> = []
  try {
    await db.transaction(async (tx) => {
      await tx.update(user).set({ emailVerified: true }).where(eq(user.id, userId))
      // Neither the verification nor this new session is visible to the remover yet.
      await tx.insert(session).values(newSession(userId))
      pending.push(Promise.allSettled([removePortalUser(target)]))
      await waitForWriters(1, false)
    })
  } finally {
    await Promise.all(pending)
  }
  expect(await pending[0]).toMatchObject([ok])

  expect(
    await db.query.principal.findFirst({ where: eq(principal.userId, userId) })
  ).toBeUndefined()
  expect(await db.select().from(session).where(eq(session.userId, userId))).toHaveLength(0)
}, 30_000)

it.each(['verify', 'delete'])(
  'clears the anonymous account and its sessions with %s first',
  async (first) => {
    const { target, userId, remove } = await seedMember()
    await remove()
    await db.update(principal).set({ type: 'anonymous' }).where(eq(principal.id, target))
    await db
      .update(user)
      .set({ isAnonymous: true, emailVerified: false })
      .where(eq(user.id, userId))
    await db.insert(session).values(newSession(userId))

    const erase = () =>
      db.transaction((tx) => deleteAnonymousIdentity({ principalId: target, userId }, tx))
    const verify = () => writeUserUpdates(userId, { emailVerified: true }, false)
    const results = await queued(
      first === 'verify' ? verify : erase,
      first === 'verify' ? erase : verify,
      (tx) => tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for('update')
    )
    expect(results).toMatchObject([ok, ok])
    expect(await db.query.principal.findFirst({ where: eq(principal.id, target) })).toBeUndefined()
    expect(await db.query.user.findFirst({ where: eq(user.id, userId) })).toBeUndefined()
    expect(await db.select().from(session).where(eq(session.userId, userId))).toHaveLength(0)
  },
  30_000
)

it.each(['remove', 'promote'])(
  'applies an edit by portal ID only while the person is still a portal user (%s)',
  async (action) => {
    for (const editFirst of [true, false]) {
      const { target, userId, remove } = await seedMember()
      await remove()
      await db.update(user).set({ emailVerified: false }).where(eq(user.id, userId))
      const externalId = randomUUID()
      const edit = () =>
        updatePortalUser(target, { name: 'Renamed', emailVerified: true, externalId })
      const change =
        action === 'remove'
          ? () => removePortalUser(target)
          : () => setPrincipalRole({ principalId: target }, 'member')
      vi.mocked(reevaluateSegmentsForPerson).mockClear()
      const results = await queued(editFirst ? edit : change, editFirst ? change : edit, (tx) =>
        tx
          .select({ id: principal.id })
          .from(principal)
          .where(eq(principal.id, target))
          .for('update')
      )
      expect(results).toMatchObject([ok, editFirst ? ok : missing('USER_NOT_FOUND')])
      const signals = vi
        .mocked(reevaluateSegmentsForPerson)
        .mock.calls.filter(([, , source]) => source === 'api_update')
      expect(signals).toHaveLength(editFirst ? 1 : 0)
      const saved = await db.query.user.findFirst({ where: eq(user.id, userId) })
      expect(saved).toMatchObject({ name: editFirst ? 'Renamed' : 'Pat', emailVerified: editFirst })
      // An edit must never restore the external key on a removed account.
      expect(JSON.parse(saved?.metadata || '{}')._externalUserId).toBe(
        editFirst && action === 'promote' ? externalId : undefined
      )
      const person = await db.query.principal.findFirst({ where: eq(principal.id, target) })
      if (action === 'remove') expect(person).toBeUndefined()
      else
        expect(person).toMatchObject({ role: 'member', displayName: editFirst ? 'Renamed' : null })
    }
  },
  45_000
)

it('allows a fresh identify by email after removal but refuses an edit by the old ID', async () => {
  const { target, userId, email, remove } = await seedMember()
  await remove()
  await removePortalUser(target)
  const joined = await identifyPortalUser({ email, name: 'Returned' })
  expect(joined).toMatchObject({ created: true, userId, name: 'Returned' })
  expect(joined.principalId).not.toBe(target)
  await expect(updatePortalUser(target, { name: 'Old request' })).rejects.toMatchObject({
    code: 'USER_NOT_FOUND',
  })
  expect(await db.query.user.findFirst({ where: eq(user.id, userId) })).toMatchObject({
    name: 'Returned',
  })
})
