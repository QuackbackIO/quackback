// @vitest-environment happy-dom
/**
 * The per-run drill-down sheet (support platform §4.6/§7 follow-up):
 * workflow_run_events had no UI before this — a failing workflow was
 * invisible beyond the manager list's aggregate 7d counts. Covers the runs
 * list, issue filtering, the conversation link and the selected run's event
 * timeline (including a humanized action_failed:<type> kind), and the empty
 * state for a workflow with no runs.
 */
import { createIntl } from 'react-intl'
import type { WorkflowAction } from '@/lib/server/domains/workflows/action.executor'
import { renderInEnglish } from '@/test/english-intl'
import { describe, it, expect, afterEach, vi } from 'vitest'
import type { ReactElement } from 'react'
import { screen, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { workflowRunsQuery } from '@/lib/client/queries/workflow-reporting'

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
  compact: false,
  workflowRunsFn: vi.fn(),
  workflowRunTimelineFn: vi.fn(),
}))

vi.mock('@/lib/client/hooks/use-media-query', () => ({
  useMediaQuery: () => hoisted.compact,
}))

vi.mock('@/lib/server/functions/workflow-reporting', () => ({
  workflowRunsFn: hoisted.workflowRunsFn,
  workflowRunTimelineFn: hoisted.workflowRunTimelineFn,
}))

import { ACTION_LABELS } from '../workflow-graph'
import { WorkflowRunsSheet, humanizeRunEventKind } from '../workflow-runs-sheet'

const ENGLISH = createIntl({ locale: 'en', messages: {} })

afterEach(() => {
  hoisted.compact = false
  cleanup()
})

function showHistory(client?: QueryClient) {
  return renderWithClient(
    <WorkflowRunsSheet
      workflowId="workflow_1"
      workflowName="Route VIPs"
      open
      onOpenChange={() => {}}
    />,
    client
  )
}

function renderWithClient(
  ui: ReactElement,
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
) {
  return renderInEnglish(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>)
}

const RUNS = [
  {
    id: 'workflow_run_2',
    state: 'waiting',
    startedAt: '2026-01-05T12:00:00.000Z',
    endedAt: null,
    conversationId: null,
    lastIssue: null,
  },
  {
    id: 'workflow_run_1',
    state: 'done',
    startedAt: '2026-01-05T10:00:00.000Z',
    endedAt: '2026-01-05T10:05:00.000Z',
    conversationId: 'conversation_1',
    lastIssue: null,
  },
]

const TIMELINE_1 = [
  { kind: 'started', at: '2026-01-05T10:00:00.000Z' },
  { kind: 'action_failed:add_note', at: '2026-01-05T10:00:05.000Z' },
  { kind: 'completed', at: '2026-01-05T10:00:10.000Z' },
]

