/**
 * How many subscriber emails a status publication or an emailed update
 * queued: the exact number behind the admin timeline's "emailed N
 * subscribers".
 *
 * The event dispatcher calls this in the transaction that queues the event's
 * hook jobs, so the number is the email jobs that transaction queued: the
 * people the send chose after portal access, audience, visibility, the
 * workspace email switches, notification preferences, blocks and one email
 * per address. A failed attempt rolls it back with the jobs; a retry after a
 * committed one never reaches it (the event is already published).
 *
 * It counts emails handed to the mail queue, not delivered ones: a send that
 * later fails, bounces or is skipped at send time still counts.
 */
import { and, eq, isNotNull, isNull, statusIncidents, statusIncidentUpdates } from '@/lib/server/db'
import type { Transaction } from '@/lib/server/db'
import type { StatusIncidentId, StatusUpdateId } from '@quackback/ids'
import type { EventData } from '@/lib/server/events/types'
import type { HookTarget } from '@/lib/server/events/hook-types'

/**
 * Stores the number of email targets for a status event that was meant to
 * email subscribers: a publish with "Email subscribers" on, or an update
 * posted with "Notify subscribers". Other events, and those not meant to
 * email, are left alone. Zero is stored too: the send chose nobody. The
 * first stored number stands.
 */
export async function recordNotifiedRecipientCount(
  event: EventData,
  targets: readonly HookTarget[],
  tx: Transaction
): Promise<void> {
  const count = targets.filter((t) => t.type === 'email').length

  if (event.type === 'status.incident_created' || event.type === 'status.maintenance_scheduled') {
    const incident = event.data.incident
    if (incident.notifySubscribers === false) return
    await tx
      .update(statusIncidents)
      .set({ notifiedRecipientCount: count })
      .where(
        and(
          eq(statusIncidents.id, incident.id as StatusIncidentId),
          isNull(statusIncidents.notifiedRecipientCount)
        )
      )
    return
  }

  if (event.type === 'status.incident_updated') {
    const { updateId, incidentId, notifySubscribers } = event.data
    if (notifySubscribers !== true || !updateId) return
    await tx
      .update(statusIncidentUpdates)
      .set({ notifiedRecipientCount: count })
      .where(
        and(
          eq(statusIncidentUpdates.id, updateId as StatusUpdateId),
          eq(statusIncidentUpdates.incidentId, incidentId as StatusIncidentId),
          // The fan-out sends nothing for a row not stamped as emailed.
          isNotNull(statusIncidentUpdates.notifiedAt),
          isNull(statusIncidentUpdates.notifiedRecipientCount)
        )
      )
  }
}
