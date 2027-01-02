/** Recent workflow runs. Only the selected timeline loads. A normal stop,
 * such as a customer reply, is separate from an action that needs attention. */
import { WORKFLOW_SKIPS } from './workflow-messages'
import { FormattedMessage, useIntl, type IntlShape, type MessageDescriptor } from 'react-intl'
import { useId, useState } from 'react'
import { Tabs } from '@base-ui/react/tabs'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  ArrowTopRightOnSquareIcon,
  ArrowPathIcon,
  CheckCircleIcon,
  ClockIcon,
  ChevronDownIcon,
  ExclamationTriangleIcon,
  ChatBubbleLeftIcon,
  PlayCircleIcon,
  PauseCircleIcon,
} from '@heroicons/react/24/outline'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Button, buttonVariants } from '@/components/ui/button'
import { useMediaQuery } from '@/lib/client/hooks/use-media-query'
import { EmptyState } from '@/components/shared/empty-state'
import { cn } from '@/lib/shared/utils'
import {
  workflowRunsQuery,
  workflowRunTimelineQuery,
} from '@/lib/client/queries/workflow-reporting'
import type { WorkflowRunRow, WorkflowRunEventRow } from '@/lib/server/functions/workflow-reporting'
import { AUTHORABLE_TRIGGER_MESSAGES, ACTION_MESSAGES, BLOCK_STEP_MESSAGES } from './workflow-graph'

const RUN_STATE_META: Record<string, { label: MessageDescriptor; dotClass: string }> = {
  running: {
    label: { id: 'admin.automation.runs.state.running', defaultMessage: 'Running' },
    dotClass: 'bg-primary',
  },
  waiting: {
    label: { id: 'admin.automation.runs.state.waiting', defaultMessage: 'Waiting' },
    dotClass: 'bg-warning',
  },
  done: {
    label: { id: 'admin.automation.runs.state.done', defaultMessage: 'Done' },
    dotClass: 'bg-success',
  },
  interrupted: {
    label: { id: 'admin.automation.runs.state.interrupted', defaultMessage: 'Interrupted' },
    dotClass: 'bg-muted-foreground',
  },
}

const EVENT_KIND_LABELS: Record<string, MessageDescriptor> = {
  ...WORKFLOW_SKIPS,
  'interrupted:conversation_linked': {
    id: 'admin.automation.runs.event.conversationLinked',
    defaultMessage: 'Stopped because a conversation was linked to the ticket',
  },
  'interrupted:ticket_deleted': {
    id: 'admin.automation.runs.event.ticketDeleted',
    defaultMessage: 'Stopped because the ticket was deleted',
  },
  'status_skipped:already_notified': {
    id: 'admin.automation.runs.event.alreadyNotified',
    defaultMessage: 'Skipped duplicate notifications',
  },
  'status_skipped:incident_changed': {
    id: 'admin.automation.runs.event.incidentChanged',
    defaultMessage: 'Update skipped · The incident has changed',
  },
  teammates_notified: {
    id: 'admin.automation.runs.event.notified',
    defaultMessage: 'Teammates notified',
  },
  date_reached: AUTHORABLE_TRIGGER_MESSAGES['date.reached'],
  started: { id: 'admin.automation.runs.event.started', defaultMessage: 'Started' },
  waiting: { id: 'admin.automation.runs.event.waiting', defaultMessage: 'Waiting' },
  completed: { id: 'admin.automation.runs.event.completed', defaultMessage: 'Completed' },
  cycle_stopped: {
    id: 'admin.automation.runs.event.cycleStopped',
    defaultMessage: 'Stopped before repeating a step',
  },
  interrupted: { id: 'admin.automation.runs.event.interrupted', defaultMessage: 'Interrupted' },
  'interrupted:teammate_replied': {
    id: 'admin.automation.runs.event.teammateReplied',
    defaultMessage: 'Stopped because a teammate replied',
  },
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
  swept_stale: { id: 'admin.automation.runs.event.sweptStale', defaultMessage: 'Run timed out' },
  reminder_review_required: {
    id: 'admin.automation.runs.event.reminderReviewRequired',
    defaultMessage: 'Timer on hold · Administrator review required',
  },
  reminder_stopped: {
    id: 'admin.automation.runs.event.reminderStopped',
    defaultMessage: 'Reminder stopped after review',
  },
  ordinary_timer_released: {
    id: 'admin.automation.runs.event.ordinaryTimerReleased',
    defaultMessage: 'Timer released after review',
  },
  silence_ended: {
    id: 'admin.automation.runs.event.silenceEnded',
    defaultMessage: 'Reminder stopped · Inactivity ended',
  },
  swept_rescheduled: {
    id: 'admin.automation.runs.event.sweptRescheduled',
    defaultMessage: 'Timer restored',
  },
  swept_expired: {
    id: 'admin.automation.runs.event.sweptExpired',
    defaultMessage: 'Wait expired',
  },
  swept_assistant_expired: {
    id: 'admin.automation.runs.event.sweptAssistantExpired',
    defaultMessage: 'Timed out waiting for the AI agent',
  },
  // Funnel (action.executor.ts's send_block case / event-trigger.ts's
  // tryResumeInputWait/tryResumeAssistantWait) — see workflow-reporting.ts's
  // sentRuns/engagedRuns rollup for the aggregate this timeline backs.
  block_sent: { id: 'admin.automation.runs.event.blockSent', defaultMessage: 'Message sent' },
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
    defaultMessage: 'Stopped after an error',
  },
}