describe('humanizeRunEventKind', () => {
  it.each([
    ['ticket_skipped:no_ticket', 'Skipped: this conversation has no ticket'],
    ['ticket_skipped:wrong_type', 'Different ticket type'],
    ['field_skipped:empty', 'Source field is empty'],
    ['date_reached', 'Date reached'],
    ['assignment_skipped:missing_agent', 'Skipped: this teammate is no longer here'],
    ['assignment_skipped:missing_team', 'Skipped: this team no longer exists'],
    ['status_skipped:already_posted', 'Skipped: this update was already posted'],
  ])('explains %s', (kind, text) => {
    expect(humanizeRunEventKind(ENGLISH, kind)).toBe(text)
  })

  it('maps the static run-event kinds to display labels', () => {
    expect(humanizeRunEventKind(ENGLISH, 'started')).toBe('Started')
    expect(humanizeRunEventKind(ENGLISH, 'waiting')).toBe('Waiting')
    expect(humanizeRunEventKind(ENGLISH, 'completed')).toBe('Completed')
    expect(humanizeRunEventKind(ENGLISH, 'cycle_stopped')).toBe('Stopped before repeating a step')
    expect(humanizeRunEventKind(ENGLISH, 'interrupted')).toBe('Interrupted')
    expect(humanizeRunEventKind(ENGLISH, 'interrupted:teammate_replied')).toBe(
      'Stopped because a teammate replied'
    )
    expect(humanizeRunEventKind(ENGLISH, 'rating_superseded')).toBe(
      'Follow-up stopped · Rating or conversation changed'
    )
    expect(humanizeRunEventKind(ENGLISH, 'rating_after_deadline')).toBe(
      'Rating saved after the deadline · Follow-up skipped'
    )
    expect(humanizeRunEventKind(ENGLISH, 'rating_job_unavailable')).toBe(
      'Rating saved · Follow-up job unavailable'
    )
    expect(humanizeRunEventKind(ENGLISH, 'swept_stale')).toBe('Run timed out')
    expect(humanizeRunEventKind(ENGLISH, 'swept_rescheduled')).toBe('Timer restored')
    expect(humanizeRunEventKind(ENGLISH, 'swept_expired')).toBe('Wait expired')
    expect(humanizeRunEventKind(ENGLISH, 'swept_assistant_expired')).toBe(
      'Timed out waiting for the AI agent'
    )
    expect(humanizeRunEventKind(ENGLISH, 'block_sent')).toBe('Message sent')
    expect(humanizeRunEventKind(ENGLISH, 'block_engaged')).toBe('Customer engaged')
    expect(humanizeRunEventKind(ENGLISH, 'resume_failed_after_side_effects')).toBe(
      'Stopped after an error'
    )
  })

  it('explains why a later incident change stopped an update', () => {
    expect(humanizeRunEventKind(ENGLISH, 'status_skipped:incident_changed')).toBe(
      'Update skipped · The incident has changed'
    )
  })

  it('only describes duplicates as skipped when notification recipients overlap', () => {
    expect(humanizeRunEventKind(ENGLISH, 'status_skipped:already_notified')).toBe(
      'Skipped duplicate notifications'
    )
  })

  it('describes reminder holds and their outcomes', () => {
    expect(humanizeRunEventKind(ENGLISH, 'reminder_review_required')).toBe(
      'Timer on hold · Administrator review required'
    )
    expect(humanizeRunEventKind(ENGLISH, 'reminder_stopped')).toBe('Reminder stopped after review')
    expect(humanizeRunEventKind(ENGLISH, 'ordinary_timer_released')).toBe(
      'Timer released after review'
    )
    expect(humanizeRunEventKind(ENGLISH, 'silence_ended')).toBe(
      'Reminder stopped · Inactivity ended'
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

  const actionLabels = {
    ...ACTION_LABELS,
    send_block: 'Send message',
    let_assistant_answer: 'Let the AI agent answer',
    record_csat: 'Save rating',
  } satisfies Record<WorkflowAction['type'], string>

  it.each(Object.entries(actionLabels))('names the failed action %s', (type, label) => {
    expect(label).not.toBe(type)
    expect(humanizeRunEventKind(ENGLISH, `action_failed:${type}`)).toBe(`Action failed: ${label}`)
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

  it('only shows the link for the selected run, outside the selection button', async () => {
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
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('tab', { name: /Done/ }))
    const links = screen.getAllByRole('link', { name: /Open conversation/ })
    expect(links).toHaveLength(1)
    expect(links[0].closest('button')).toBeNull()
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

  it.each([
    ['action_outcome_unknown:send_webhook', true],
    ['rating_job_unavailable', true],
    ['status_skipped:already_notified', false],
    ['reminder_review_required', true],
    ['reminder_review_required', false],
  ] as const)('shows a warning for %s only while applicable (%s)', async (kind, issue) => {
    hoisted.workflowRunsFn.mockResolvedValue([{ ...RUNS[0], lastIssue: issue ? kind : null }])
    hoisted.workflowRunTimelineFn.mockResolvedValue([{ kind, at: RUNS[0].startedAt }])
    showHistory()
    const row = await screen.findByRole('listitem')
    expect(row.textContent).toContain(humanizeRunEventKind(ENGLISH, kind))
    expect(row.querySelector('svg')?.classList.contains('text-warning')).toBe(issue)
  })

  it.each([
    ['state', { state: 'done' }, 'completed', 'Completed'],
    [
      'lastIssue',
      { lastIssue: 'action_outcome_unknown:send_webhook' },
      'action_outcome_unknown:send_webhook',
      'Check which steps already ran before repeating them.',
    ],
  ] as const)('refreshes a cached timeline when only %s changes', async (_, change, kind, text) => {
    const client = new QueryClient()
    const started = { kind: 'started', at: RUNS[0].startedAt }
    hoisted.workflowRunsFn
      .mockResolvedValueOnce([RUNS[0]])
      .mockResolvedValue([{ ...RUNS[0], ...change }])
    hoisted.workflowRunTimelineFn
      .mockResolvedValueOnce([started])
      .mockResolvedValue([started, { kind, at: '2026-01-05T12:00:25.000Z' }])
    const sheet = showHistory(client)
    await screen.findByText('Started')
    sheet.unmount()

    // The list was loaded first and expires while the timeline is still fresh.
    await client.invalidateQueries({ queryKey: workflowRunsQuery('workflow_1').queryKey })
    showHistory(client)
    expect(await screen.findByText(text)).toBeInTheDocument()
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

  it('filters recent runs by recorded problems and shows the reason on a completed run', async () => {
    const user = userEvent.setup()
    hoisted.workflowRunsFn.mockResolvedValue([
      RUNS[0],
      { ...RUNS[1], lastIssue: 'action_failed:add_note' },
    ])
    hoisted.workflowRunTimelineFn.mockImplementation(
      async ({ data }: { data: { runId: string } }) =>
        data.runId === 'workflow_run_1' ? TIMELINE_1 : []
    )
    showHistory()
    const toggle = await screen.findByRole('button', { name: /Issues.*1.*2/ })
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    expect(
      screen.getByRole('tab', { name: /Done.*Action failed: Add internal note/ })
    ).toBeInTheDocument()
    expect(hoisted.workflowRunTimelineFn).toHaveBeenCalledTimes(1)
    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getAllByRole('tab')).toHaveLength(1)
    expect(screen.getByRole('tab', { name: /Done/ })).toHaveAttribute('aria-selected', 'true')
    expect(await screen.findByText('Completed')).toBeInTheDocument()
    expect(screen.queryByText(/before repeating them/)).not.toBeInTheDocument()
    await user.click(toggle)
    expect(screen.getAllByRole('tab')).toHaveLength(2)
    expect(screen.getByRole('tab', { name: /Waiting/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })

  it('links a run without a conversation to its ticket and says why it skipped or stopped', async () => {
    hoisted.workflowRunsFn.mockResolvedValue([
      { ...RUNS[0], state: 'interrupted', conversationId: null, ticketId: 'ticket_1' },
    ])
    hoisted.workflowRunTimelineFn.mockResolvedValue(
      ['ticket_skipped:no_conversation', 'interrupted:conversation_linked'].map((kind) => ({
        kind,
        at: RUNS[0].startedAt,
      }))
    )
    showHistory()
    expect(await screen.findByText('Skipped: this ticket has no conversation')).toBeInTheDocument()
    expect(
      screen.getByText('Stopped because a conversation was linked to the ticket')
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Open ticket' })).toHaveAttribute(
      'href',
      '/admin/inbox?i=ticket_1'
    )
  })

  it('warns before another reply when a sent message precedes an uncertain stop', async () => {
    hoisted.workflowRunsFn.mockResolvedValue([
      { ...RUNS[1], state: 'interrupted', lastIssue: 'resume_failed_after_side_effects' },
      { ...RUNS[0], state: 'interrupted' },
    ])
    hoisted.workflowRunTimelineFn.mockImplementation(
      async ({ data }: { data: { runId: string } }) =>
        (data.runId === 'workflow_run_1'
          ? ['block_sent', 'resume_failed_after_side_effects']
          : ['block_sent', 'interrupted']
        ).map((kind) => ({ kind, at: RUNS[1].startedAt }))
    )
    showHistory()
    expect(await screen.findByText(/Check the conversation before replying/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Open conversation' })).toHaveAttribute(
      'href',
      '/admin/inbox?i=conversation_1'
    )
    await userEvent.setup().click(screen.getAllByRole('tab')[1])
    expect(await screen.findByText('Message sent')).toBeInTheDocument()
    expect(screen.queryByText(/before replying/)).not.toBeInTheDocument()
    expect(screen.queryByText(/before repeating them/)).not.toBeInTheDocument()
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })

  it.each([
    [null, 'block_sent'],
    ['conversation_1', 'started'],
  ])(
    'suggests checking steps when conversation %s or a send is missing (%s)',
    async (conversationId, kind) => {
      hoisted.workflowRunsFn.mockResolvedValue([
        { ...RUNS[0], conversationId, state: 'interrupted', lastIssue: 'swept_stale' },
      ])
      hoisted.workflowRunTimelineFn.mockResolvedValue([
        { kind, at: RUNS[0].startedAt },
        { kind: 'swept_stale', at: RUNS[0].startedAt },
      ])
      showHistory()
      expect(await screen.findByText(/Check which steps already ran/)).toBeInTheDocument()
      expect(screen.queryByText(/before replying/)).not.toBeInTheDocument()
    }
  )

  it('retries the list and timeline separately without exposing raw server errors', async () => {
    const user = userEvent.setup()
    hoisted.workflowRunsFn.mockRejectedValueOnce(new Error('list failed')).mockResolvedValue(RUNS)
    hoisted.workflowRunTimelineFn
      .mockRejectedValueOnce(new Error('timeline failed'))
      .mockResolvedValue([])
    showHistory()
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t load run history.')
    expect(screen.queryByText('list failed')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByRole('tab', { name: /Waiting/ })
    await screen.findByRole('alert')
    expect(screen.queryByText('timeline failed')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Issues/ })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('No events recorded.')).toBeInTheDocument()
    expect(hoisted.workflowRunsFn).toHaveBeenCalledTimes(2)
    expect(hoisted.workflowRunTimelineFn).toHaveBeenCalledTimes(2)
  })

  it('keeps at most one timeline expanded next to its run on a phone', async () => {
    hoisted.compact = true
    const user = userEvent.setup()
    hoisted.workflowRunsFn.mockResolvedValue(RUNS)
    hoisted.workflowRunTimelineFn.mockResolvedValue(TIMELINE_1)
    showHistory()
    const waiting = await screen.findByRole('button', { name: /Waiting/ })
    const done = screen.getByRole('button', { name: /Done/ })
    expect(waiting).toHaveAttribute('aria-expanded', 'true')
    expect(done).toHaveAttribute('aria-expanded', 'false')
    await user.click(waiting)
    expect(screen.queryByText('Timeline')).not.toBeInTheDocument()
    await user.click(done)
    expect(waiting).toHaveAttribute('aria-expanded', 'false')
    expect(done).toHaveAttribute('aria-expanded', 'true')
    const timeline = document.getElementById(done.getAttribute('aria-controls')!)
    expect(timeline).toContainElement(await screen.findByText('Completed'))
    expect(timeline).toContainElement(screen.getByRole('link'))
  })
})
