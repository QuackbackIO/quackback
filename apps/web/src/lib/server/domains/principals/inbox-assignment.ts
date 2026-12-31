import { isTypeId, type PrincipalId } from '@quackback/ids'
import type { Actor } from '@/lib/server/policy/types'
import { db, principal, eq, type Transaction } from '@/lib/server/db'
import { permissionsForPrincipal } from '@/lib/server/policy/permissions'
import { ValidationError } from '@/lib/shared/errors'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { isTeamMember, type Role } from '@/lib/shared/roles'
import { isPausedTeamSeat, isSeatPausedForRequest } from '../plan-limits/plan-limits.seats'

/**
 * Seat evaluation uses the shared pool. Complete it before opening the
 * transaction. Check the principal and their grants on the locked write path,
 * after the conversation's no-op and stale-assignment checks.
 */
export async function prepareConversationAssignee(id: PrincipalId, actor: Actor) {
  const paused = await isSeatPausedForRequest(id)
  return (tx: Transaction, workflow?: WorkflowAssignee) =>
    assertInboxAssignee(id, 'conversation', actor, { tx, paused, workflow })
}

// A removed teammate returns to the portal. A block or a lack of access
// is still a permission failure.
export function removedTeammate(
  person: Pick<typeof principal.$inferSelect, 'type' | 'role' | 'blockedAt'> | undefined
) {
  return !person || (person.type === 'user' && person.role === 'user' && !person.blockedAt)
}

function assigneeQuery(executor: Transaction | typeof db, id: PrincipalId) {
  return executor
    .select({
      id: principal.id,
      type: principal.type,
      role: principal.role,
      blockedAt: principal.blockedAt,
    })
    .from(principal)
    .where(eq(principal.id, id))
    .limit(1)
}

// User removal locks the person before their assigned chats.
export async function lockWorkflowAssignee(tx: Transaction, id: PrincipalId) {
  const [person] = await assigneeQuery(tx, id).for('share')
  return { person }
}

type WorkflowAssignee = Awaited<ReturnType<typeof lockWorkflowAssignee>>

/** API keys may route to teammates only. An interactive teammate can also
 * route to an active service principal such as the AI Agent. */
export async function assertInboxAssignee(
  id: PrincipalId,
  kind: 'conversation' | 'ticket',
  actor: Actor,
  locked?: { tx: Transaction; paused: boolean; workflow?: WorkflowAssignee }
) {
  const executor = locked?.tx ?? db
  const assignee = locked?.workflow
    ? locked.workflow.person
    : (await assigneeQuery(executor, id))[0]
  if (locked?.workflow && isTypeId(id, 'principal') && removedTeammate(assignee))
    return 'missing_agent' as const
  const interactive =
    actor.principalType === 'user' && actor.principalId !== null && actor.apiKeyScopes === undefined
  if (
    assignee &&
    (assignee.type === 'user' || (interactive && assignee.type === 'service')) &&
    isTeamMember(assignee.role) &&
    !assignee.blockedAt &&
    !(locked ? locked.paused : await isPausedTeamSeat(assignee))
  ) {
    const held = await permissionsForPrincipal(id, assignee.role as Role, executor)
    if (
      kind === 'conversation'
        ? held.has(PERMISSIONS.CONVERSATION_VIEW)
        : held.has(PERMISSIONS.TICKET_VIEW)
    )
      return
  }
  throw new ValidationError(
    'INVALID_ASSIGNEE',
    'Choose an active team member who can view assigned ' + kind + 's'
  )
}
