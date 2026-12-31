/**
 * A dedupe key prevents another job for this event. It cannot prevent a
 * second delivery of the same job after its worker loses the lease.
 *
 * Keep a small receipt on the job itself, in the transaction that claims a
 * wait or starts a run. It lives as long as the job can be retried. A failed
 * transaction leaves no receipt, so retrying can still start missing work.
 */
import { sql, type SQL } from 'drizzle-orm'
import type { WorkflowId, WorkflowRunId } from '@quackback/ids'
import { db, type Transaction, type Workflow } from '@/lib/server/db'
import { enqueueJobs, type EnqueueJobInput, type ClaimedJob } from '@/lib/server/jobs/job-queue'
import { PAUSED_WARNING_PREFIX } from '@/lib/server/domains/sla/sla-warning-timers'
import type { EventData, SlaApproachingBreachEvent } from '@/lib/server/events/types'
import type { WarningLeads } from './workflow-sla-warning'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import type { Owners, Winners } from './workflow-assignment'

/** Runs on tickets with no conversation. An older worker would drop the event,
 *  or end a run it took over, so it must not claim these. */
export const TICKET_DISPATCH_QUEUE = 'workflow-ticket'

// An answer can resume one run before it interrupts other waits. If a worker
// dies in that gap, the retry must still exclude the run that took the answer.
type WaitProgress = WorkflowRunId | 'handled' | null
type Match = { revision: number; choices?: boolean[] }
type Progress = {
  warningLeads?: WarningLeads
  skippedWarnings?: Record<WorkflowId, string>
  runs?: WorkflowRunId[]
  wait?: WaitProgress
  remaining?: Record<WorkflowId, Match>
  originalOwners?: Owners
  winners?: Winners
}

export class DispatchProgress {
  readonly previous: Progress
  originalOwners?: Owners
  readonly winners: Winners
  readonly cause?: EventData['workflowCause']
  readonly occurredAt?: number
  readonly jobId: string
  readonly dedupeKey?: string | null
  readonly queue?: ClaimedJob['queue']
  private warningPayload?: SQL
  readonly originalDueAt?: string
  recheckWarning?: SlaApproachingBreachEvent
  private readonly lease: string
  private initialBackground = '{}'
  private readonly choices = new Map<WorkflowId, boolean[]>()
  private background = new Set<WorkflowId>()
  private needsReceipt = false

  constructor(
    job: Pick<ClaimedJob, 'id' | 'leaseToken' | 'payload'> &
      Partial<Pick<ClaimedJob, 'queue' | 'dedupeKey'>>
  ) {
    this.queue = job.queue
    if (typeof job.payload.originalDueAt === 'string')
      this.originalDueAt = job.payload.originalDueAt
    this.dedupeKey = job.dedupeKey
    this.jobId = job.id
    const event = job.payload.event as EventData | undefined
    this.cause = event?.workflowCause
    const timestamp = event?.timestamp
    if (timestamp) this.occurredAt = Date.parse(timestamp)
    this.lease = job.leaseToken
    this.previous = (job.payload.progress ?? {}) as Progress
    this.originalOwners = this.previous.originalOwners
    this.winners = { ...this.previous.winners }
  }

  /**
   * Customer selection runs before background work. Once a run starts,
   * the only remaining candidates are the original background siblings.
   * A newly published rule must not receive a replay of this event.
   */
  pending(candidates: Workflow[]): Workflow[] {
    const remaining = this.previous.remaining
    // Even an empty match is a decision. A rule published before the
    // next delivery cannot retroactively claim this event.
    this.needsReceipt = true
    const skipped = this.previous.skippedWarnings
    if (skipped) candidates = candidates.filter((wf) => !skipped[wf.id])
    if (!remaining) return candidates
    return candidates.filter(
      (wf) => wf.class === 'background' && remaining[wf.id]?.revision === wf.updatedAt.getTime()
    )
  }

  get complete(): boolean {
    const saved = this.previous.remaining
    return !!saved && Object.keys(saved).length === 0
  }

