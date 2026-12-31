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
  sql,
  account,
  apiKeys,
  eq,
  invitation,
  boards,
  conversationMessages,
  conversations,
  posts,
  postVotes,
  settings,
  principal,
  principalRoleAssignments,
  roles,
  session,
  user,
} from '@/lib/server/db'
import { ALL_PERMISSIONS, PERMISSIONS } from '@/lib/shared/permissions'
import type { Actor } from '@/lib/server/policy/types'
import { acceptInvitationFn } from '../../../functions/invitations'
import { changeOwnProfile } from '../own-profile'
import { changeOwnAvatar } from '../own-avatar'
import { DELETED_USER_PRINCIPAL_ID, REATTRIBUTE_STEPS } from '../principal-reattribute'
import { REPOINT_STEPS } from '../principal-repoint'
import { mergeLeadIntoUser } from '../../users/user.merge'
import {
  addAgentNote,
  appendAssistantReply,
  CSAT_CONVERSATION_OPEN,
  deleteConversationMessage,
  sendVisitorMessage,
} from '../../conversation/conversation.service'
import { editConversationMessage } from '../../conversation/conversation.edit'
import { vouchForEnforcedAddress } from '@/lib/server/auth/enforcing-provider-email'
import {
  absorbSignupIntoAnonymous,
  mergeAnonymousToIdentified,
} from '@/lib/server/auth/merge-anonymous'
import { identifyPortalUser, updatePortalUser, writeUserUpdates } from '../../users/user.identify'
import { reevaluateSegmentsForPerson } from '../../segments/segment-person-change'
import { removePortalUser } from '../../users/user.service'
import { deleteAnonymousIdentity, setPrincipalRole } from '../principal.factory'
import { updateMemberRole, removeTeamMember } from '../principal.service'
import { deleteRole } from '../../roles/role.service'
import { createApiKey, setWorkspaceKeyRole } from '../../api-keys/api-key.service'
import { createWidgetIdentityToken } from '@/lib/server/widget/identity-token'
import { Route as widgetIdentify } from '@/routes/api/widget/identify'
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
vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
}))
vi.mock('@/lib/server/domains/settings/settings.widget', () => ({
  getWidgetConfig: async () => ({ enabled: true }),
  getWidgetSecret: async () => 'widget-test',
}))
vi.mock('@/lib/server/auth/widget-rate-limit', () => ({
  checkWidgetIdentifyRateLimit: async () => ({ allowed: true }),
}))
vi.mock('@/lib/server/domains/segments/segment-membership.service', () => ({
  reconcileWidgetMemberships: vi.fn(),
}))
vi.mock('@/lib/server/domains/changelog/changelog-subscription.service', () => ({
  ensureAutoSubscribed: async () => {},
}))
vi.mock('@/lib/server/domains/posts/post.public', () => ({
  getAllUserVotedPostIds: async () => new Set(),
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

// Keep the visitor write real. Do not publish messages or contact anyone.
vi.mock('../../conversation/conversation.notify', () => ({ notifyVisitorMessage: vi.fn() }))
const github = vi.hoisted(() => ({
  updateGitHubIssueComment: vi.fn(),
  deleteGitHubIssueComment: vi.fn(),
}))
vi.mock('../../channels/github-deliver', () => github)
vi.mock('../../conversation/conversation.webhooks', () => ({
  emitMessageCreated: vi.fn(),
  emitMessageUpdated: vi.fn(),
  emitMessageDeleted: vi.fn(),
  emitMessageNoteCreated: vi.fn(),
  emitConversationCsatSubmitted: vi.fn(),
  recordVisitorEvents: async () => ({ deferred: true }),
}))
vi.mock('../../conversation/conversation.query', async (original) => ({
  ...(await original<typeof import('../../conversation/conversation.query')>()),
  conversationToDTO: (row: { id: string }) => ({ id: row.id }),
}))
vi.mock('@/lib/server/realtime/conversation-channels', () => ({
  publishAgentConversationEvent: vi.fn(),
  publishConversationOnlyEvent: vi.fn(),
  publishConversationEvent: vi.fn(),
  publishConversationMessage: vi.fn(),
  publishConversationUpdate: vi.fn(),
}))

vi.mock('../../assistant/assistant.orchestrator', () => ({
  attributeCsatIfLastHandler: vi.fn(),
}))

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
  for (const table of new Set([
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
    'widget_identified_session',
    'account',
    'audit_log',
    'boards',
    'post_votes',
    'conversation_message_reactions',
    'conversation_message_flags',
    'ticket_conversations',
    ...[...REATTRIBUTE_STEPS, ...REPOINT_STEPS].map((step) => step.table),
  ])) {
    await pool`create table ${pool(table)} (like public.${pool(table)} including all)`
  }
  await db
    .insert(settings)
    .values({ id: createId('workspace'), name: 'Test', slug: 'test', createdAt: new Date() })
  // LIKE copies indexes but leaves out these foreign key actions.
  await pool`alter table principal add foreign key (blocked_by_principal_id) references principal (id) on delete set null`
  await pool`alter table conversations add foreign key (visitor_principal_id) references principal (id) on delete restrict`
  await pool`alter table conversation_messages add foreign key (conversation_id) references conversations (id) on delete cascade`
  await pool`alter table conversation_messages add foreign key (principal_id) references principal (id) on delete restrict`
  await pool`alter table conversation_messages add foreign key (deleted_by_principal_id) references principal (id) on delete set null`
  await pool`alter table conversations add foreign key (assigned_agent_principal_id) references principal (id) on delete set null`
  await pool`alter table principal_role_assignments add foreign key (role_id) references roles (id) on delete cascade`
  await pool`alter table post_votes add foreign key (principal_id) references principal (id) on delete cascade`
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

it.each([
  ['name', 'user'],
  ['avatar', 'user'],
  ['name', 'member'],
  ['avatar', 'member'],
] as const)(
  'saves the %s while a %s accepts an invitation with a name',
  async (field, initialRole) => {
    const member = await seedMember()
    const { target, userId } = member
    if (initialRole === 'user') await member.remove()
    const invitationId = createId('invite')
    await invite(member, invitationId)

    // Hold the account row so a profile save starts first and the invitation
    // can catch up. If the two writers take the rows in opposite orders,
    // releasing this lock causes Postgres to abort one of them.
    const results = await queued(
      field === 'name'
        ? () => changeOwnProfile(userId, { name: 'Before invitation' })
        : () => changeOwnAvatar(userId, null),
      () => acceptInvitationFn({ data: { invitationId, name: 'From invitation' } }),
      (tx) => tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for('update')
    )
    expect(results).toMatchObject([ok, ok])
    const account = await db.query.user.findFirst({ where: eq(user.id, userId) })
    const person = await db.query.principal.findFirst({ where: eq(principal.id, target) })
    expect(account?.name).toBe('From invitation')
    expect(person).toMatchObject({ displayName: 'From invitation', role: 'member' })
  },
  30000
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

it.each(['name', 'avatar'])(
  'serializes %s changes and portal deletion in both orders',
  async (field) => {
    for (const deleteFirst of [false, true]) {
      const { target, userId, remove } = await seedMember()
      await remove()
      const erase = () => removePortalUser(target)
      const save =
        field === 'name'
          ? () => changeOwnProfile(userId, { name: 'New name' })
          : () => changeOwnAvatar(userId, null)
      const results = await queued(deleteFirst ? erase : save, deleteFirst ? save : erase, (tx) =>
        tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for('update')
      )
      expect(results).toMatchObject([ok, ok])
      expect(
        await db.query.principal.findFirst({ where: eq(principal.id, target) })
      ).toBeUndefined()
      expect(await db.query.user.findFirst({ where: eq(user.id, userId) })).toMatchObject({
        name: field === 'name' ? 'New name' : 'Pat',
        imageKey: null,
      })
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

function identifyWidget(email: string, sub: string, name: string, avatarURL: string) {
  const ssoToken = createWidgetIdentityToken({ sub, email, name, avatarURL }, 'widget-test')
  const request = new Request('http://test/api/widget/identify', {
    method: 'POST',
    body: JSON.stringify({ ssoToken }),
  })
  type Handlers = { POST: (args: { request: Request }) => Promise<Response> }
  const { POST } = widgetIdentify.options.server!.handlers as unknown as Handlers
  return POST({ request })
}

it.each(['widget', 'api'])(
  'applies the complete second profile across overlapping %s identifies',
  async (source) => {
    const { target, userId, email, remove } = await seedMember()
    await remove()
    const sub = randomUUID()
    await db.update(user).set({ externalId: sub }).where(eq(user.id, userId))
    await db.update(principal).set({ displayName: 'Pat' }).where(eq(principal.id, target))
    const identify = (name: string, image: string) =>
      source === 'widget'
        ? identifyWidget(email, sub, name, image)
        : identifyPortalUser({ email, name, image })
    const image = 'https://example.org/second.png'
    const results = await queued(
      () => identify('First', 'https://example.org/first.png'),
      () => identify('Pat', image),
      async (tx) => {
        await tx
          .select({ id: principal.id })
          .from(principal)
          .where(eq(principal.id, target))
          .for('update')
        await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for('update')
      }
    )
    expect(results).toMatchObject([ok, ok])
    const owner = await db.query.user.findFirst({ where: eq(user.id, userId) })
    const person = await db.query.principal.findFirst({ where: eq(principal.id, target) })
    expect(owner).toMatchObject({ name: 'Pat', image })
    expect(person).toMatchObject({ displayName: 'Pat', avatarUrl: image })
  },
  30_000
)

it('recreates the principal with the account before another identify can update it', async () => {
  const { target, email, remove } = await seedMember()
  await remove()
  await removePortalUser(target)
  const image = 'https://example.org/first.png'
  vi.mocked(reevaluateSegmentsForPerson).mockImplementationOnce(async () => {
    await identifyPortalUser({ email, name: 'Second' })
  })

  const first = await identifyPortalUser({ email, name: 'First', image })

  expect(first.created).toBe(true)
  const person = await db.query.principal.findFirst({ where: eq(principal.id, first.principalId) })
  expect(person).toMatchObject({ displayName: 'Second', avatarUrl: image })
})

it.each(['create', 'identify', 'update'])(
  'keeps email addresses out of the public name on REST %s',
  async (action) => {
    const email = `sam.${randomUUID()}@example.test`
    const { principalId } = await identifyPortalUser({
      email,
      name: action === 'create' ? email : 'Pat',
    })
    if (action === 'identify') await identifyPortalUser({ email, name: '1@example.test' })
    if (action === 'update') await updatePortalUser(principalId, { name: '1@example.test' })
    const person = await db.query.principal.findFirst({ where: eq(principal.id, principalId) })
    expect(person?.displayName).toBe(action === 'create' ? 'Sam' : 'Pat')
  }
)

it.each(['identify', 'update', 'widget'])(
  'keeps the public name when %s supplies an email with a usable prefix',
  async (action) => {
    const email = `sam.${randomUUID()}@example.test`
    const { principalId, userId: id } = await identifyPortalUser({ email, name: 'Pat' })
    const userId = id as UserId
    if (action === 'widget') {
      const sub = randomUUID()
      await db.update(user).set({ externalId: sub }).where(eq(user.id, userId))
      expect((await identifyWidget(email, sub, email, 'https://example.org/p.png')).status).toBe(
        200
      )
    } else if (action === 'identify') await identifyPortalUser({ email, name: email })
    else await updatePortalUser(principalId, { name: email })
    expect(await db.query.user.findFirst({ where: eq(user.id, userId) })).toMatchObject({
      name: email,
    })
    const person = await db.query.principal.findFirst({ where: eq(principal.id, principalId) })
    expect(person?.displayName).toBe('Pat')
  }
)

it('a widget identify waiting behind a promotion cannot rename the new teammate', async () => {
  const { target, userId, email, remove } = await seedMember()
  await remove()
  const sub = randomUUID()
  await db.update(user).set({ externalId: sub }).where(eq(user.id, userId))
  let result: Promise<Response> | undefined
  await db.transaction(async (tx) => {
    await tx.update(principal).set({ role: 'member' }).where(eq(principal.id, target))
    await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for('update')
    result = identifyWidget(email, sub, 'Widget', 'https://example.org/widget.png')
    await waitForWriters(1, false)
  })
  expect((await result)?.status).toBe(200)
  expect(await db.query.user.findFirst({ where: eq(user.id, userId) })).toMatchObject({
    name: 'Pat',
    image: null,
  })
  expect(await db.query.principal.findFirst({ where: eq(principal.id, target) })).toMatchObject({
    role: 'member',
    displayName: null,
    avatarUrl: null,
  })
}, 30_000)

it('keeps both profile rows together when a second identify lands during segment evaluation', async () => {
  const { target, userId, email, remove } = await seedMember()
  await remove()
  const name = 'Second'
  const image = 'https://example.org/second.png'
  vi.mocked(reevaluateSegmentsForPerson).mockImplementationOnce(async () => {
    await identifyPortalUser({ email, name, image })
  })

  await identifyPortalUser({ email, name: 'First', image: 'https://example.org/first.png' })

  expect(await db.query.user.findFirst({ where: eq(user.id, userId) })).toMatchObject({
    name,
    image,
  })
  expect(await db.query.principal.findFirst({ where: eq(principal.id, target) })).toMatchObject({
    displayName: name,
    avatarUrl: image,
  })
})

it('restores the current account profile and uploaded avatar on rejoining', async () => {
  const { target, userId, email, remove } = await seedMember()
  await remove()
  await removePortalUser(target)
  const image = 'https://example.org/old.png'
  const imageKey = 'avatars/upload.png'
  await db
    .update(user)
    .set({ name: 'sam@example.test', image, imageKey })
    .where(eq(user.id, userId))

  const joined = await identifyPortalUser({ email })

  const person = await db.query.principal.findFirst({ where: eq(principal.id, joined.principalId) })
  expect(person).toMatchObject({ displayName: 'Sam', avatarUrl: image, avatarKey: imageKey })
})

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

it.each([
  ['signup', 'verify'],
  ['signup', 'link'],
  ['visitor', 'verify'],
  ['visitor', 'link'],
] as const)(
  'links a signup while verifying the %s account with %s first',
  async (proof, first) => {
    const { target, userId, remove } = await seedMember()
    await remove()
    await db.update(principal).set({ type: 'anonymous' }).where(eq(principal.id, target))
    await db
      .update(user)
      .set({ isAnonymous: true, emailVerified: false })
      .where(eq(user.id, userId))

    // The new account can already have a session before it has a principal.
    const signupId = createId('user')
    const email = `${signupId}@example.com`
    await db.insert(user).values({ id: signupId, name: 'Pat', email, emailVerified: false })
    const visitor = newSession(userId)
    const signup = newSession(signupId)
    await db.insert(session).values([visitor, signup])

    const link = () =>
      absorbSignupIntoAnonymous({
        anonUserId: userId,
        anonPrincipalId: target,
        newUserId: signupId,
        newUserPrincipalId: null,
        name: 'Pat',
        displayName: 'Pat',
        email,
        image: null,
      })
    const verify =
      proof === 'signup'
        ? () => writeUserUpdates(signupId, { emailVerified: true }, false)
        : () => updatePortalUser(target, { emailVerified: true })
    const results = await queued(
      first === 'verify' ? verify : link,
      first === 'verify' ? link : verify,
      (tx) =>
        proof === 'signup'
          ? tx.select({ id: user.id }).from(user).where(eq(user.id, signupId)).for('update')
          : tx
              .select({ id: principal.id })
              .from(principal)
              .where(eq(principal.id, target))
              .for('update')
    )
    expect(results).toMatchObject([ok, ok])
    expect(await db.query.user.findFirst({ where: eq(user.id, signupId) })).toBeUndefined()
    expect(await db.query.user.findFirst({ where: eq(user.id, userId) })).toMatchObject({
      email,
      emailVerified: true,
      isAnonymous: false,
    })
    // Verification first ends only the sessions of the account it proves.
    // Linking first preserves both sessions and establishes the new address.
    const sessions = await db
      .select({ id: session.id })
      .from(session)
      .where(eq(session.userId, userId))
    const kept = first === 'link' ? [visitor, signup] : [proof === 'signup' ? visitor : signup]
    expect(sessions.map((s) => s.id).sort()).toEqual(kept.map((s) => s.id).sort())
  },
  30_000
)

async function seedLeadAndUser() {
  const lead = await seedMember()
  const target = await seedMember()
  await lead.remove()
  await target.remove()
  await db.update(principal).set({ type: 'anonymous' }).where(eq(principal.id, lead.target))
  await db.update(user).set({ isAnonymous: true }).where(eq(user.id, lead.userId))
  return { lead, target }
}

it.each(['merge', 'removal'])(
  'keeps the block and chat when removing a former teammate with %s first',
  async (first) => {
    const { lead, target } = await seedLeadAndUser()
    const former = await seedMember()
    const boardId = createId('board')
    const postId = createId('post')
    const chat = createId('conversation')
    await db.insert(boards).values({ id: boardId, slug: boardId, name: 'Feedback' })
    await db.insert(posts).values({
      id: postId,
      title: 'Old post',
      content: 'Shared',
      principalId: former.target,
      boardId,
      voteCount: 2,
    })
    await db
      .insert(postVotes)
      .values([lead, target].map(({ target }) => ({ postId, principalId: target })))
    await db
      .update(principal)
      .set({ blockedAt: new Date(), blockedByPrincipalId: former.target })
      .where(eq(principal.id, lead.target))
    await db.insert(conversations).values({
      id: chat,
      channel: 'messenger',
      visitorPrincipalId: lead.target,
      assignedAgentPrincipalId: former.target,
    })
    await former.remove()

    // Both writers touch the post. The block also links the visitor to
    // the former teammate, so locking just the two people can deadlock.
    const merge = () => mergeLeadIntoUser(lead.target, target.target)
    const erase = () => removePortalUser(former.target)
    const results = await queued(
      first === 'merge' ? merge : erase,
      first === 'merge' ? erase : merge,
      (tx) => tx.select({ id: posts.id }).from(posts).where(eq(posts.id, postId)).for('update')
    )
    expect(results).toMatchObject([ok, ok])
    const person = await db.query.principal.findFirst({ where: eq(principal.id, target.target) })
    expect(person?.blockedAt).toBeInstanceOf(Date)
    expect(person?.blockedByPrincipalId).toBeNull()
    const [thread] = await db.select().from(conversations).where(eq(conversations.id, chat))
    expect(thread).toMatchObject({
      visitorPrincipalId: target.target,
      assignedAgentPrincipalId: null,
    })
    expect(await db.query.posts.findFirst({ where: eq(posts.id, postId) })).toMatchObject({
      principalId: DELETED_USER_PRINCIPAL_ID,
      voteCount: 1,
    })
  },
  30_000
)

it.each(['merge', 'removal'])(
  'keeps shared votes consistent when %s goes first during sign-in',
  async (first) => {
    const { lead, target } = await seedLeadAndUser()
    const boardId = createId('board')
    const postId = createId('post')
    await db.insert(boards).values({ id: boardId, slug: boardId, name: 'Feedback' })
    await db.insert(posts).values({
      id: postId,
      boardId,
      principalId: target.editor.principalId,
      title: 'Original',
      content: 'Shared post',
      voteCount: 2,
    })
    await db.insert(postVotes).values([
      { postId, principalId: lead.target },
      { postId, principalId: target.target },
    ])
    const merge = () =>
      mergeAnonymousToIdentified({
        anonPrincipalId: lead.target,
        targetPrincipalId: target.target,
        anonUserId: lead.userId,
        anonDisplayName: 'Visitor',
        targetDisplayName: 'Pat',
      })
    const erase = () => removePortalUser(target.target)
    const results = await queued(
      first === 'merge' ? merge : erase,
      first === 'merge' ? erase : merge,
      (tx) => tx.select({ id: posts.id }).from(posts).where(eq(posts.id, postId)).for('update')
    )
    expect(results).toMatchObject([ok, ok])
    expect(
      await db.query.principal.findFirst({ where: eq(principal.id, target.target) })
    ).toBeUndefined()
    // If removal wins, a late sign-in must leave the visitor's vote and account alone.
    const remaining = first === 'merge' ? 0 : 1
    expect(await db.select().from(postVotes).where(eq(postVotes.postId, postId))).toHaveLength(
      remaining
    )
    expect(await db.query.posts.findFirst({ where: eq(posts.id, postId) })).toMatchObject({
      voteCount: remaining,
    })
    expect(await db.select().from(user).where(eq(user.id, lead.userId))).toHaveLength(remaining)
  },
  30_000
)

it.each(['merge', 'removal'])(
  'keeps the right visitor on a conversation when %s goes first during an admin merge',
  async (first) => {
    const { lead, target } = await seedLeadAndUser()
    const id = createId('conversation')
    await db.insert(conversations).values({
      id,
      visitorPrincipalId: lead.target,
      visitorEmail: lead.email,
      channel: 'messenger',
    })
    const merge = () => mergeLeadIntoUser(lead.target, target.target)
    const erase = () => removePortalUser(lead.target)
    const results = await queued(
      first === 'merge' ? merge : erase,
      first === 'merge' ? erase : merge,
      (tx) =>
        tx
          .select({ id: conversations.id })
          .from(conversations)
          .where(eq(conversations.id, id))
          .for('update')
    )
    expect(results).toMatchObject([
      ok,
      missing(first === 'merge' ? 'USER_NOT_FOUND' : 'MEMBER_NOT_FOUND'),
    ])
    expect(
      await db.query.principal.findFirst({ where: eq(principal.id, lead.target) })
    ).toBeUndefined()
    expect(
      await db.query.conversations.findFirst({ where: eq(conversations.id, id) })
    ).toMatchObject({
      visitorPrincipalId: first === 'merge' ? target.target : DELETED_USER_PRINCIPAL_ID,
    })
    expect(await db.select().from(user).where(eq(user.id, lead.userId))).toHaveLength(
      first === 'merge' ? 0 : 1
    )
  },
  30_000
)

it.each([
  ['merge', 'send'],
  ['merge', 'account'],
  ['removal', 'send'],
  ['removal', 'account'],
])(
  'captures a contact email safely during %s with %s first',
  async (operation, first) => {
    const { lead, target } = await seedLeadAndUser()
    const id = createId('conversation')
    const principalId = lead.target
    await db
      .insert(conversations)
      .values({ id, visitorPrincipalId: principalId, channel: 'messenger' })
    const merge = operation === 'merge'
    const accountChange = () =>
      merge ? mergeLeadIntoUser(principalId, target.target) : removePortalUser(principalId)
    const email = 'visitor@example.test'
    const send = () =>
      sendVisitorMessage(
        { conversationId: id, content: 'Hello', visitorEmail: email },
        { principalId },
        { principalId, role: 'user', principalType: 'anonymous', segmentIds: new Set() },
        undefined,
        { fromTicketThread: true }
      )
    const sent = first === 'send'
    // Allow foreign key checks while both updates wait on the conversation or the person.
    const results = await queued(sent ? send : accountChange, sent ? accountChange : send, (tx) =>
      tx
        .select({ id: conversations.id })
        .from(conversations)
        .where(eq(conversations.id, id))
        .for('no key update')
    )
    expect(results).toMatchObject([ok, sent ? ok : missing('CONVERSATION_NOT_FOUND')])
    const owner = merge ? target.target : DELETED_USER_PRINCIPAL_ID
    const [thread] = await db.select().from(conversations).where(eq(conversations.id, id))
    expect(thread).toMatchObject({
      visitorPrincipalId: owner,
      visitorEmail: sent && merge ? email : null,
    })
    const messages = await db
      .select({ principalId: conversationMessages.principalId })
      .from(conversationMessages)
      .where(eq(conversationMessages.conversationId, id))
    expect(messages).toEqual(sent ? [{ principalId: owner }] : [])
    if (merge) {
      const person = await db.query.principal.findFirst({ where: eq(principal.id, owner) })
      expect(person?.contactEmail).toBe(sent ? email : null)
    }
  },
  30_000
)

it.each(['removal', 'send'])(
  'serializes a visitor send without email and removal across two chats with %s first',
  async (first) => {
    const { target: principalId, remove } = await seedMember()
    await remove()
    const [a, b] = await db
      .insert(conversations)
      .values(
        [1, 2].map(() => ({ visitorPrincipalId: principalId, channel: 'messenger' as const }))
      )
      .returning({ id: conversations.id })
    const [chat, busy] = [a.id, b.id].sort()
    const erase = () => removePortalUser(principalId)
    const send = () =>
      sendVisitorMessage(
        { conversationId: chat, content: 'Hello' },
        { principalId },
        { principalId, role: 'user', principalType: 'user', segmentIds: new Set() },
        undefined,
        { fromTicketThread: true }
      )

    // With removal first, it owns A while waiting on B. A sender that
    // inserts before locking A would pin the author until A is released.
    // In reverse, stop the sender just before the insert, while it owns A.
    const results =
      first === 'removal'
        ? await queued(erase, send, (tx) =>
            tx.select().from(conversations).where(eq(conversations.id, busy)).for('no key update')
          )
        : await queued(send, erase, (tx) =>
            tx.execute(sql`lock table conversation_messages in share mode`)
          )
    expect(results).toMatchObject([ok, first === 'send' ? ok : missing('CONVERSATION_NOT_FOUND')])
    const messages = await db
      .select({ principalId: conversationMessages.principalId })
      .from(conversationMessages)
      .where(eq(conversationMessages.conversationId, chat))
    expect(messages).toEqual(first === 'send' ? [{ principalId: DELETED_USER_PRINCIPAL_ID }] : [])
  },
  30_000
)

it.each(['note', 'assistant reply'])(
  'serializes a survey rating with a concurrent %s',
  async (writer) => {
    const { target: principalId, editor, remove } = await seedMember()
    await remove()
    const conversationId = createId('conversation')
    await db.insert(conversations).values({
      id: conversationId,
      visitorPrincipalId: principalId,
      channel: 'messenger',
      status: 'closed',
    })
    const [survey] = await db
      .insert(conversationMessages)
      .values({
        conversationId,
        principalId: editor.principalId,
        senderType: 'agent',
        content: 'How did we do?',
        metadata: {
          block: {
            v: 1,
            kind: 'csat',
            runId: 'run_test',
            nodeId: 'node_test',
            waiting: true,
            allowTypingInterrupt: true,
            commentPrompt: 'Anything else?',
          },
        },
      })
      .returning()
    const rate = () =>
      sendVisitorMessage(
        {
          conversationId,
          content: '',
          blockReply: { kind: 'csat', inReplyToMessageId: survey.id, rating: 4 },
        },
        { principalId },
        { principalId, role: 'user', principalType: 'user', segmentIds: new Set() }
      )
    const agent = { principalId: editor.principalId }
    const write = () =>
      writer === 'note'
        ? addAgentNote(conversationId, 'Note', agent, {
            ...agent,
            role: 'admin',
            principalType: 'user',
            segmentIds: new Set(),
          })
        : appendAssistantReply(conversationId, 'Reply', agent, { waiting: false })

    // The insert checks the chat foreign key before the author. Hold the
    // author so the rating meets an insert already holding KEY SHARE on the chat.
    const results = await queued(write, rate, (tx) =>
      tx.select().from(principal).where(eq(principal.id, agent.principalId)).for('update')
    )
    expect(results).toMatchObject([ok, writer === 'note' ? ok : missing(CSAT_CONVERSATION_OPEN)])
    expect(
      await db.query.conversations.findFirst({ where: eq(conversations.id, conversationId) })
    ).toMatchObject(
      writer === 'note' ? { status: 'closed', csatRating: 4 } : { status: 'open', csatRating: null }
    )
  },
  30_000
)

it('releases the chat lock while the author edits and deletes a GitHub comment', async () => {
  const { target: principalId, editor } = await seedMember()
  const actor: Actor = {
    principalId,
    role: 'member',
    principalType: 'user',
    segmentIds: new Set(),
  }
  const conversationId = createId('conversation')
  await db.insert(conversations).values({
    id: conversationId,
    visitorPrincipalId: editor.principalId,
    channel: 'github',
    lastMessagePreview: 'Original',
  })
  const githubCommentId = randomUUID()
  const [message] = await db
    .insert(conversationMessages)
    .values({
      conversationId,
      principalId,
      senderType: 'agent',
      metadata: { githubCommentId },
      content: 'Original',
    })
    .returning()
  const previews: (string | null)[] = []
  const duringCall = async () => {
    const [chat] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, conversationId))
      .for('no key update', { noWait: true })
    previews.push(chat.lastMessagePreview)
  }
  github.updateGitHubIssueComment.mockImplementationOnce(duringCall)
  github.deleteGitHubIssueComment.mockImplementationOnce(duringCall)
  await editConversationMessage(message.id, 'Edited', null, actor)
  await deleteConversationMessage(message.id, actor)
  expect(previews).toEqual(['Original', 'Edited'])
  expect(
    await db.query.conversationMessages.findFirst({
      where: eq(conversationMessages.id, message.id),
    })
  ).toMatchObject({ content: 'Edited', deletedByPrincipalId: principalId })
})

it.each(['edit', 'delete'] as const)(
  'handles an author removed during the GitHub %s',
  async (action) => {
    const { target: principalId, editor, remove } = await seedMember()
    const actor: Actor = {
      principalId,
      role: 'member',
      principalType: 'user',
      segmentIds: new Set(),
    }
    const conversationId = createId('conversation')
    await db.insert(conversations).values({
      id: conversationId,
      visitorPrincipalId: editor.principalId,
      channel: 'github',
      lastMessagePreview: 'Original',
    })
    const [message] = await db
      .insert(conversationMessages)
      .values({
        conversationId,
        principalId,
        senderType: 'agent',
        metadata: { githubCommentId: randomUUID() },
        content: 'Original',
      })
      .returning()
    const removed = async () => {
      await remove()
      await removePortalUser(principalId)
    }
    if (action === 'edit') {
      github.updateGitHubIssueComment.mockImplementationOnce(removed)
      await editConversationMessage(message.id, 'Edited', null, actor)
    } else {
      github.deleteGitHubIssueComment.mockImplementationOnce(removed)
      await expect(deleteConversationMessage(message.id, actor)).rejects.toMatchObject({
        code: 'MESSAGE_NOT_FOUND',
      })
    }
    expect(
      await db.query.conversationMessages.findFirst({
        where: eq(conversationMessages.id, message.id),
      })
    ).toMatchObject({
      principalId: DELETED_USER_PRINCIPAL_ID,
      content: action === 'edit' ? 'Edited' : 'Original',
      deletedAt: null,
    })
  }
)

it.each([
  ['messenger', 'visitor delete'],
  ['messenger', 'admin delete'],
  ['messenger', 'author edit'],
  ['github', 'visitor delete'],
  ['github', 'admin delete'],
  ['github', 'author edit'],
  ['github', 'author delete'],
  ['github', 'removed moderator delete'],
  ['github', 'removed moderator key delete'],
] as const)(
  'serializes removal with %s %s on the message in the chat preview',
  async (channel, action) => {
    github.updateGitHubIssueComment.mockClear()
    github.deleteGitHubIssueComment.mockClear()
    const { target: principalId, editor, remove } = await seedMember()
    const edit = action === 'author edit'
    const key = action === 'removed moderator key delete'
    const agent = edit || action === 'author delete' || action === 'removed moderator delete' || key
    const admin = action === 'admin delete'
    const githubCommentId = randomUUID()
    const conversationId = createId('conversation')
    await db.insert(conversations).values({
      id: conversationId,
      visitorPrincipalId: principalId,
      channel,
      lastMessagePreview: 'Original',
    })
    const [message] = await db
      .insert(conversationMessages)
      .values({
        conversationId,
        principalId,
        senderType: agent ? 'agent' : 'visitor',
        metadata: channel === 'github' ? { githubCommentId } : null,
        content: 'Original',
      })
      .returning()
    // An edit can be in flight with the author's teammate permissions
    // when they lose their seat and their portal user is removed.
    await remove()
    const change = () =>
      edit
        ? editConversationMessage(message.id, 'Edited', null, {
            principalId,
            role: 'member',
            principalType: 'user',
            segmentIds: new Set(),
          })
        : deleteConversationMessage(message.id, {
            principalId: admin || key ? editor.principalId : principalId,
            scopePrincipalId: key ? principalId : undefined,
            role: admin ? 'admin' : agent ? 'member' : 'user',
            permissions:
              action === 'author delete' ? new Set([PERMISSIONS.CONVERSATION_REPLY]) : undefined,
            principalType: 'user',
            segmentIds: new Set(),
          })

    // Removal queues for the chat first. A change that locks the message
    // before the chat would block removal when it reattributes the author.
    const results = await queued(
      () => removePortalUser(principalId),
      change,
      (tx) =>
        tx
          .select()
          .from(conversations)
          .where(eq(conversations.id, conversationId))
          .for('no key update')
    )
    expect(github.updateGitHubIssueComment).not.toHaveBeenCalled()
    if (channel === 'github' && admin) {
      expect(github.deleteGitHubIssueComment).toHaveBeenCalledExactlyOnceWith(
        conversationId,
        githubCommentId
      )
    } else {
      expect(github.deleteGitHubIssueComment).not.toHaveBeenCalled()
    }
    expect(results).toMatchObject([ok, admin ? ok : missing('MESSAGE_NOT_FOUND')])
    expect(
      await db.query.conversationMessages.findFirst({
        where: eq(conversationMessages.id, message.id),
      })
    ).toMatchObject({
      principalId: DELETED_USER_PRINCIPAL_ID,
      content: 'Original',
      deletedAt: admin ? expect.any(Date) : null,
      deletedByPrincipalId: admin ? editor.principalId : null,
    })
    expect(
      await db.query.conversations.findFirst({ where: eq(conversations.id, conversationId) })
    ).toMatchObject({ lastMessagePreview: admin ? null : 'Original' })
  },
  30_000
)
