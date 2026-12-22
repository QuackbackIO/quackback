/**
 * Conversation list authorization (support platform §4.11).
 *
 * The agent-side visibility predicate over `conversations`, mirroring
 * policy/tickets.ts `ticketFilter` (same service / view_all / team / self
 * resolution). Wired into `conversation.query.ts`'s `listConversationsForAgent`
 * (UNIFIED-INBOX-SPEC.md §3.1/§6): a deliberate behavior change — a bare
 * `conversation.view` holder now sees assigned-to-me, my team or the
 * Unassigned queue (no assignee and no team), not every conversation (previously an unwired seam). The single-row check
 * (`assertConversationVisible`, domains/conversation/conversation-visibility.ts)
 * adds the visitor-owner branch to this predicate; on its own it is the
 * team-inbox row selection.
 *
 * Unlike tickets, `conversations` has no soft-delete column, so there is no
 * deleted-row exclusion.
 */
import { and, eq, isNull, sql, type SQL } from 'drizzle-orm'
import { conversations } from '@/lib/server/db'
import { apiAllowsResource } from './row-scope'
import { can } from './authorize'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { teamsForActor } from './tickets'
import {
  currentOwnerPrincipal,
  hasNoCurrentOwnerJoinedSql,
  hasNoCurrentOwnerSql,
  joinCurrentOwner,
} from './current-owner'
import { isUnscopedService, rowScopePrincipalId, type Actor } from './types'

/**
 * The left join a read passes `{ ownerJoined: true }` with: the conversation
 * owner's principal, joined once. Spread it into `.leftJoin(...)`.
 */
export function conversationOwnerJoin() {
  return [
    currentOwnerPrincipal(),
    joinCurrentOwner(conversations.assignedAgentPrincipalId),
  ] as const
}

/**
 * SQL predicate for agent-side conversation list queries. Branches, in order:
 *
 * 1. Unscoped service principals (workspace API keys, the AI agent, workflows)
 *    -> ALL conversations (workspace-wide, membership-independent). A personal
 *    API key carries `scopePrincipalId` and resolves as its creator below.
 * 2. `conversation.view_all` -> all conversations.
 * 3. `conversation.view` -> conversations assigned to one of the actor's teams,
 *    OR to the actor, OR to nobody at all (no assignee and no team: the
 *    Unassigned queue, which everyone who works the inbox picks up from). With
 *    no team memberships the team subquery is empty, so this collapses to
 *    assigned-to-me plus the Unassigned queue. A conversation assigned to
 *    someone else with no team, or to another team, stays hidden.
 * 4. Anything else fails closed (no principal, or no conversation.view).
 *
 * `ownerJoined`: the query left-joined `currentOwnerPrincipal()` on the owner
 * (current-owner.ts), so the Unassigned queue reads the joined row instead of
 * looking the owner up once per row. Counts over the whole inbox pass it.
 */
export function conversationFilter(
  actor: Actor,
  { ownerJoined = false }: { ownerJoined?: boolean } = {}
): SQL {
  // (1) Unscoped service principals first — workspace-wide, membership-independent.
  // A personal API key carries its creator and falls through to their scope.
  if (!apiAllowsResource(actor, 'conversation')) return sql`false`
  if (isUnscopedService(actor)) return sql`true`

  // (2) Workspace-wide viewers.
  if (can(actor, PERMISSIONS.CONVERSATION_VIEW_ALL)) return sql`true`

  // (3)/(4) A scoped viewer needs both conversation.view and an identity.
  const principalId: string | null = rowScopePrincipalId(actor)
  if (!can(actor, PERMISSIONS.CONVERSATION_VIEW) || principalId === null) return sql`false`

  const assignedToMe = eq(conversations.assignedAgentPrincipalId, principalId as never)
  const assignedToMyTeam = sql`${conversations.assignedTeamId} IN (${teamsForActor(principalId)})`
  // A removed teammate's conversation is in the Unassigned queue: they no
  // longer own it, though the stored owner stays for history.
  const unassignedQueue = and(
    ownerJoined
      ? hasNoCurrentOwnerJoinedSql(conversations.assignedAgentPrincipalId)
      : hasNoCurrentOwnerSql(conversations.assignedAgentPrincipalId),
    isNull(conversations.assignedTeamId)
  )

  return sql`(${assignedToMe} OR ${assignedToMyTeam} OR ${unassignedQueue})`
}