const RUN_ACTION_MESSAGES: Partial<Record<string, MessageDescriptor>> = {
  ...ACTION_MESSAGES,
  send_block: { id: 'admin.automation.runs.event.sendMessage', defaultMessage: 'Send message' },
  let_assistant_answer: BLOCK_STEP_MESSAGES.let_assistant_answer,
  record_csat: { id: 'admin.automation.runs.event.saveRating', defaultMessage: 'Save rating' },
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
  const known = EVENT_KIND_LABELS[kind]
  if (known) return intl.formatMessage(known)
  if (kind.startsWith('assignment_skipped:')) {
    return intl.formatMessage({
      id: 'admin.automation.runs.event.assignmentKept',
      defaultMessage: 'Kept the current assignment',
    })
  }
  const uncertain = kind.startsWith('action_outcome_unknown:')
  const recovered = kind.startsWith('status_skipped:monitor_recovered:')
  if (recovered || uncertain || kind.startsWith('action_failed:')) {
    const actionType = kind.slice((recovered ? kind.lastIndexOf(':') : kind.indexOf(':')) + 1)
    const message = RUN_ACTION_MESSAGES[actionType]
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

function RunLabel({ run }: { run: WorkflowRunRow }) {
  const intl = useIntl()
  const meta = RUN_STATE_META[run.state]
  const start = new Date(run.startedAt)
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-1 text-start">
      <span className="flex items-center gap-2 text-[13px] font-medium">
        <span
          aria-hidden
          className={cn('size-1.5 shrink-0 rounded-full', meta?.dotClass ?? 'bg-muted-foreground')}
        />
        {meta ? intl.formatMessage(meta.label) : run.state}
      </span>
      {run.lastIssue && (
        <span className="flex items-start gap-1.5 text-xs leading-4 [overflow-wrap:anywhere]">
          <ExclamationTriangleIcon aria-hidden className="size-3.5 shrink-0 text-warning" />
          {humanizeRunEventKind(intl, run.lastIssue)}
        </span>
      )}
      <time dateTime={run.startedAt} className="ps-3.5 text-xs text-muted-foreground tabular-nums">
        {intl.formatDate(start, { month: 'short', day: 'numeric', year: 'numeric' })}
        {' · '}
        {intl.formatTime(start, { timeStyle: 'medium' })}
      </time>
    </span>
  )
}

function HistoryError({ retry }: { retry: () => void }) {
  return (
    <div className="flex flex-col items-start gap-2 p-4 text-sm">
      <p role="alert">
        <FormattedMessage
          id="admin.automation.runs.loadError"
          defaultMessage="Couldn’t load run history."
        />
      </p>
      <Button size="sm" variant="outline" onClick={retry}>
        <FormattedMessage id="automation.agent.retry" defaultMessage="Try again" />
      </Button>
    </div>
  )
}

function uncertain(kind: string) {
  return (
    kind === 'resume_failed_after_side_effects' ||
    kind === 'swept_stale' ||
    kind.startsWith('action_outcome_unknown:')
  )
}

const EVENT_ICONS: Record<string, typeof ClockIcon> = {
  started: PlayCircleIcon,
  completed: CheckCircleIcon,
  interrupted: PauseCircleIcon,
  block_sent: ChatBubbleLeftIcon,
  block_engaged: ChatBubbleLeftIcon,
  swept_rescheduled: ArrowPathIcon,
}

function TimelineRow({
  event,
  day,
  held,
}: {
  event: WorkflowRunEventRow
  day: string
  held: boolean
}) {
  const intl = useIntl()
  const issue =
    uncertain(event.kind) ||
    event.kind.startsWith('action_failed:') ||
    event.kind === 'rating_job_unavailable' ||
    (held && event.kind === 'reminder_review_required')
  const Icon = issue ? ExclamationTriangleIcon : (EVENT_ICONS[event.kind] ?? ClockIcon)
  const date = intl.formatDate(event.at)
  return (
    <li className="group relative flex min-w-0 items-start gap-2.5 py-2.5 text-[13px] [@media(max-height:480px)]:py-1">
      <span
        className="absolute start-2 top-6 h-[calc(100%-1rem)] border-s group-last:hidden [@media(max-height:480px)]:top-4.5"
        aria-hidden
      />
      <Icon
        aria-hidden
        className={cn(
          'relative mt-0.5 size-4 shrink-0 bg-background text-muted-foreground',
          issue && 'text-warning',
          event.kind === 'completed' && 'text-success'
        )}
      />
      <span className={cn('min-w-0 flex-1 [overflow-wrap:anywhere]', issue && 'font-medium')}>
        {humanizeRunEventKind(intl, event.kind, event.winnerName)}
      </span>
      <time
        dateTime={event.at}
        className="mt-0.5 text-end text-xs text-muted-foreground tabular-nums"
      >
        {date !== day && <span className="block">{date}</span>}
        {intl.formatTime(event.at, { timeStyle: 'medium' })}
      </time>
    </li>
  )
}

function Timeline({ run }: { run: WorkflowRunRow }) {
  const intl = useIntl()
  const { data: events, isLoading, isError, refetch } = useQuery(workflowRunTimelineQuery(run))
  const day = intl.formatDate(run.startedAt)
  const subject = run.conversationId ?? run.ticketId
  const mayHaveSent = run.conversationId && events?.some((e) => e.kind === 'block_sent')
  return (
    <div className="min-w-0 px-4 pb-4 sm:px-5 sm:pb-5">
      <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 bg-background pt-4 pb-3 sm:pt-5 [@media(max-height:480px)]:py-2">
        <h3 className="text-sm font-semibold">
          <FormattedMessage id="admin.automation.runs.timeline" defaultMessage="Timeline" />
        </h3>
        {subject && (
          <Link
            to="/admin/inbox"
            search={{ i: subject }}
            className={cn(
              buttonVariants({ variant: 'outline', size: 'sm' }),
              'min-w-0 max-w-full h-auto py-1.5 text-xs whitespace-normal'
            )}
          >
            {run.conversationId ? (
              <FormattedMessage
                id="admin.automation.runs.openConversation"
                defaultMessage="Open conversation"
              />
            ) : (
              <FormattedMessage
                id="admin.automation.runs.openTicket"
                defaultMessage="Open ticket"
              />
            )}
            <ArrowTopRightOnSquareIcon className="size-3.5" aria-hidden />
          </Link>
        )}
      </div>
      {isError ? (
        <HistoryError retry={() => void refetch()} />
      ) : isLoading ? (
        <Loading />
      ) : !events?.length ? (
        <p className="text-sm text-muted-foreground">
          <FormattedMessage
            id="admin.automation.runs.noEventsRecorded"
            defaultMessage="No events recorded."
          />
        </p>
      ) : (
        <>
          {events.some((e) => uncertain(e.kind)) && (
            <p className="mb-2 flex items-start gap-2 rounded-lg border border-warning/25 bg-warning/5 p-3 text-[13px] leading-5">
              <ExclamationTriangleIcon
                aria-hidden
                className="mt-0.5 size-4 shrink-0 text-warning"
              />
              {mayHaveSent ? (
                <FormattedMessage
                  id="admin.automation.runs.reviewConversation"
                  defaultMessage="A message may already have been sent. Check the conversation before replying."
                />
              ) : (
                <FormattedMessage
                  id="admin.automation.runs.reviewActions"
                  defaultMessage="Check which steps already ran before repeating them."
                />
              )}
            </p>
          )}
          <ol>
            {events.map((event, i) => (
              <TimelineRow
                key={i}
                event={event}
                day={day}
                held={run.lastIssue === 'reminder_review_required'}
              />
            ))}
          </ol>
        </>
      )}
    </div>
  )
}

function Loading() {
  return (
    <p role="status" className="text-sm text-muted-foreground">
      <FormattedMessage id="admin.automation.runs.loading" defaultMessage="Loading…" />
    </p>
  )
}

const ROW =
  'flex w-full min-w-0 items-center gap-2 rounded-lg px-3 py-2.5 hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60'

function RunHistory({ workflowId }: { workflowId: string }) {
  const intl = useIntl()
  const compact = useMediaQuery('(max-width: 639px)')
  const panelId = useId()
  const [showIssues, setShowIssues] = useState(false)
  // Undefined follows the most recent run. Null collapses the phone view.
  const [choice, setChoice] = useState<string | null>()
  const { data: runs, isLoading, isError, refetch } = useQuery(workflowRunsQuery(workflowId))

  if (isError) return <HistoryError retry={() => void refetch()} />
  if (isLoading)
    return (
      <div className="p-4">
        <Loading />
      </div>
    )
  if (!runs?.length)
    return (
      <EmptyState
        icon={ClockIcon}
        title={intl.formatMessage({
          id: 'admin.automation.runs.noRunsYet',
          defaultMessage: 'No runs yet',
        })}
        description={intl.formatMessage({
          id: 'admin.automation.runs.noRunsDescription',
          defaultMessage: 'The steps will appear here when this workflow runs.',
        })}
      />
    )

  const issues = runs.filter((run) => run.lastIssue)
  const filtered = showIssues && issues.length > 0
  // Changing the filter selects the first run. Reset only the scroller so
  // the selected row is visible and the filter button keeps keyboard focus.
  const listKey = filtered ? 'issues' : 'all'
  const visible = filtered ? issues : runs
  const selected = visible.find((run) => run.id === choice) ?? visible[0]!
  const recent = intl.formatMessage({
    id: 'admin.automation.runs.recent',
    defaultMessage: 'Recent runs',
  })
  const header = (
    <div className="flex min-h-14 shrink-0 flex-wrap items-center justify-between gap-1 border-b px-4 py-2">
      <h3 className="text-[13px] font-semibold">{recent}</h3>
      {issues.length > 0 && (
        <button
          type="button"
          aria-pressed={filtered}
          className="inline-flex min-h-8 items-center gap-1.5 rounded-md border bg-background px-2 text-xs font-medium hover:bg-muted aria-pressed:border-foreground aria-pressed:bg-foreground aria-pressed:text-background focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          onClick={() => {
            setShowIssues(!filtered)
            setChoice(undefined)
          }}
        >
          <FormattedMessage id="admin.automation.runs.issues" defaultMessage="Issues" />
          <span className="rounded bg-muted px-1.5 text-xs text-foreground tabular-nums">
            {intl.formatNumber(issues.length)}/{intl.formatNumber(runs.length)}
          </span>
        </button>
      )}
    </div>
  )

  if (compact) {
    return (
      <>
        {header}
        <div key={listKey} className="min-h-0 flex-1 divide-y overflow-y-auto">
          {visible.map((run) => {
            const expanded = run.id === selected.id && choice !== null
            return (
              <div key={run.id}>
                <button
                  type="button"
                  aria-expanded={expanded}
                  aria-controls={expanded ? panelId : undefined}
                  className={cn(
                    ROW,
                    'rounded-none px-4 focus-visible:ring-inset aria-expanded:bg-muted/60'
                  )}
                  onClick={(e) => {
                    setChoice(expanded ? null : run.id)
                    if (!expanded) {
                      const button = e.currentTarget
                      requestAnimationFrame(() => button.scrollIntoView({ block: 'start' }))
                    }
                  }}
                >
                  <RunLabel run={run} />
                  <ChevronDownIcon
                    aria-hidden
                    className={cn(
                      'size-4 shrink-0 text-muted-foreground',
                      expanded && 'rotate-180'
                    )}
                  />
                </button>
                {expanded && (
                  <div id={panelId}>
                    <Timeline run={run} />
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </>
    )
  }

  return (
    <Tabs.Root
      className="grid min-h-0 flex-1 grid-cols-[16rem_minmax(0,1fr)]"
      orientation="vertical"
      value={selected.id}
      onValueChange={(id) => setChoice(String(id))}
    >
      <div className="flex min-h-0 flex-col border-e">
        {header}
        <Tabs.List
          key={listKey}
          aria-label={recent}
          activateOnFocus
          className="min-h-0 flex-1 space-y-0.5 overflow-y-auto p-2"
        >
          {visible.map((run) => (
            <Tabs.Tab key={run.id} value={run.id} className={cn(ROW, 'data-active:bg-muted')}>
              <RunLabel run={run} />
            </Tabs.Tab>
          ))}
        </Tabs.List>
      </div>
      <Tabs.Panel value={selected.id} key={selected.id} className="min-h-0 overflow-y-auto">
        <Timeline run={selected} />
      </Tabs.Panel>
    </Tabs.Root>
  )
}

export function WorkflowRunsSheet({
  workflowId,
  workflowName,
  open,
  onOpenChange,
}: {
  workflowId: string | null
  workflowName: string
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full gap-0 p-0 sm:max-w-[46rem]">
        <SheetHeader className="gap-1 border-b pe-12">
          <SheetTitle>
            <FormattedMessage id="admin.automation.runs.runHistory" defaultMessage="Run history" />
          </SheetTitle>
          <p className="truncate text-[13px] text-muted-foreground" dir="auto" title={workflowName}>
            {workflowName}
          </p>
        </SheetHeader>
        {open && workflowId && <RunHistory key={workflowId} workflowId={workflowId} />}
      </SheetContent>
    </Sheet>
  )
}
