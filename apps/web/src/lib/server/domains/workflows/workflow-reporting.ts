/**
 * Workflow effectiveness reporting (support platform §4.6, §7). Read-only
 * aggregates over workflow_runs — runs started / completed / interrupted /
 * still-waiting per workflow over a date range, the effectiveness view the
 * support dashboard shows. `started` is the total (every run row); the rest are
 * the terminal/pending states.
 *
 * `sentRuns` / `engagedRuns` extend the same rollup with the per-workflow
 * funnel (sent -> engaged -> completed, `completed` already above): distinct
 * runs with at least one `block_sent` / `block_engaged` event
 * (action.executor.ts / event-trigger.ts) among the SAME [from, to) window's
 * runs.
 *
 * listWorkflowRuns / workflowRunTimeline (below) are the per-run drill-down a
 * failing workflow needs: workflow_run_events is written on every state
 * transition (workflow-run-events.ts's logRunEvent) but had no read side
 * until now — the manager list only ever showed the trailing-7d
 * started/completed counts above.
 */
import {
  db,
  and,
  eq,
  gte,
  lt,
  count,
  desc,
  asc,
  inArray,
  sql,
  workflowRuns,
  workflows,
  workflowRunEvents,
  tickets,
  type WorkflowRunState,
} from '@/lib/server/db'
import {
  isTypeId,
  type WorkflowId,
  type WorkflowRunId,
  type ConversationId,
  type TicketId,
} from '@quackback/ids'
import { ticketFilter } from '@/lib/server/policy/tickets'
import type { Actor } from '@/lib/server/policy/types'

export interface WorkflowEffectiveness {
  workflowId: WorkflowId
  started: number
  completed: number
  interrupted: number
  waiting: number
  /** Funnel: distinct runs (started in-window) with >= 1 `block_sent` event. */
  sentRuns: number
  /** Funnel: distinct runs (started in-window) with >= 1 `block_engaged` event. */
  engagedRuns: number
}

/** The two funnel event kinds `workflowEffectiveness` counts distinct runs
 *  over — see action.executor.ts's send_block case and event-trigger.ts's
 *  tryResumeInputWait/tryResumeAssistantWait for where each is logged. */
const FUNNEL_EVENT_KINDS = ['block_sent', 'block_engaged'] as const

/** Per-workflow run counts by state over [from, to), keyed by workflow. */
export async function workflowEffectiveness(
  from: Date,
  to: Date
): Promise<WorkflowEffectiveness[]> {
  const rows = await db
    .select({ workflowId: workflowRuns.workflowId, state: workflowRuns.state, n: count() })
    .from(workflowRuns)
    .where(and(gte(workflowRuns.startedAt, from), lt(workflowRuns.startedAt, to)))
    .groupBy(workflowRuns.workflowId, workflowRuns.state)

  // Funnel counts: a SEPARATE query, joining workflow_run_events to
  // workflow_runs on run id, rather than filtering workflow_run_events's own
  // `at` column directly. "Within the same started_at window" means the
  // RUN's start must fall in [from, to) — an engagement event can land any
  // time after that (a customer can answer a block hours into a wait), so
  // filtering on the event's own `at` would silently exclude a late
  // block_engaged from a run that started inside the window.
  //
  // Filter by the indexed run start time, then match events on run_id.
  const funnelRows = await db
    .select({
      workflowId: workflowRuns.workflowId,
      sentRuns: sql<number>`count(distinct ${workflowRunEvents.runId}) filter (where ${workflowRunEvents.kind} = 'block_sent')::int`,
      engagedRuns: sql<number>`count(distinct ${workflowRunEvents.runId}) filter (where ${workflowRunEvents.kind} = 'block_engaged')::int`,
    })
    .from(workflowRuns)
    .innerJoin(workflowRunEvents, eq(workflowRunEvents.runId, workflowRuns.id))
    .where(
      and(
        gte(workflowRuns.startedAt, from),
        lt(workflowRuns.startedAt, to),
        inArray(workflowRunEvents.kind, FUNNEL_EVENT_KINDS)
      )
    )
    .groupBy(workflowRuns.workflowId)

  const byWorkflow = new Map<WorkflowId, WorkflowEffectiveness>()
  for (const row of rows) {
    const id = row.workflowId
    const entry = byWorkflow.get(id) ?? {
      workflowId: id,
      started: 0,
      completed: 0,
      interrupted: 0,
      waiting: 0,
      sentRuns: 0,
      engagedRuns: 0,
    }
    entry.started += row.n
    if (row.state === 'done') entry.completed += row.n
    else if (row.state === 'interrupted') entry.interrupted += row.n
    else if (row.state === 'waiting') entry.waiting += row.n
    byWorkflow.set(id, entry)
  }
  for (const row of funnelRows) {
    // Always present already: funnelRows is a subset of the same
    // workflow_runs join the first query grouped over, scoped to the exact
    // same [from, to) window.
    const entry = byWorkflow.get(row.workflowId)
    if (!entry) continue
    entry.sentRuns = row.sentRuns
    entry.engagedRuns = row.engagedRuns
  }
  return [...byWorkflow.values()]
}

