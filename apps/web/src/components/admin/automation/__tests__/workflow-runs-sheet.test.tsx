// @vitest-environment happy-dom
/**
 * The per-run drill-down sheet (support platform §4.6/§7 follow-up):
 * workflow_run_events had no UI before this — a failing workflow was
 * invisible beyond the manager list's aggregate 7d counts. Covers the runs
 * list (state + relative time + conversation link), the selected run's event
 * timeline (including a humanized action_failed:<type> kind), and the empty
 * state for a workflow with no runs.
 */
import { createIntl } from 'react-intl'
import { renderInEnglish } from '@/test/english-intl'
import { describe, it, expect, afterEach, vi } from 'vitest'
import type { ReactElement } from 'react'
import { screen, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    to,
    search,
    children,
    ...rest
  }: {
    to: string
    search?: Record<string, unknown>
    children: React.ReactNode
    [key: string]: unknown
  }) => (
    <a
      href={`${to}?${new URLSearchParams(search as Record<string, string>).toString()}`}
      {...(rest as React.HTMLAttributes<HTMLAnchorElement>)}
    >
      {children}
    </a>
  ),
}))

const hoisted = vi.hoisted(() => ({
  workflowRunsFn: vi.fn(),
  workflowRunTimelineFn: vi.fn(),
}))

vi.mock('@/lib/server/functions/workflow-reporting', () => ({
  workflowRunsFn: hoisted.workflowRunsFn,
  workflowRunTimelineFn: hoisted.workflowRunTimelineFn,
}))

import { WorkflowRunsSheet, humanizeRunEventKind } from '../workflow-runs-sheet'

const ENGLISH = createIntl({ locale: 'en', messages: {} })

afterEach(cleanup)

function renderWithClient(ui: ReactElement) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return renderInEnglish(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>)
}

const RUNS = [
  {
    id: 'workflow_run_2',
    state: 'waiting',
    startedAt: '2026-01-05T12:00:00.000Z',
    endedAt: null,
    conversationId: null,
  },
  {
    id: 'workflow_run_1',
    state: 'done',
    startedAt: '2026-01-05T10:00:00.000Z',
    endedAt: '2026-01-05T10:05:00.000Z',
    conversationId: 'conversation_1',
  },
]

const TIMELINE_1 = [
  { kind: 'started', at: '2026-01-05T10:00:00.000Z' },
  { kind: 'action_failed:add_note', at: '2026-01-05T10:00:05.000Z' },
  { kind: 'completed', at: '2026-01-05T10:00:10.000Z' },
]

