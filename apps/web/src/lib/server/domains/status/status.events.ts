/**
 * The status domain's event-writing helpers, shared by every status.* module
 * (a dependency-free leaf, so any of them can import it without a cycle).
 */
import type { Transaction } from '@/lib/server/db'
import type { EventActor } from '@/lib/server/events/dispatch'
import type { EventData } from '@/lib/server/events/types'

/** Status event types this domain emits. */
export type StatusEventType =
  | 'status.incident_created'
  | 'status.incident_updated'
  | 'status.maintenance_scheduled'
  | 'status.maintenance_started'
  | 'status.maintenance_completed'
  | 'status.component_changed'

/** A status event as the envelope the outbox writer takes. */
export function buildStatusEvent(
  type: StatusEventType,
  actor: EventActor,
  data: Record<string, unknown>
): EventData {
  return {
    id: globalThis.crypto.randomUUID(),
    type,
    timestamp: new Date().toISOString(),
    actor,
    data,
  } as unknown as EventData
}

/**
 * Write a status event on the transaction that makes the change it describes,
 * so the two commit or roll back together and a crash can't lose the event.
 */
export async function writeStatusEvent(
  type: StatusEventType,
  actor: EventActor,
  data: Record<string, unknown>,
  tx: Transaction
): Promise<void> {
  const { writeEventToOutbox } = await import('@/lib/server/events/outbox-dispatch')
  await writeEventToOutbox(buildStatusEvent(type, actor, data), tx)
}
