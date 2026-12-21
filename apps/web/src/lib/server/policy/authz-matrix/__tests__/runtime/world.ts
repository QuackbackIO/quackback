/**
 * A workspace the runtime access suites call real handlers in: its database,
 * the people who sign in to it, and the rows their calls name.
 *
 * Real here: the database, the role and assignment rows the permission
 * resolver reads, the API keys, and every row a case names. Stood in for: the
 * session cookie. A suite says who is calling with {@link actAs}, and the
 * session read answers with that person, so the gate and the resolver behind
 * it run exactly as they do for a request.
 *
 * Both workspaces are seeded with the same names and titles on purpose. Only
 * ids and the planted marker tell their rows apart, so a check that compared
 * anything else could not tell a row of one from a row of the other.
 */
import { createId } from '@quackback/ids'
import type {
  ConversationId,
  PrincipalId,
  TeamId,
  TicketId,
  TicketTypeId,
  TicketStatusId,
  UserId,
} from '@quackback/ids'
import {
  db,
  eq,
  inArray,
  isNull,
  conversationMessages,
  conversations,
  permissions,
  principal,
  principalRoleAssignments,
  rolePermissions,
  roles,
  settings,
  teams,
  ticketConversations,
  ticketStatuses,
  ticketTypes,
  tickets,
  user,
} from '@/lib/server/db'
import { ALL_PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import { API_KEY_SCOPES, type ApiKeyScope } from '@/lib/shared/api-key-scopes'
import { OSS_TIER_LIMITS } from '@/lib/server/domains/settings/tier-limits.types'

/** Who a call is made as. */
export type Caller = { kind: 'signed-out' } | SessionCaller

/** A person with a row in the workspace, and the audience of their session. */
export interface SessionCaller {
  kind: 'session'
  label: string
  userId: UserId
  principalId: PrincipalId
  email: string
  name: string
  scope: 'dashboard' | 'portal'
}

export const SIGNED_OUT: Caller = { kind: 'signed-out' }

let current: Caller = SIGNED_OUT

/** The session the stood-in session read answers with, shaped like the real one. */
export function currentSession(): unknown {
  if (current.kind === 'signed-out') return null
  return {
    user: { id: current.userId, email: current.email, name: current.name, image: null },
    session: { id: `session-of-${current.userId}`, userId: current.userId, scope: current.scope },
  }
}

/** Run `fn` with `caller` as the signed-in person. Calls are made one at a time. */
export async function actAs<T>(caller: Caller, fn: () => Promise<T>): Promise<T> {
  const previous = current
  current = caller
  try {
    return await fn()
  } finally {
    current = previous
  }
}

/** A way into one workspace: everything inside `run` reads and writes its database. */
export interface WorkspaceEntry {
  key: string
  run<T>(fn: () => Promise<T>): Promise<T>
}

export interface PlantedTicket {
  ticketId: TicketId
  messageId: string
  /** A word in the ticket's title that no other row carries, for searching. */
  word: string
}

let serial = 0
const next = () => (serial += 1)

// An account action requires explicit delegation. A legacy owner key remains a
// separate matrix case and never receives these grants implicitly.
export const TICKET_SCOPES: readonly ApiKeyScope[] = [...API_KEY_SCOPES, 'write:account']

export interface Workspace extends WorkspaceEntry {
  /** A string planted in this workspace's rows and nowhere else. */
  marker: string
  owner: SessionCaller
  manager: SessionCaller
  /** The requester of every ticket and conversation the suite plants. */
  portalUser: SessionCaller
  /** A second requester, who owns none of them. */
  otherPortalUser: SessionCaller
  teamId: TeamId
  /** A status the suite created, so its id exists in this workspace only. */
  statusId: TicketStatusId
  /**
   * What tells this workspace's planted rows from any other's: the id of every
   * row the suite planted here, and the search word of every ticket.
   */
  plantedIds: Set<string>
  /** A teammate whose role holds every permission but `permission`. */
  teammateLacking(permission: PermissionKey): Promise<SessionCaller>
  /** A ticket type the migration seeded for customer tickets. */
  customerTicketTypeId: string
  /** A new ticket of `portalUser`, with one message in its thread. */
  newTicket(type?: 'customer' | 'tracker'): Promise<PlantedTicket>
  /** A new status nothing uses. */
  newStatus(): Promise<TicketStatusId>
  newAttribute(): Promise<string>
  newWatchedTicket(): Promise<TicketId>
  allStatuses(): Promise<TicketStatusId[]>
  newType(archived?: boolean): Promise<TicketTypeId>
  /** A new messenger conversation of `portalUser`. */
  newConversation(): Promise<ConversationId>
  /** Make `ticketId` the customer ticket of `conversationId`. */
  pair(ticketId: TicketId, conversationId: ConversationId): Promise<void>
  /** A personal API key that acts as `creator`. Omit the scopes to issue a legacy key. */
  apiKeyFor(creator: SessionCaller, scopes?: readonly ApiKeyScope[]): Promise<string>
}

async function seedPerson(
  ws: { marker: string; plantedIds: Set<string> },
  label: string,
  role: 'admin' | 'member' | 'user',
  scope: 'dashboard' | 'portal'
): Promise<SessionCaller> {
  const userId = createId('user') as UserId
  const principalId = createId('principal') as PrincipalId
  const n = next()
  const email = `${label.replace(/[^a-z0-9]+/gi, '-')}-${n}@acme.example`
  const name = `${label} ${ws.marker}`
  await db.insert(user).values({ id: userId, name, email })
  await db.insert(principal).values({
    id: principalId,
    userId,
    role,
    type: 'user',
    displayName: name,
    createdAt: new Date(),
  })
  ws.plantedIds.add(userId).add(principalId)
  return { kind: 'session', label, userId, principalId, email, name, scope }
}

async function assignRole(principalId: PrincipalId, roleKey: string): Promise<void> {
  const [role] = await db.select({ id: roles.id }).from(roles).where(eq(roles.key, roleKey))
  if (!role) throw new Error(`role '${roleKey}' is not seeded`)
  await db.insert(principalRoleAssignments).values({ principalId, roleId: role.id })
}

/**
 * Seed a workspace through `entry`. `marker` is planted in every title and
 * name the suite writes, and must differ between two workspaces.
 */
export async function seedWorkspace(entry: WorkspaceEntry, marker: string): Promise<Workspace> {
  return entry.run(async () => {
    const plantedIds = new Set<string>()
    const base = { marker, plantedIds }

    // These suites intentionally call every route multiple times within one minute.
    // Give the synthetic workspace that capacity while keeping the real limiter active.
    await db.insert(settings).values({
      name: 'Acme',
      slug: 'acme',
      createdAt: new Date(),
      tierLimits: JSON.stringify({ ...OSS_TIER_LIMITS, apiRequestsPerMinute: 1200 }),
    })
    const { updateFeatureFlags } = await import('@/lib/server/domains/settings/settings.service')
    await updateFeatureFlags({ supportTickets: true })

    const owner = await seedPerson(base, 'owner', 'admin', 'dashboard')
    await assignRole(owner.principalId, 'owner')
    const manager = await seedPerson(base, 'manager', 'member', 'dashboard')
    await assignRole(manager.principalId, 'manager')
    const portalUser = await seedPerson(base, 'requester', 'user', 'portal')
    const otherPortalUser = await seedPerson(base, 'other requester', 'user', 'portal')

    const teamId = createId('team') as TeamId
    await db.insert(teams).values({ id: teamId, name: `Support ${marker}` })
    const statusId = createId('ticket_status') as TicketStatusId
    await db
      .insert(ticketStatuses)
      .values({ id: statusId, name: `Triage ${marker}`, slug: `triage_${next()}` })
    plantedIds.add(teamId).add(statusId)

    const [customerType] = await db
      .select({ id: ticketTypes.id })
      .from(ticketTypes)
      .where(eq(ticketTypes.category, 'customer'))
    if (!customerType) throw new Error('no customer ticket type is seeded')

    const lacking = new Map<PermissionKey, SessionCaller>()

    const ws: Workspace = {
      ...entry,
      marker,
      owner,
      manager,
      portalUser,
      otherPortalUser,
      teamId,
      statusId,
      customerTicketTypeId: customerType.id,
      plantedIds,

      teammateLacking: (permission) =>
        entry.run(async () => {
          const existing = lacking.get(permission)
          if (existing) return existing
          const held = ALL_PERMISSIONS.filter((key) => key !== permission)
          const [role] = await db
            .insert(roles)
            .values({ key: `all_but_${permission}`, name: `All but ${permission}` })
            .returning({ id: roles.id })
          const rows = await db
            .select({ id: permissions.id, key: permissions.key })
            .from(permissions)
            .where(inArray(permissions.key, held))
          if (rows.length !== held.length) {
            throw new Error('the permission catalogue in the database is not the one in code')
          }
          await db
            .insert(rolePermissions)
            .values(rows.map((row) => ({ roleId: role.id, permissionId: row.id })))
          const person = await seedPerson(base, `lacks ${permission}`, 'member', 'dashboard')
          await db
            .insert(principalRoleAssignments)
            .values({ principalId: person.principalId, roleId: role.id })
          lacking.set(permission, person)
          return person
        }),

      newTicket: (type = 'customer') =>
        entry.run(async () => {
          const id = createId('ticket') as TicketId
          const word = `${marker}ref${next()}`
          await db.insert(tickets).values({
            id,
            title: `Cannot sign in ${marker} ${word}`,
            statusId,
            type,
            requesterPrincipalId: portalUser.principalId,
          })
          const [message] = await db
            .insert(conversationMessages)
            .values({
              ticketId: id,
              principalId: portalUser.principalId,
              senderType: 'visitor',
              content: `The sign-in page loops ${marker}`,
            })
            .returning({ id: conversationMessages.id })
          plantedIds.add(id).add(message.id).add(word)
          return { ticketId: id, messageId: message.id, word }
        }),

      allStatuses: () =>
        entry.run(async () =>
          (
            await db
              .select({ id: ticketStatuses.id })
              .from(ticketStatuses)
              .where(isNull(ticketStatuses.deletedAt))
          ).map((r) => r.id as TicketStatusId)
        ),
      newType: (archived = false) =>
        entry.run(async () => {
          const id = createId('ticket_type') as TicketTypeId
          await db.insert(ticketTypes).values({
            id,
            name: `Requested ${marker} ${next()}`,
            slug: `request_${next()}`,
            category: 'back_office',
            deletedAt: archived ? new Date() : null,
          })
          plantedIds.add(id)
          return id
        }),
      newWatchedTicket: async () => {
        const { ticketId } = await ws.newTicket()
        await entry.run(async () => {
          const { subscribeToTicket } =
            await import('@/lib/server/domains/tickets/ticket-subscription.service')
          await subscribeToTicket(owner.principalId, ticketId, 'manual')
        })
        return ticketId
      },
      newAttribute: () =>
        entry.run(async () => {
          const { createConversationAttribute } =
            await import('@/lib/server/domains/conversation-attributes/conversation-attribute.service')
          const attr = await createConversationAttribute({
            key: 'test_field_' + next(),
            label: 'Test field',
            fieldType: 'text',
          })
          plantedIds.add(attr.id)
          return attr.key
        }),
      newStatus: () =>
        entry.run(async () => {
          const id = createId('ticket_status') as TicketStatusId
          await db
            .insert(ticketStatuses)
            .values({ id, name: `Parked ${marker}`, slug: `parked_${next()}` })
          plantedIds.add(id)
          return id
        }),

      newConversation: () =>
        entry.run(async () => {
          const id = createId('conversation') as ConversationId
          await db.insert(conversations).values({
            id,
            visitorPrincipalId: portalUser.principalId,
            channel: 'messenger',
          })
          plantedIds.add(id)
          return id
        }),

      pair: (ticketId, conversationId) =>
        entry.run(async () => {
          await db
            .insert(ticketConversations)
            .values({ ticketId, conversationId, ticketType: 'customer' })
        }),

      apiKeyFor: (creator, scopes) =>
        entry.run(async () => {
          const { createApiKey } = await import('@/lib/server/domains/api-keys/api-key.service')
          const { plainTextKey } = await createApiKey(
            {
              name: `key of ${creator.label} ${next()}`,
              scopes: scopes ? [...scopes] : undefined,
            },
            creator.principalId
          )
          return plainTextKey
        }),
    }
    return ws
  })
}
