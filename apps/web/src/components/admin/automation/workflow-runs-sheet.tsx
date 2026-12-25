/**
 * Per-run drill-down for a workflow (support platform §4.6/§7 follow-up).
 * workflow_run_events is written on every state transition
 * (workflow-run-events.ts's logRunEvent) but had no UI: a failing workflow
 * was invisible beyond the manager list's aggregate trailing-7d
 * started/completed counts (workflows-manager.tsx). Opened from a row's
 * metrics cell, this Sheet lists the workflow's recent runs (state, relative
 * start/end time, a link to the conversation) and, for the selected run, its
 * ordered event timeline.
 *
 * Read-only, gated the same as the rest of the manager (routing.manage, via
 * workflowRunsFn/workflowRunTimelineFn — see functions/workflow-reporting.ts).
 */
import { FormattedMessage, useIntl, type IntlShape, type MessageDescriptor } from 'react-intl'
import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ArrowTopRightOnSquareIcon, ClockIcon } from '@heroicons/react/24/outline'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Badge } from '@/components/ui/badge'
import { TimeAgo } from '@/components/ui/time-ago'
import { EmptyState } from '@/components/shared/empty-state'
import { MENU_LABEL } from '@/components/ui/menu'
import { cn } from '@/lib/shared/utils'
import {
  workflowRunsQuery,
  workflowRunTimelineQuery,
} from '@/lib/client/queries/workflow-reporting'
import type { WorkflowRunRow, WorkflowRunEventRow } from '@/lib/server/functions/workflow-reporting'
import { ACTION_MESSAGES, BLOCK_STEP_MESSAGES } from './workflow-graph'
import { INLINE_LINK } from '@/components/admin/settings/inline-link'

const RUN_STATE_META: Record<
  string,
  { label: MessageDescriptor; dotClass: string; textClass: string }
> = {
  running: {
    label: { id: 'admin.automation.runs.state.running', defaultMessage: 'Running' },
    dotClass: 'bg-primary',
    textClass: 'text-primary',
  },
  waiting: {
    label: { id: 'admin.automation.runs.state.waiting', defaultMessage: 'Waiting' },
    dotClass: 'bg-warning',
    textClass: 'text-warning',
  },
  done: {
    label: { id: 'admin.automation.runs.state.done', defaultMessage: 'Done' },
    dotClass: 'bg-success',
    textClass: 'text-success',
  },
  interrupted: {
    label: { id: 'admin.automation.runs.state.interrupted', defaultMessage: 'Interrupted' },
    dotClass: 'bg-destructive',
    textClass: 'text-destructive',
  },
}

const EVENT_KIND_LABELS: Record<string, MessageDescriptor> = {
  started: { id: 'admin.automation.runs.event.started', defaultMessage: 'Started' },
  waiting: { id: 'admin.automation.runs.event.waiting', defaultMessage: 'Waiting' },
  completed: { id: 'admin.automation.runs.event.completed', defaultMessage: 'Completed' },
  cycle_stopped: {
    id: 'admin.automation.runs.event.cycleStopped',
    defaultMessage: 'Stopped before repeating a step',
  },
  interrupted: { id: 'admin.automation.runs.event.interrupted', defaultMessage: 'Interrupted' },
  rating_superseded: {
    id: 'admin.automation.runs.event.ratingSuperseded',
    defaultMessage: 'Follow-up stopped · Rating or conversation changed',
  },
  rating_after_deadline: {
    id: 'admin.automation.runs.event.ratingAfterDeadline',
    defaultMessage: 'Rating saved after the deadline · Follow-up skipped',
  },
  rating_job_unavailable: {
    id: 'admin.automation.runs.event.ratingJobUnavailable',
    defaultMessage: 'Rating saved · Follow-up job unavailable',
  },
  swept_stale: { id: 'admin.automation.runs.event.sweptStale', defaultMessage: 'Swept (stale)' },
  swept_rescheduled: {
    id: 'admin.automation.runs.event.sweptRescheduled',
    defaultMessage: 'Swept (rescheduled)',
  },
  swept_expired: {
    id: 'admin.automation.runs.event.sweptExpired',
    defaultMessage: 'Expired (customer never answered)',
  },
  // Funnel (action.executor.ts's send_block case / event-trigger.ts's
  // tryResumeInputWait/tryResumeAssistantWait) — see workflow-reporting.ts's
  // sentRuns/engagedRuns rollup for the aggregate this timeline backs.
  block_sent: { id: 'admin.automation.runs.event.blockSent', defaultMessage: 'Block sent' },
  block_engaged: {
    id: 'admin.automation.runs.event.blockEngaged',
    defaultMessage: 'Customer engaged',
  },
  // The run reached a rating ask the conversation could not take (still
  // open, or already asked or rated), so it ended there (workflow.engine.ts).
  block_skipped: {
    id: 'admin.automation.runs.event.blockSkipped',
    defaultMessage: 'Rating not asked',
  },
  // Logged instead of reverting to 'waiting' when an action may already have
  // committed a non-idempotent side effect. Retrying from the old cursor could
  // duplicate customer-visible work, so the run stops here instead.
  resume_failed_after_side_effects: {
    id: 'admin.automation.runs.event.resumeFailedAfterSideEffects',
    defaultMessage: 'Stopped (error after side effects)',
  },
}