  /** Replay only the original branch choices of an unchanged graph. */
  decideFor(id: WorkflowId) {
    const saved = this.previous.remaining?.[id]?.choices
    if (saved) {
      let step = 0
      return () => {
        const choice = saved[step++]
        if (typeof choice !== 'boolean') throw new Error('Missing saved workflow decision')
        return choice
      }
    }
    const choices: boolean[] = []
    this.choices.set(id, choices)
    return (evaluate: () => boolean) => {
      const choice = evaluate()
      choices.push(choice)
      return choice
    }
  }

  /** Only rules matching the original facts can be siblings of the first start. */
  selectBackground(matches: Workflow[], failed: Workflow[] = []): void {
    const selected: Record<WorkflowId, Match> = {}
    for (const wf of matches) {
      selected[wf.id] = { revision: wf.updatedAt.getTime(), choices: this.choices.get(wf.id) }
    }
    // Failed planning has no complete set of decisions. Try it anew.
    for (const wf of failed) selected[wf.id] = { revision: wf.updatedAt.getTime() }
    const original = this.previous.remaining ?? selected
    this.background = new Set(Object.keys(original) as WorkflowId[])
    // The UPDATE may succeed before the rest of that transaction rolls back.
    // Every sibling must supply the same original list for the first commit.
    this.initialBackground = JSON.stringify(original)
  }

  async recordStart(tx: Transaction, workflow: Workflow, runId?: WorkflowRunId): Promise<void> {
    // The first committed start fixes the candidate set. Later transactions
    // subtract their own ID from the persisted list under the same row lock.
    await this.record(
      tx,
      sql`jsonb_build_object('wait', 'handled', 'remaining',
      coalesce(payload->'progress'->'remaining', ${this.initialBackground}::jsonb)
      - ${workflow.id}::text,
      'runs', coalesce(payload->'progress'->'runs', '[]'::jsonb)
        || ${JSON.stringify(runId ? [runId] : [])}::jsonb)
      || ${JSON.stringify({ originalOwners: this.originalOwners })}::jsonb`,
      this.warningPayload
    )
    this.needsReceipt = false
    this.background.delete(workflow.id)
  }

  // A sibling can commit while another run waits for the incident lock.
  // Read the last committed publication, including after a lease takeover.
  async lastIncidentUpdate(tx: Transaction) {
    const result = await tx.execute(sql`
      SELECT payload #>> '{progress,incidentUpdateId}' AS id
      FROM job_queue WHERE id = ${this.jobId} AND queue = 'workflow-dispatch'
        AND status = 'running' AND lease_token = ${this.lease}
    `)
    return getExecuteRows<{ id: string | null }>(result)[0]?.id ?? undefined
  }

  async recordIncidentUpdate(tx: Transaction, updateId: string) {
    await this.record(tx, sql`jsonb_build_object('incidentUpdateId', ${updateId}::text)`)
  }

  /** A late retry cannot promote a future warning to a second immediate
   * start. The parent remembers its own group in the same transaction as
   * the private timers for the remaining groups. */
  async scheduleWarnings(
    tx: Transaction,
    ready: WarningLeads,
    timers: EnqueueJobInput[],
    revisedDueAt?: string
  ) {
    // A retry before the first decision needs the original deadline to
    // verify another snooze. Only a committed start or skip fixes the
    // private dispatch date for recovery and the remaining siblings.
    this.warningPayload = revisedDueAt
      ? sql`jsonb_set(payload, '{event,data,dueAt}', to_jsonb(${revisedDueAt}::text))`
      : undefined
    await this.record(tx, sql`jsonb_build_object('warningLeads', ${JSON.stringify(ready)}::jsonb)`)
    if (timers.length) await enqueueJobs(timers, { executor: tx })
  }

  // Until the first start, customer rules must still compete for the slot.
  // Afterwards only the saved background decisions travel with each group.
  warningGroup(warningLeads: WarningLeads, saved = this.previous): Progress {
    if (!saved.remaining) return { warningLeads }
    const remaining: Record<WorkflowId, Match> = {}
    for (const id of Object.keys(warningLeads) as WorkflowId[]) {
      const match = saved.remaining[id]
      if (match) remaining[id] = match
    }
    return { warningLeads, remaining, originalOwners: saved.originalOwners, winners: saved.winners }
  }

