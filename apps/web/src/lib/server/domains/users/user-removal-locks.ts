import type { PrincipalId } from '@quackback/ids'
import {
  and,
  db,
  eq,
  or,
  inArray,
  conversations,
  conversationMessages,
  workflowRuns,
  principal,
  type Transaction,
} from '@/lib/server/db'
import { DELETED_USER_PRINCIPAL_ID } from '@/lib/server/domains/principals/principal-reattribute'
import { lockTeamRoles } from '@/lib/server/domains/roles/role-write-lock'
import { NotFoundError } from '@/lib/shared/errors'

// Keep the team and person locks until removal commits. A merge takes
// the team lock and email capture locks the person before the chat.
// NO KEY UPDATE still lets a workflow holding a chat or run finish its
// foreign key checks on the person before we take those rows.
export async function withRemovalLocks<T>(
  principalId: PrincipalId,
  remove: (tx: Transaction, person: Pick<typeof principal.$inferSelect, 'userId'>) => Promise<T>
) {
  return db.transaction(async (tx) => {
    await lockTeamRoles(tx)
    const people = await tx
      .select({ id: principal.id, role: principal.role, userId: principal.userId })
      .from(principal)
      .where(or(eq(principal.id, principalId), eq(principal.testOwnerPrincipalId, principalId)))
      .orderBy(principal.id)
      .for('no key update')
    const person = people.find((row) => row.id === principalId)
    if (person?.role !== 'user' || principalId === DELETED_USER_PRINCIPAL_ID) {
      throw new NotFoundError(
        'USER_NOT_FOUND',
        `Portal user with principal ID ${principalId} not found`
      )
    }
    const ids = people.map((person) => person.id)
    // The test customer's chats will be deleted. An upgrade from a
    // weaker lock can deadlock with a reply updating its preview.
    const strength = ids.length > 1 ? 'update' : 'no key update'
    await tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(
        or(
          inArray(conversations.visitorPrincipalId, ids),
          eq(conversations.assignedAgentPrincipalId, principalId),
          // A guest run may still be starting on another visitor's
          // chat. Include its message even before the run is visible.
          inArray(
            conversations.id,
            tx
              .select({ id: conversationMessages.conversationId })
              .from(conversationMessages)
              .where(
                and(
                  eq(conversationMessages.senderType, 'visitor'),
                  inArray(conversationMessages.principalId, ids)
                )
              )
          ),
          inArray(
            conversations.id,
            tx
              .select({ id: workflowRuns.conversationId })
              .from(workflowRuns)
              .where(inArray(workflowRuns.subjectPrincipalId, ids))
          )
        )
      )
      .orderBy(conversations.id)
      .for(strength)
    await tx
      .select({ id: workflowRuns.id })
      .from(workflowRuns)
      .where(inArray(workflowRuns.subjectPrincipalId, ids))
      .orderBy(workflowRuns.id)
      .for(strength)
    return remove(tx, person)
  })
}