const HANDOFF_SKIPS: Partial<Record<string, MessageDescriptor>> = {
  'handoff_skipped:closed:message': BLOCK_STEP_MESSAGES.message,
  'handoff_skipped:closed:reply_buttons': BLOCK_STEP_MESSAGES.reply_buttons,
  'handoff_skipped:closed:collect_data': BLOCK_STEP_MESSAGES.collect_data,
  'handoff_skipped:closed:collect_reply': BLOCK_STEP_MESSAGES.collect_reply,
  'handoff_skipped:closed:show_reply_time': BLOCK_STEP_MESSAGES.show_reply_time,
  'handoff_skipped:closed:send_ticket_form': BLOCK_STEP_MESSAGES.send_ticket_form,
  'handoff_skipped:closed:snooze': ACTION_MESSAGES.snooze,
}

/**
 * Humanize a stored run-event kind (workflow-run-events.ts's logRunEvent,
 * written by both the engine and workflow-sweep.ts): the static labels
 * above, or `action_failed:<type>` ->
 * "Action failed: <the action's display label>" — falling back to
 * the raw type string for an unknown/removed one (the same
 * defensive-read stance the rest of the builder takes on a stored reference
 * it can't resolve, e.g. actionSummary's `named()` helper in
 * workflow-graph.ts). Anything else round-trips verbatim so a future event
 * kind never renders blank. Exported for the component test.
 */
export function humanizeRunEventKind(intl: IntlShape, kind: string, winnerName?: string): string {
  if (kind.startsWith('assignment_skipped:priority:') && winnerName) {
    return intl.formatMessage(
      {
        id: 'admin.automation.runs.event.assignmentPriority',
        defaultMessage: 'Assignment skipped · {workflow} took priority',
      },
      { workflow: winnerName }
    )
  }
  const skipped = HANDOFF_SKIPS[kind]
  if (skipped) {
    return intl.formatMessage(
      {
        id: 'admin.automation.runs.event.handoffClosed',
        defaultMessage: '{action} · Skipped · Conversation closed',
      },
      { action: intl.formatMessage(skipped) }
    )
  }
  if (kind === 'sla_skipped:closed') {
    return intl.formatMessage({
      id: 'admin.automation.runs.event.slaClosed',
      defaultMessage: 'SLA skipped · Conversation closed',
    })
  }
  if (kind === 'assignment_skipped:closed') {
    return intl.formatMessage({
      id: 'admin.automation.runs.event.assignmentClosed',
      defaultMessage: 'Assignment skipped · Conversation closed',
    })
  }
  if (kind.startsWith('assignment_skipped:')) {
    return intl.formatMessage({
      id: 'admin.automation.runs.event.assignmentKept',
      defaultMessage: 'Kept the current assignment',
    })
  }
  const known = EVENT_KIND_LABELS[kind]
  if (known) return intl.formatMessage(known)
  const uncertain = kind.startsWith('action_outcome_unknown:')
  const recovered = kind.startsWith('status_skipped:monitor_recovered:')
  if (recovered || uncertain || kind.startsWith('action_failed:')) {
    const actionType = kind.slice((recovered ? kind.lastIndexOf(':') : kind.indexOf(':')) + 1)
    const message = (ACTION_MESSAGES as Partial<Record<string, MessageDescriptor>>)[actionType]
    const action = message ? intl.formatMessage(message) : actionType
    if (recovered) {
      return intl.formatMessage(
        {
          id: 'admin.automation.runs.event.monitorRecovered',
          defaultMessage: '{action} · Skipped · Monitor recovered',
        },
        { action }
      )
    }
    if (uncertain) {
      return intl.formatMessage(
        {
          id: 'admin.automation.runs.event.actionUnconfirmed',
          defaultMessage: '{action} · Outcome unknown',
        },
        { action }
      )
    }
    return intl.formatMessage(
      { id: 'admin.automation.runs.event.actionFailed', defaultMessage: 'Action failed: {action}' },
      { action }
    )
  }
  return kind
}

function RunStateBadge({ state }: { state: string }) {
  const intl = useIntl()
  const known = RUN_STATE_META[state]
  const meta = known
    ? { ...known, label: intl.formatMessage(known.label) }
    : { label: state, dotClass: 'bg-muted-foreground', textClass: 'text-muted-foreground' }
  return (
    <Badge variant="outline" size="sm" className={cn('gap-1', meta.textClass)}>
      <span className={cn('size-1.5 rounded-full', meta.dotClass)} />
      {meta.label}
    </Badge>
  )
}