describe('humanizeRunEventKind', () => {
  it('maps the static run-event kinds to display labels', () => {
    expect(humanizeRunEventKind(ENGLISH, 'started')).toBe('Started')
    expect(humanizeRunEventKind(ENGLISH, 'waiting')).toBe('Waiting')
    expect(humanizeRunEventKind(ENGLISH, 'completed')).toBe('Completed')
    expect(humanizeRunEventKind(ENGLISH, 'cycle_stopped')).toBe('Stopped before repeating a step')
    expect(humanizeRunEventKind(ENGLISH, 'interrupted')).toBe('Interrupted')
    expect(humanizeRunEventKind(ENGLISH, 'swept_stale')).toBe('Swept (stale)')
    expect(humanizeRunEventKind(ENGLISH, 'swept_rescheduled')).toBe('Swept (rescheduled)')
    expect(humanizeRunEventKind(ENGLISH, 'swept_expired')).toBe('Expired (customer never answered)')
    expect(humanizeRunEventKind(ENGLISH, 'rating_superseded')).toBe(
      'Follow-up stopped · Rating or conversation changed'
    )
    expect(humanizeRunEventKind(ENGLISH, 'rating_after_deadline')).toBe(
      'Rating saved after the deadline · Follow-up skipped'
    )
    expect(humanizeRunEventKind(ENGLISH, 'rating_job_unavailable')).toBe(
      'Rating saved · Follow-up job unavailable'
    )
    expect(humanizeRunEventKind(ENGLISH, 'block_sent')).toBe('Block sent')
    expect(humanizeRunEventKind(ENGLISH, 'block_engaged')).toBe('Customer engaged')
    expect(humanizeRunEventKind(ENGLISH, 'resume_failed_after_side_effects')).toBe(
      'Stopped (error after side effects)'
    )
  })

  it('names the skipped alert and the recovery that made it stale', () => {
    expect(humanizeRunEventKind(ENGLISH, 'status_skipped:monitor_recovered:notify_team')).toBe(
      'Notify teammates · Skipped · Monitor recovered'
    )
    expect(humanizeRunEventKind(ENGLISH, 'status_skipped:monitor_recovered:post_to_chat')).toBe(
      'Post to a chat channel · Skipped · Monitor recovered'
    )
  })

  it('names the winning rule and keeps missing references readable', () => {
    const skip = 'assignment_skipped:priority:workflow_x'
    expect(humanizeRunEventKind(ENGLISH, skip, 'Route invoices')).toBe(
      'Assignment skipped · Route invoices took priority'
    )
    expect(humanizeRunEventKind(ENGLISH, skip)).toBe('Kept the current assignment')
    expect(humanizeRunEventKind(ENGLISH, 'handoff_skipped:closed:message')).toBe(
      'Message · Skipped · Conversation closed'
    )
    expect(humanizeRunEventKind(ENGLISH, 'handoff_skipped:closed:reply_buttons')).toBe(
      'Reply buttons · Skipped · Conversation closed'
    )
    expect(humanizeRunEventKind(ENGLISH, 'handoff_skipped:closed:show_reply_time')).toBe(
      'Show expected reply time · Skipped · Conversation closed'
    )
    expect(humanizeRunEventKind(ENGLISH, 'handoff_skipped:closed:send_ticket_form')).toBe(
      'Send ticket form · Skipped · Conversation closed'
    )
    expect(humanizeRunEventKind(ENGLISH, 'handoff_skipped:closed:collect_data')).toBe(
      'Collect data · Skipped · Conversation closed'
    )
    expect(humanizeRunEventKind(ENGLISH, 'handoff_skipped:closed:collect_reply')).toBe(
      'Collect customer reply · Skipped · Conversation closed'
    )
    expect(humanizeRunEventKind(ENGLISH, 'handoff_skipped:closed:snooze')).toBe(
      'Snooze · Skipped · Conversation closed'
    )
    expect(humanizeRunEventKind(ENGLISH, 'sla_skipped:closed')).toBe(
      'SLA skipped · Conversation closed'
    )
    expect(humanizeRunEventKind(ENGLISH, 'assignment_skipped:closed')).toBe(
      'Assignment skipped · Conversation closed'
    )
    expect(humanizeRunEventKind(ENGLISH, 'assignment_skipped:newer')).toBe(
      'Kept the current assignment'
    )
  })

  it("humanizes an action_failed:<type> kind using the action's display label", () => {
    expect(humanizeRunEventKind(ENGLISH, 'action_failed:add_note')).toBe(
      'Action failed: Add internal note'
    )
    expect(humanizeRunEventKind(ENGLISH, 'action_failed:close')).toBe(
      'Action failed: Close conversation'
    )
  })

  it('distinguishes an unconfirmed request from a known failure', () => {
    expect(humanizeRunEventKind(ENGLISH, 'action_outcome_unknown:send_webhook')).toBe(
      'Send webhook · Outcome unknown'
    )
  })

  it('falls back to the raw type for an unknown action_failed:<type>', () => {
    expect(humanizeRunEventKind(ENGLISH, 'action_failed:some_removed_action')).toBe(
      'Action failed: some_removed_action'
    )
  })

  it('round-trips an unrecognized kind verbatim rather than rendering blank', () => {
    expect(humanizeRunEventKind(ENGLISH, 'some_future_kind')).toBe('some_future_kind')
  })
})