/** The run-list drill-down default/ceiling: recent-first, capped so an
 *  old high-volume workflow's history doesn't try to render thousands of
 *  rows — a failing workflow's most recent runs are what an admin needs. */
export const WORKFLOW_RUN_LIST_LIMIT = 50

export interface WorkflowRunSummary {
  id: WorkflowRunId
  state: WorkflowRunState
  startedAt: Date
  endedAt: Date | null
  conversationId: ConversationId | null
  /** The ticket, when it has no conversation and the viewer may see it. */
  ticketId: TicketId | null
  /** Last failure or uncertain stop, even if the run later completed. */
  lastIssue: string | null
}

/** A workflow's most recent runs, newest first, for the manager list's
 *  per-workflow drill-down. `limit` defaults to WORKFLOW_RUN_LIST_LIMIT. */
export async function listWorkflowRuns(
  workflowId: WorkflowId,
  viewer: Actor,
  limit: number = WORKFLOW_RUN_LIST_LIMIT
): Promise<WorkflowRunSummary[]> {
  return db
    .select({
      id: workflowRuns.id,
      state: workflowRuns.state,
      startedAt: workflowRuns.startedAt,
      endedAt: workflowRuns.endedAt,
      conversationId: workflowRuns.conversationId,
      ticketId: tickets.id,
      // A customer reply can interrupt a healthy run. Only show a warning
      // for a recorded problem. Use the run_id index for the capped list
      // and fetch the full timeline only when a run is selected.
      lastIssue: sql<string | null>`(
        select e.kind from workflow_run_events e
        where e.run_id = workflow_runs.id
          and (e.kind in ('swept_stale', 'resume_failed_after_side_effects', 'rating_job_unavailable')
            or starts_with(e.kind, 'action_failed:')
            or starts_with(e.kind, 'action_outcome_unknown:')
            or (e.kind = 'reminder_review_required'
              and workflow_runs.state in ('waiting', 'running')
              and workflow_runs.cursor->>'reminderReview' in ('held', 'verify_trigger')))
        order by e.at desc, e.id desc limit 1
      )`,
    })
    .from(workflowRuns)
    .leftJoin(tickets, and(eq(tickets.id, workflowRuns.ticketId), ticketFilter(viewer)))
    .where(eq(workflowRuns.workflowId, workflowId))
    .orderBy(desc(workflowRuns.startedAt), desc(workflowRuns.id))
    .limit(limit)
}

export interface WorkflowRunTimelineEntry {
  kind: string
  winnerName?: string
  at: Date
}

/** One run's ordered event timeline (oldest first) — the raw `kind` strings
 *  logRunEvent wrote (started/waiting/completed/`action_failed:<type>`/
 *  swept_stale/swept_rescheduled); humanizing them into display text is a
 *  presentation concern left to the caller. */
export async function workflowRunTimeline(
  runId: WorkflowRunId
): Promise<WorkflowRunTimelineEntry[]> {
  const timeline = await db
    .select({ kind: workflowRunEvents.kind, at: workflowRunEvents.at })
    .from(workflowRunEvents)
    .where(eq(workflowRunEvents.runId, runId))
    // Events in one transaction share now(). Their UUIDv7s preserve the
    // writer's order, e.g. a prompt must appear before its wait.
    .orderBy(asc(workflowRunEvents.at), asc(workflowRunEvents.id))
  // Persist only the winner's ID. Resolve names once, when someone opens
  // a timeline with a conflict, including soft-deleted destinations.
  const prefix = 'assignment_skipped:priority:'
  const ids = new Set<WorkflowId>()
  for (const row of timeline) {
    const id = row.kind.slice(prefix.length)
    if (row.kind.startsWith(prefix) && isTypeId(id, 'workflow')) ids.add(id)
  }
  if (!ids.size) return timeline
  const winners = await db
    .select({ id: workflows.id, name: workflows.name })
    .from(workflows)
    .where(inArray(workflows.id, [...ids]))
  const names = new Map<string, string>(winners.map(({ id, name }) => [prefix + id, name]))
  return timeline.map((entry) =>
    names.has(entry.kind) ? { ...entry, winnerName: names.get(entry.kind) } : entry
  )
}