  /** A snooze can win after planning while a rule is blocked. Wait for
   * parallel starts to finish, then transfer only the unstarted part of
   * this group. A failed enqueue rolls back the receipt too. */
  private async requeueWarning(event: SlaApproachingBreachEvent) {
    await db.transaction(async (tx) => {
      const result = await tx.execute(sql`
        SELECT payload->'progress' AS progress FROM job_queue
        WHERE id=${this.jobId} AND status='running' AND lease_token=${this.lease} FOR UPDATE
      `)
      const saved = getExecuteRows<{ progress: Progress }>(result)[0]?.progress
      if (!saved?.warningLeads) throw new Error('Missing leased warning group')
      const leads: WarningLeads = {}
      for (const id of Object.keys(saved.warningLeads) as WorkflowId[]) {
        if (saved.skippedWarnings?.[id] || (saved.remaining && !saved.remaining[id])) continue
        leads[id] = saved.warningLeads[id]
      }
      if (!Object.keys(leads).length) return
      await this.deferWarning(tx, {
        queue: 'workflow-dispatch',
        dedupeKey: PAUSED_WARNING_PREFIX + this.jobId,
        payload: { event, progress: this.warningGroup(leads, saved) },
        maxAttempts: 3,
      })
    })
  }

  /** Transfer this work once, even if the worker loses the acknowledgement. */
  async deferWarning(tx: Transaction, timer: EnqueueJobInput) {
    await this.record(tx, sql`jsonb_build_object('wait', 'handled', 'remaining', '{}'::jsonb)`)
    await enqueueJobs([timer], { executor: tx })
  }

  async skipWarning(tx: Transaction, workflowId: WorkflowId, reason: string) {
    // Warnings can have siblings. Preserve their pending decisions.
    await this.record(
      tx,
      sql`jsonb_build_object('skippedWarnings',
      coalesce(payload->'progress'->'skippedWarnings', '{}'::jsonb)
      || ${JSON.stringify({ [workflowId]: reason })}::jsonb)`,
      this.warningPayload
    )
  }

  async recordWinners(tx: Transaction, winners: Winners) {
    await this.record(tx, sql`jsonb_build_object('winners', ${JSON.stringify(winners)}::jsonb)`)
  }

  /** A targeted timer has exactly one candidate. Make the decision durable
   * without creating a run or charging a frequency allowance. */
  async skipTarget(tx: Transaction, workflowId: WorkflowId, reason: string) {
    await this.record(
      tx,
      sql`jsonb_build_object('wait', 'handled', 'remaining', '{}'::jsonb,
      'skipped', ${JSON.stringify({ workflowId, reason })}::jsonb)`
    )
    this.needsReceipt = false
    this.background.delete(workflowId)
  }

  // A successful batch may have skipped every rule, or a remaining rule
  // may have hit its cap. Preserve those decisions on lost acknowledgement.
  async finish(): Promise<void> {
    if (this.recheckWarning) return this.requeueWarning(this.recheckWarning)
    if (!this.needsReceipt && !this.background.size) return
    await this.record(db, sql`jsonb_build_object('wait', 'handled', 'remaining', '{}'::jsonb)`)
  }

  // Merge in PostgreSQL. Parallel background runs must not replace one
  // another's entries. A reclaimed job fences the stale worker's transaction.
  private async record(
    tx: typeof db | Transaction,
    patch: SQL,
    payload: SQL = sql`payload`
  ): Promise<void> {
    const updated = await tx.execute(sql`
      UPDATE job_queue
      SET payload = jsonb_set(${payload}, '{progress}',
        coalesce(payload->'progress', '{}'::jsonb) || ${patch})
      WHERE id = ${this.jobId}
        AND queue IN ('workflow-dispatch', 'workflow-sla-warning', ${TICKET_DISPATCH_QUEUE})
        AND status = 'running' AND lease_token = ${this.lease}
      RETURNING id
    `)
    if (!getExecuteRows(updated).length) throw new Error('Workflow dispatch lease lost')
  }

  /** A no-op interrupt is still complete. A lost resume race claimed nothing. */
  async transition<T>(
    wait: WaitProgress,
    write: (executor: Transaction) => Promise<T[]>
  ): Promise<T[]> {
    return db.transaction(async (tx) => {
      const rows = await write(tx)
      if (rows.length || wait === 'handled')
        await this.record(tx, sql`jsonb_build_object('wait',${wait}::text)`)
      return rows
    })
  }
}
