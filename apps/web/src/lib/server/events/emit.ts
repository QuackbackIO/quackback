/**
 * `emit()` — write one durable event to the outbox, in the caller's transaction
 * (EVENTING-V2 §2.3 / WO-1).
 *
 * This is the ONLY sanctioned way to raise a domain event. It validates the
 * payload against the catalogue definition, INSERTs one `events` row on the
 * passed transaction (so the event commits atomically with the mutation), writes
 * an `audit_log` row in the same transaction when the definition opts in, and
 * inserts an `event-dispatch` job_queue row in that same transaction, plus a
 * row per reaction queue for a type that has reactions (`event-reactions.ts`).
 * The job_queue trigger NOTIFYs on commit. Leftover unpublished rows may still
 * carry `dispatch_owner = relay`; job-worker / scheduler start converts them.
 */
import { db, events, auditLog, type Database, type Transaction } from '@/lib/server/db'
import { auditAttributionColumns } from '@/lib/server/audit/attribution'
import { createId, type EvtId } from '@quackback/ids'
import { logger } from '@/lib/server/logger'
import { enqueueJob, releasePendingJobs } from '@/lib/server/jobs/job-queue'
import { EVENT_DISPATCH_QUEUE } from './event-dispatch-queue'
import { reactionQueuesFor } from './event-reactions'
import type { EventDefinition } from './catalogue/define'
import type { DomainEvent, EventActorType, EventContext } from './envelope'
import { isTestEvent } from './test-event'

const log = logger.child({ component: 'emit' })

/** A drizzle handle that can carry the emission: the caller's tx (normal) or db. */
export type DbOrTx = Database | Transaction

/**
 * Save delivery and reaction jobs with the event while the producer still
 * has work to do just after commit. A worker can claim them at the deadline
 * even if the producer exits before calling release().
 */
export class EventDeliveryHold {
  private readonly jobs: string[] = []
  constructor(readonly until: Date) {}

  track(job: { jobId: string; inserted: boolean }) {
    if (job.inserted) this.jobs.push(job.jobId)
  }

  release() {
    return releasePendingJobs(this.jobs)
  }
}

export interface EmitInput<P> {
  payload: P
  actor: { type: EventActorType; id?: string }
  /** Branded TypeID of the subject aggregate. */
  entityId: string
  /** inherit() bumps depth/causation from a triggering event. */
  context?: Partial<EventContext>
  /** Scheduler/retry idempotency; a duplicate insert violates events_dedupe_idx. */
  dedupeKey?: string | null
  hold?: EventDeliveryHold
}

/**
 * Validate + persist one event on the caller's transaction, then signal the
 * job worker after commit. Returns the new event's TypeID.
 */
export async function emit<P>(
  tx: DbOrTx,
  def: EventDefinition<P>,
  input: EmitInput<P>
): Promise<EvtId> {
  // Validate the payload against the catalogue schema. A bad payload is a
  // programming error — throw synchronously inside the tx so it rolls back.
  const payload = def.payload.parse(input.payload)
  const test = await isTestEvent({ entityId: input.entityId, payload, actorId: input.actor.id }, tx)

  const eventId = createId('event')
  const context: EventContext = { depth: 0, ...input.context }

  await tx.insert(events).values({
    eventId,
    type: def.type,
    entityType: def.entity,
    entityId: input.entityId,
    actorType: input.actor.type,
    actorId: input.actor.id ?? null,
    payload: payload as unknown as Record<string, unknown>,
    context: context as unknown as Record<string, unknown>,
    schemaVersion: def.version,
    dedupeKey: input.dedupeKey ?? null,
    dispatchOwner: 'job',
    ...(test ? { publishedAt: new Date() } : {}),
  })

  // Compliance audit rows are written in the SAME transaction when the
  // definition opts in — this fixes audit_log's historical best-effort,
  // out-of-transaction loss window (an aborted mutation no longer leaves an
  // orphan audit row, and a committed one always has its audit trail).
  if (def.exposure.audit) {
    await tx.insert(auditLog).values({
      eventType: def.type,
      eventOutcome: 'success',
      actorType: input.actor.type,
      targetType: def.entity,
      targetId: input.entityId,
      afterValue: payload as unknown as Record<string, unknown>,
      requestId: context.correlationId ?? null,
      metadata: { eventId, source: context.source ?? null },
      // How the change arrived, from the boundary the emit runs under.
      ...auditAttributionColumns(),
    })
  }

  // Test events retain their workspace audit trail without delivery or reactions.
  if (test) return eventId

  // Same transaction as the event (and audit) row. Rollback leaves no
  // dispatch job. The job_queue wake trigger fires only if this commits.
  const delivery = await enqueueJob({
    queue: EVENT_DISPATCH_QUEUE,
    runAt: input.hold?.until,
    payload: { eventId },
    dedupeKey: `event-dispatch:${eventId}`,
    maxAttempts: 10,
    executor: tx,
  })
  input.hold?.track(delivery)
  // The reactions ride their own jobs, so they never wait on outbound delivery
  // and a crash after the event is published cannot lose them.
  for (const queue of reactionQueuesFor(def.type)) {
    const reaction = await enqueueJob({
      queue,
      runAt: input.hold?.until,
      payload: { eventId },
      dedupeKey: `${queue}:${eventId}`,
      maxAttempts: 3,
      executor: tx,
    })
    input.hold?.track(reaction)
  }

  return eventId
}

/**
 * Emit in a fresh short transaction, best-effort — for WO-6 emission from
 * services that have no surrounding transaction. Never throws: a failed audit/
 * outbox write must not fail the domain mutation that already committed.
 *
 * NOT atomic with the caller's mutation: it opens its OWN transaction, so the
 * event is not written in the same commit as the write it describes. A crash in
 * the window between the mutation committing and this emit landing loses the
 * event (the accepted best-effort tradeoff). When the caller owns a transaction,
 * always prefer the in-tx `emit()` so the event commits atomically with the
 * mutation — never wrap `emitBestEffort` expecting atomicity.
 */
export async function emitBestEffort<P>(
  def: EventDefinition<P>,
  input: EmitInput<P>
): Promise<void> {
  try {
    await db.transaction((tx) => emit(tx, def, input))
  } catch (error) {
    log.warn({ err: error, type: def.type }, 'best-effort emit failed')
  }
}

/**
 * Build a child context from a triggering event: depth+1, causationId set to the
 * parent's id, correlationId propagated. Used when a reaction (e.g. a workflow
 * action) causes a further mutation, so the depth guard can break loops.
 */
export function inherit(parent: DomainEvent, source?: string): Partial<EventContext> {
  return {
    depth: parent.context.depth + 1,
    causationId: parent.eventId,
    correlationId: parent.context.correlationId,
    source: source ?? parent.context.source,
  }
}
