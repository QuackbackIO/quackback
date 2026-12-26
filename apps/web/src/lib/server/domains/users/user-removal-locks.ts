import type { PrincipalId } from '@quackback/ids'
import {
  db,
  eq,
  or,
  inArray,
  conversations,
  workflowRuns,
  principal,
  type Transaction,
} from '@/lib/server/db'
import { hasPgErrorCode } from '@/lib/server/utils/pg-error'

// A workflow can already hold the chat and still need its visitor's key
// to insert the run. Never wait for that chat while holding the person.
// Roll back the lock attempt, wait without the person, then re-read all
// three sets in order. Only the lock phase can retry, before any writes.
export async function withRemovalLocks(
  principalId: PrincipalId,
  remove: (tx: Transaction) => Promise<void>
) {
  for (;;) {
    let wait: (() => Promise<unknown>) | undefined
    try {
      await db.transaction(async (tx) => {
        const people = await tx
          .select({ id: principal.id })
          .from(principal)
          .where(or(eq(principal.id, principalId), eq(principal.testOwnerPrincipalId, principalId)))
          .orderBy(principal.id)
          .for('update')
        const ids = people.map((person) => person.id)
        if (!ids.includes(principalId)) return
        // The test customer's chats will be deleted. An upgrade from a
        // weaker lock can deadlock with a reply updating its preview.
        const strength = ids.length > 1 ? 'update' : 'no key update'
        const chats = (exec: Transaction | typeof db) =>
          exec
            .select({ id: conversations.id })
            .from(conversations)
            .where(
              or(
                inArray(conversations.visitorPrincipalId, ids),
                eq(conversations.assignedAgentPrincipalId, principalId),
                // A guest can trigger a run on another visitor's chat.
                // Lock that chat before its deletion can cascade to the run.
                inArray(
                  conversations.id,
                  exec
                    .select({ id: workflowRuns.conversationId })
                    .from(workflowRuns)
                    .where(inArray(workflowRuns.subjectPrincipalId, ids))
                )
              )
            )
            .orderBy(conversations.id)
        // Completion may already hold the run and still need the person
        // for its timeline entry. Deletion clears the run's subject.
        const runs = (exec: Transaction | typeof db) =>
          exec
            .select({ id: workflowRuns.id })
            .from(workflowRuns)
            .where(inArray(workflowRuns.subjectPrincipalId, ids))
            .orderBy(workflowRuns.id)
        for (const rows of [chats, runs]) {
          try {
            await rows(tx).for(strength, { noWait: true })
          } catch (error) {
            if (hasPgErrorCode(error, '55P03')) wait = async () => rows(db).for(strength)
            throw error
          }
        }
        await remove(tx)
      })
      return
    } catch (error) {
      if (!wait) throw error
      await wait()
    }
  }
}