function RunRow({
  run,
  selected,
  onSelect,
}: {
  run: WorkflowRunRow
  selected: boolean
  onSelect: () => void
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className={cn(
        'flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-2 text-start text-[13px] transition-colors',
        selected ? 'bg-primary/10' : 'hover:bg-muted/60'
      )}
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <div className="flex items-center gap-2">
          <RunStateBadge state={run.state} />
          <span className="text-muted-foreground">
            <TimeAgo date={run.startedAt} />
          </span>
        </div>
        {run.conversationId && (
          <Link
            to="/admin/inbox"
            search={{ i: run.conversationId }}
            onClick={(e) => e.stopPropagation()}
            className={`${INLINE_LINK} inline-flex w-fit items-center gap-1 text-xs`}
          >
            <FormattedMessage
              id="admin.automation.runs.openConversation"
              defaultMessage="Open conversation"
            />
            <ArrowTopRightOnSquareIcon className="size-3" />
          </Link>
        )}
      </div>
    </button>
  )
}

function TimelineRow({ event }: { event: WorkflowRunEventRow }) {
  const intl = useIntl()
  const failed = event.kind.startsWith('action_failed:')
  return (
    <div className="flex items-center justify-between gap-3 py-2 text-[13px]">
      <span
        className={cn('min-w-0 font-medium [overflow-wrap:anywhere]', failed && 'text-destructive')}
      >
        {humanizeRunEventKind(intl, event.kind, event.winnerName)}
      </span>
      <TimeAgo date={event.at} className="shrink-0 text-xs text-muted-foreground" />
    </div>
  )
}

export function WorkflowRunsSheet({
  workflowId,
  workflowName,
  open,
  onOpenChange,
}: {
  /** Null while closed — queries stay disabled (see workflowRunsQuery/
   *  workflowRunTimelineQuery's `enabled` gates) so closing never pays for a
   *  fetch. */
  workflowId: string | null
  workflowName: string
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const intl = useIntl()
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null)
  const { data: runs, isLoading } = useQuery(workflowRunsQuery(open ? workflowId : null))
  const { data: timeline, isLoading: timelineLoading } = useQuery(
    workflowRunTimelineQuery(open ? selectedRunId : null)
  )

  // Default to the most recent run whenever the list (re)loads for a
  // different/newly-opened workflow; a stale selection from a previously
  // opened workflow must never leak into this one's timeline query.
  useEffect(() => {
    if (!open) {
      setSelectedRunId(null)
      return
    }
    if (runs && runs.length > 0 && !runs.some((r) => r.id === selectedRunId)) {
      setSelectedRunId(runs[0]!.id)
    }
    if (runs && runs.length === 0) setSelectedRunId(null)
    // Only re-derive off `runs`/`open`; selectedRunId is intentionally read, not depended on, to avoid clobbering a manual selection.
  }, [runs, open])

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full gap-0 p-0 sm:max-w-2xl">
        <SheetHeader className="border-b">
          <SheetTitle>
            <FormattedMessage id="admin.automation.runs.runHistory" defaultMessage="Run history" />
          </SheetTitle>
          <p className="truncate text-xs text-muted-foreground" dir="auto">
            {workflowName}
          </p>
        </SheetHeader>

        {isLoading ? (
          <div className="p-4 text-sm text-muted-foreground">
            <FormattedMessage id="admin.automation.runs.loading" defaultMessage="Loading…" />
          </div>
        ) : !runs || runs.length === 0 ? (
          <EmptyState
            icon={ClockIcon}
            title={intl.formatMessage({
              id: 'admin.automation.runs.noRunsYet',
              defaultMessage: 'No runs yet',
            })}
            description={intl.formatMessage({
              id: 'admin.automation.runs.noRunsDescription',
              defaultMessage:
                "This workflow hasn't started a run. Once it dispatches, its runs and their event timelines show up here.",
            })}
          />
        ) : (
          <div className="grid min-h-0 flex-1 grid-cols-2 divide-x">
            <div className="min-h-0 overflow-y-auto p-2">
              {runs.map((run) => (
                <RunRow
                  key={run.id}
                  run={run}
                  selected={run.id === selectedRunId}
                  onSelect={() => setSelectedRunId(run.id)}
                />
              ))}
            </div>
            <div className="min-h-0 overflow-y-auto p-3">
              <div className={cn('mb-1 px-1', MENU_LABEL)}>
                <FormattedMessage id="admin.automation.runs.timeline" defaultMessage="Timeline" />
              </div>
              {timelineLoading ? (
                <div className="px-1 text-sm text-muted-foreground">
                  <FormattedMessage id="admin.automation.runs.loading" defaultMessage="Loading…" />
                </div>
              ) : !timeline || timeline.length === 0 ? (
                <div className="px-1 text-sm text-muted-foreground">
                  <FormattedMessage
                    id="admin.automation.runs.noEventsRecorded"
                    defaultMessage="No events recorded."
                  />
                </div>
              ) : (
                <div className="divide-y divide-border px-1">
                  {timeline.map((event, i) => (
                    // Same (runId, kind, at) triple can repeat (e.g. a plan with
                    // two failing actions of the same type in one run), so the
                    // index is part of the key.
                    <TimelineRow key={`${event.kind}-${event.at}-${i}`} event={event} />
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  )
}
