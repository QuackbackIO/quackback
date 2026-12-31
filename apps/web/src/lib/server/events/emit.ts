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
import { db, events, auditLog, sql, type Database, type Transaction } from '@/lib/server/db'
import { auditAttributionColumns } from '@/lib/server/audit/attribution'
import { createId, type EvtId, type TypeId } from '@quackback/ids'
import { logger } from '@/lib/server/logger'
import { enqueueJob, enqueueJobs, releasePendingJobs } from '@/lib/server/jobs/job-queue'
import { EVENT_DISPATCH_QUEUE } from './event-dispatch-queue'
import { reactionQueuesFor } from './event-reactions'
import type { EventDefinition } from './catalogue/define'
import type { DomainEvent, EventActorType, EventContext } from './envelope'
import { isTestEvent, testEventCondition } from './test-event'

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
  occurredAt?: Date
  hold?: EventDeliveryHold
}

function prepareEvent<P>(def: EventDefinition<P>, input: EmitInput<P>) {
  // Validate before any insert. A malformed payload aborts the caller's transaction.
  const payload = def.payload.parse(input.payload)
  const eventId = createId('event')
  // A rebuilt dispatch job has the same dedupe key but cannot establish
  // the original close's order relative to a pending assistant handoff.
  const dispatchJobId =
    def.type === 'conversation.status_changed' &&
    (payload as { newStatus?: string }).newStatus === 'closed'
      ? createId('job')
      : undefined
  const context = {
    depth: 0,
    ...input.context,
    ...(def.entity === 'ticket' ? { ticketRuns: true } : {}),
    dispatchJobId,
  }
  const row = {
    eventId,
    type: def.type,
    occurredAt: input.occurredAt,
    entityType: def.entity,
    entityId: input.entityId,
    actorType: input.actor.type,
    actorId: input.actor.id ?? null,
    payload: payload as unknown as Record<string, unknown>,
    // A webhook can subscribe while this transaction waits for a lock. Keep
    // the write time private. The event time defaults to the transaction start.
    context: sql`${JSON.stringify(context)}::jsonb || jsonb_build_object('writtenAt', clock_timestamp())`,
    schemaVersion: def.version,
    dedupeKey: input.dedupeKey ?? null,
    dispatchOwner: 'job' as const,
  }

  const audit = def.exposure.audit
    ? {
        eventType: def.type,
        eventOutcome: 'success' as const,
        actorType: input.actor.type,
        targetType: def.entity,
        targetId: input.entityId,
        afterValue: payload as unknown as Record<string, unknown>,
        requestId: context.correlationId ?? null,
        metadata: { eventId, source: context.source ?? null },
        // How the change arrived, from the boundary the emit runs under.
        ...auditAttributionColumns(),
      }
    : null

  return {
    row,
    audit,
    dispatchJobId,
    refs: { entityId: input.entityId, payload, actorId: input.actor.id },
  }
}

function jobsFor(type: string, eventId: EvtId, dispatchJobId?: TypeId<'job'>) {
  return [EVENT_DISPATCH_QUEUE, ...reactionQueuesFor(type)].map((queue) => ({
    queue,
    jobId: queue === EVENT_DISPATCH_QUEUE ? dispatchJobId : undefined,
    payload: { eventId },
    dedupeKey: `${queue}:${eventId}`,
    maxAttempts: queue === EVENT_DISPATCH_QUEUE ? 10 : 3,
  }))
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
  const { row, audit, refs, dispatchJobId } = prepareEvent(def, input)
  const test = await isTestEvent(refs, tx)
  await tx.insert(events).values({ ...row, ...(test ? { publishedAt: new Date() } : {}) })
  if (audit) await tx.insert(auditLog).values(audit)

  if (!test) {
    for (const job of jobsFor(def.type, row.eventId, dispatchJobId)) {
      const written = await enqueueJob({ ...job, runAt: input.hold?.until, executor: tx })
      input.hold?.track(written)
    }
  }
  return row.eventId
}

/**
 * Emit related, immediately dispatchable events in the caller's transaction.
 * A reply that takes ownership needs both events before it can be acknowledged.
 * Keep a separate audience decision and independent jobs for each event.
 */
export async function emitTogether(
  tx: Transaction,
  inputs: readonly { def: EventDefinition<unknown>; input: EmitInput<unknown> & { hold?: never } }[]
): Promise<void> {
  if (inputs.length === 0) return
  const prepared = inputs.map(({ def, input }) => prepareEvent(def, input))
  const saved = await tx
    .insert(events)
    .values(
      prepared.map(({ row, refs }) => ({
        ...row,
        publishedAt: sql`case when ${testEventCondition(refs)} then now() else null end`,
      }))
    )
    .returning({ eventId: events.eventId, publishedAt: events.publishedAt })
  if (saved.length !== prepared.length) throw new Error('Incomplete event batch')
  const audits = prepared.flatMap(({ audit }) => (audit ? [audit] : []))
  if (audits.length) await tx.insert(auditLog).values(audits)

  const pending = new Set(saved.filter((row) => row.publishedAt === null).map((row) => row.eventId))
  const jobs = prepared.flatMap(({ row, dispatchJobId }) =>
    pending.has(row.eventId) ? jobsFor(row.type, row.eventId, dispatchJobId) : []
  )
  const { inserted } = await enqueueJobs(jobs, { executor: tx, transactionTime: true })
  // These are fresh event IDs, so an absent job is never a normal retry.
  if (inserted !== jobs.length) throw new Error('Incomplete event dispatch batch')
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
