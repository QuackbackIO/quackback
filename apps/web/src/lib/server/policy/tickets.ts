/**
 * Ticket view authorization (support platform §4.11).
 *
 * Mirrors the `xFilter(actor): SQL` convention of policy/boards.ts
 * (`boardViewFilter`) and policy/posts.ts (`postViewFilter`): a single WHERE
 * predicate that a list query ANDs in, so every reader path resolves ticket
 * visibility the same way. Soft-deleted tickets never surface through it.
 */
import { eq, isNull, sql, type SQL } from 'drizzle-orm'
import { tickets, teamMembers } from '@/lib/server/db'
import type { TeamId, TicketId } from '@quackback/ids'
import { can } from './authorize'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { apiAllowsResource, rowInScope } from './row-scope'
import {
  allowDecision,
  denyDecision,
  isUnscopedService,
  rowScopePrincipalId,
  type Actor,
  type Decision,
} from './types'

/**
 * Scalar subquery of the team ids an actor belongs to, over `team_members`.
 * The SQL filters use this correlated-free subquery to stay a pure predicate
 * (no extra round trip). An in-memory check reads the same membership once
 * with teams.service `teamIdsForPrincipal` and hands it to `rowInScope`.
 * Shared by conversationFilter.
 */
export function teamsForActor(principalId: string): SQL {
  // The inner table's columns are written raw. The relational query builder
  // (`db.query.x.findFirst/findMany`) remaps every column object in a where
  // onto its root table, which turned `team_members.team_id` into
  // `conversations.team_id`. The id goes in as a param encoded by the column,
  // so the principal TypeID still reaches Postgres as its stored uuid.
  return sql`SELECT "team_members"."team_id" FROM "team_members" WHERE "team_members"."principal_id" = ${sql.param(principalId, teamMembers.principalId)}`
}

/**
 * SQL predicate for ticket list queries (§4.11 resolution over `tickets`).
 * Branches, in order:
 *
 * 1. Unscoped service principals (workspace API keys, the AI agent, workflows) act workspace-wide — ALL
 *    non-deleted tickets. First so a service actor is never narrowed by team
 *    membership; the owner-perms ∩ scopes intersection is applied later at the
 *    call site.
 * 2. `ticket.view_all` (Owner/Admin/Manager presets) -> all non-deleted tickets.
 * 3. `ticket.view` -> tickets assigned to one of the actor's teams OR to the
 *    actor. With no team memberships the team subquery is empty, so this
 *    collapses to assigned-to-me only.
 * 4. Anything else fails closed (no principal, or no ticket.view) -> no rows.
 *
 * Every branch excludes `deleted_at IS NOT NULL`.
 */
export function ticketFilter(actor: Actor): SQL {
  return sql`(${isNull(tickets.deletedAt)} AND ${ticketAssignmentFilter(actor)})`
}

/**
 * A dashboard page may keep the sort position of its soft-deleted last
 * row. Read only the position of this ID, and only within the viewer's
 * current assignment scope. API and strict cursors require a live ticket.
 */
export function ticketCursorFilter(actor: Actor, id: TicketId, strict = false): SQL {
  const keepPosition = !strict && actor.principalType === 'user' && actor.apiKeyScopes === undefined
  const visible = keepPosition ? ticketAssignmentFilter(actor) : ticketFilter(actor)
  return sql`(${eq(tickets.id, id)} AND ${visible})`
}

function ticketAssignmentFilter(actor: Actor): SQL {
  if (!apiAllowsResource(actor, 'ticket')) return sql`false`

  // (1) Unscoped service principals first — workspace-wide, membership-independent.
  // A personal API key carries its creator and falls through to their scope.
  if (isUnscopedService(actor)) return sql`true`

  // (2) Workspace-wide viewers.
  if (can(actor, PERMISSIONS.TICKET_VIEW_ALL)) return sql`true`

  // (3)/(4) Below here a scoped viewer needs both ticket.view and an identity;
  // without either they see nothing (anonymous/end-user principals never reach
  // tickets).
  const principalId: string | null = rowScopePrincipalId(actor)
  if (!can(actor, PERMISSIONS.TICKET_VIEW) || principalId === null) return sql`false`

  const assignedToMe = eq(tickets.assigneePrincipalId, principalId as never)
  // assignee_team_id IN (my teams). Empty set for a non-member collapses this to
  // false, leaving assigned-to-me only — no separate no-membership branch.
  const assignedToMyTeam = sql`${tickets.assigneeTeamId} IN (${teamsForActor(principalId)})`

  return sql`(${assignedToMe} OR ${assignedToMyTeam})`
}

/** The ticket fields `canViewTicket` reads. */
export interface TicketVisibilityFacts {
  assigneePrincipalId: string | null
  assigneeTeamId: string | null
  deletedAt: Date | null
}

/**
 * Single-ticket form of `ticketFilter`, in memory: a deleted ticket is hidden,
 * and otherwise the scope rule decides (`rowInScope`, row-scope.ts).
 * `actorTeamIds` stands in for the `team_members` subquery the SQL form runs.
 * row-scope-parity.test.ts holds the two forms to the same answers.
 */
export function canViewTicket(
  actor: Actor,
  ticket: TicketVisibilityFacts,
  actorTeamIds: ReadonlySet<TeamId | string>
): Decision {
  if (ticket.deletedAt) return denyDecision('ticket is deleted')
  const inScope = rowInScope(
    actor,
    'ticket',
    { assigneePrincipalId: ticket.assigneePrincipalId, teamId: ticket.assigneeTeamId },
    actorTeamIds
  )
  return inScope ? allowDecision() : denyDecision('ticket is outside your scope')
}