describe('WorkflowRunsSheet', () => {
  it('does not fetch while closed', () => {
    renderWithClient(
      <WorkflowRunsSheet
        workflowId="workflow_1"
        workflowName="Route VIPs"
        open={false}
        onOpenChange={() => {}}
      />
    )
    expect(hoisted.workflowRunsFn).not.toHaveBeenCalled()
  })

  it('shows the empty state for a workflow with no runs', async () => {
    hoisted.workflowRunsFn.mockResolvedValue([])
    renderWithClient(
      <WorkflowRunsSheet
        workflowId="workflow_1"
        workflowName="Route VIPs"
        open
        onOpenChange={() => {}}
      />
    )
    expect(await screen.findByText('No runs yet')).toBeInTheDocument()
    expect(hoisted.workflowRunTimelineFn).not.toHaveBeenCalled()
  })

  it('lists runs newest-first with a state badge and a conversation link only when one exists', async () => {
    hoisted.workflowRunsFn.mockResolvedValue(RUNS)
    hoisted.workflowRunTimelineFn.mockResolvedValue(TIMELINE_1)
    renderWithClient(
      <WorkflowRunsSheet
        workflowId="workflow_1"
        workflowName="Route VIPs"
        open
        onOpenChange={() => {}}
      />
    )
    expect(await screen.findByText('Waiting')).toBeInTheDocument()
    expect(screen.getByText('Done')).toBeInTheDocument()
    // Only the run with a conversationId gets a conversation link.
    const links = screen.getAllByRole('link', { name: /Open conversation/ })
    expect(links).toHaveLength(1)
    expect(links[0]).toHaveAttribute('href', expect.stringContaining('i=conversation_1'))
  })

  it("defaults the timeline to the most recent run's events", async () => {
    hoisted.workflowRunsFn.mockResolvedValue(RUNS)
    hoisted.workflowRunTimelineFn.mockResolvedValue([])
    renderWithClient(
      <WorkflowRunsSheet
        workflowId="workflow_1"
        workflowName="Route VIPs"
        open
        onOpenChange={() => {}}
      />
    )
    await screen.findByText('Waiting')
    // The timeline query fires after the runs list renders and the default
    // (most-recent) run is selected — wait for it rather than asserting
    // synchronously. (Under Vitest 5 `clearMocks` defaults to true, so mock
    // history from earlier tests no longer masks the async gap here.)
    await vi.waitFor(() =>
      expect(hoisted.workflowRunTimelineFn).toHaveBeenCalledWith({
        data: { runId: 'workflow_run_2' },
      })
    )
  })

  it("renders the selected run's timeline, humanizing an action_failed:<type> kind", async () => {
    hoisted.workflowRunsFn.mockResolvedValue(RUNS)
    hoisted.workflowRunTimelineFn.mockResolvedValue(TIMELINE_1)
    renderWithClient(
      <WorkflowRunsSheet
        workflowId="workflow_1"
        workflowName="Route VIPs"
        open
        onOpenChange={() => {}}
      />
    )
    expect(await screen.findByText('Started')).toBeInTheDocument()
    expect(screen.getByText('Action failed: Add internal note')).toBeInTheDocument()
    expect(screen.getByText('Completed')).toBeInTheDocument()
  })

  it('switches the timeline when a different run row is clicked', async () => {
    const user = userEvent.setup()
    hoisted.workflowRunsFn.mockResolvedValue(RUNS)
    hoisted.workflowRunTimelineFn.mockImplementation(
      async ({ data }: { data: { runId: string } }) =>
        data.runId === 'workflow_run_1'
          ? [{ kind: 'completed', at: '2026-01-05T10:00:10.000Z' }]
          : TIMELINE_1
    )
    renderWithClient(
      <WorkflowRunsSheet
        workflowId="workflow_1"
        workflowName="Route VIPs"
        open
        onOpenChange={() => {}}
      />
    )
    await screen.findByText('Started') // the default (most-recent) run's timeline

    const doneRow = screen.getByText('Done').closest('button')
    expect(doneRow).toBeTruthy()
    await user.click(doneRow!)

    expect(await screen.findByText('Completed')).toBeInTheDocument()
    expect(screen.queryByText('Started')).not.toBeInTheDocument()
  })

  it('scopes the runs query to the given workflowId', async () => {
    hoisted.workflowRunsFn.mockResolvedValue([])
    renderWithClient(
      <WorkflowRunsSheet
        workflowId="workflow_42"
        workflowName="Route VIPs"
        open
        onOpenChange={() => {}}
      />
    )
    await screen.findByText('No runs yet')
    expect(hoisted.workflowRunsFn).toHaveBeenCalledWith({ data: { workflowId: 'workflow_42' } })
  })
})
