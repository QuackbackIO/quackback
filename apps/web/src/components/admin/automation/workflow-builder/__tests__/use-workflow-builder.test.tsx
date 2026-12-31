// @vitest-environment happy-dom
/**
 * Coverage for the CF1 fix: a stored row can carry a legacy/unknown
 * triggerType (the manager UI's "Other" bucket explicitly anticipates these)
 * or a malformed frequencyCap (any non-UI writer). Before this fix, save()
 * always sent both fields back verbatim, so the server's closed-enum /
 * discriminated-union validation rejected EVERY save on such a row, even a
 * plain rename. Two things are covered: save() only sends triggerType /
 * triggerSettings when they actually differ from the loaded row (the
 * dirty-gate), and a bogus stored frequencyCap is sanitized to "No limit" on
 * load instead of being carried forward uneditable.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, renderHook, waitFor } from '@testing-library/react'
import { Toaster } from 'sonner'
import { EnglishIntl } from '@/test/english-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import type { WorkflowDTO } from '@/lib/server/functions/workflows'
import { useWorkflowBuilder } from '../use-workflow-builder'
import { createId } from '@quackback/ids'
import { SamplePanel } from '../sample-panel'
import { WorkflowEntitiesProvider } from '../entities'

// useWorkflowBuilder pulls entity labels from WorkflowEntitiesProvider, which
// otherwise fires real queries — keep those trivial, same as step-list.test.tsx.
vi.mock('@/lib/client/hooks/use-team-members', () => ({
  useAdminTeamMembers: () => ({ data: [] }),
}))
let refreshing = false
vi.mock('@/lib/client/queries/inbox-teams', () => ({
  useInboxTeams: () => ({ data: [], isFetching: refreshing }),
}))
vi.mock('@/lib/server/functions/conversation-tags', () => ({
  fetchConversationTagsFn: vi.fn(async () => []),
}))
vi.mock('@/lib/server/functions/sla', () => ({
  listSlaPolicyOptionsFn: vi.fn(async () => []),
}))
vi.mock('@/lib/client/queries/conversation-attributes', () => ({
  conversationAttributeQueries: {
    registry: () => ({ queryKey: ['test', 'attributes'], queryFn: async () => [] }),
  },
}))

const recipients = vi.fn<() => Promise<{ address: string }[]>>()
vi.mock('@/lib/client/queries/channel-accounts', () => ({
  workflowRecipientsQuery: () => ({ queryKey: ['test', 'recipients'], queryFn: recipients }),
}))

const mutate = vi.fn()
const status = vi.fn()
vi.mock('@/lib/client/mutations/workflows', () => ({
  useUpdateWorkflow: () => ({ mutate, isPending: false }),
  useSetWorkflowStatus: () => ({ mutate: status, isPending: false }),
}))

afterEach(() => {
  cleanup()
  refreshing = false
  mutate.mockClear()
  status.mockClear()
  vi.useRealTimers()
})

function fixtureWorkflow(overrides: Partial<WorkflowDTO> = {}): WorkflowDTO {
  return {
    id: 'wf_1',
    name: 'Reassign VIPs',
    class: 'customer_facing',
    status: 'draft',
    sortOrder: 0,
    triggerType: 'conversation.created',
    triggerSettings: { channels: ['email'] },
    graph: { nodes: [], edges: [] },
    createdBy: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    deletedAt: null,
    ...overrides,
  }
}

function renderBuilder(workflow: WorkflowDTO) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <EnglishIntl>
      <QueryClientProvider client={queryClient}>
        <WorkflowEntitiesProvider>{children}</WorkflowEntitiesProvider>
      </QueryClientProvider>
    </EnglishIntl>
  )
  return renderHook(() => useWorkflowBuilder(workflow), { wrapper })
}

it('allows a paused workflow with an unfinished team assignment to resume', () => {
  const workflow = fixtureWorkflow({
    status: 'paused',
    graph: {
      nodes: [
        { id: 'start', type: 'trigger' },
        { id: 'step', type: 'action', action: { type: 'assign_team', teamId: 'needs-setup-team' } },
      ],
      edges: [{ from: 'start', to: 'step' }],
    },
  })
  const { result } = renderBuilder(workflow)
  expect(result.current.issues.count).toBe(1)
  expect(result.current.canGoLive).toBe(true)
  const draft = renderBuilder({ ...workflow, status: 'draft' })
  expect(draft.result.current.canGoLive).toBe(false)
})

it('shows the missing dropdown after a successful resume in the editor', async () => {
  const workflow = fixtureWorkflow({
    status: 'paused',
    graph: {
      nodes: [
        { id: 'start', type: 'trigger' },
        {
          id: 'gate',
          type: 'condition',
          condition: { field: 'conversation.attr.urgency', op: 'eq', value: '' },
        },
        { id: 'end', type: 'action', action: { type: 'close' } },
      ],
      edges: [
        { from: 'start', to: 'gate' },
        { from: 'gate', to: 'end' },
      ],
    },
  })
  const { result } = renderBuilder(workflow)
  const view = render(<Toaster />)
  const message = 'Choose an option for Urgency or use “is empty”.'
  status.mockImplementationOnce((_input, callbacks) =>
    callbacks.onSuccess({
      ...workflow,
      status: 'live',
      resumeWarning: { code: 'WORKFLOW_OPTION_REQUIRED', message, values: { field: 'Urgency' } },
    })
  )
  act(() => result.current.setLive())
  expect(result.current.status).toBe('live')
  expect(await view.findByText(message)).toBeInTheDocument()
  fireEvent.click(view.getByRole('button', { name: 'Finish setup' }))
  expect(result.current.selection).toMatchObject({ kind: 'node', id: 'gate' })
})

describe('save(): dirty-gates triggerType / triggerSettings', () => {
  it('omits both fields when neither was touched (only a rename happened)', () => {
    const workflow = fixtureWorkflow({
      triggerType: 'legacy.retired_event', // not in TRIGGER_TYPES — the "Other" bucket case
      triggerSettings: { channels: ['email'], frequencyCap: { type: 'once' } },
    })
    const { result } = renderBuilder(workflow)

    act(() => result.current.changeName('Reassign VIPs (renamed)'))
    act(() => result.current.save())

    expect(mutate).toHaveBeenCalledTimes(1)
    const payload = mutate.mock.calls[0]![0]
    expect(payload.name).toBe('Reassign VIPs (renamed)')
    expect(payload).not.toHaveProperty('triggerType')
    expect(payload).not.toHaveProperty('triggerSettings')
  })

  it('includes triggerType when it was actually changed', () => {
    const { result } = renderBuilder(fixtureWorkflow())

    act(() => result.current.changeTriggerType('message.created'))
    act(() => result.current.save())

    const payload = mutate.mock.calls[0]![0]
    expect(payload.triggerType).toBe('message.created')
    expect(payload).not.toHaveProperty('triggerSettings')
  })

  it('round-trips the conversation.attribute_changed trigger type through the builder', () => {
    const { result } = renderBuilder(fixtureWorkflow())

    act(() => result.current.changeTriggerType('conversation.attribute_changed'))
    expect(result.current.triggerType).toBe('conversation.attribute_changed')
    act(() => result.current.save())

    const payload = mutate.mock.calls[0]![0]
    expect(payload.triggerType).toBe('conversation.attribute_changed')
  })

  it('includes triggerSettings when its content was actually changed', () => {
    const { result } = renderBuilder(fixtureWorkflow({ triggerSettings: { channels: ['email'] } }))

    act(() =>
      result.current.changeTriggerSettings({ ...result.current.triggerSettings, channels: [] })
    )
    act(() => result.current.save())

    const payload = mutate.mock.calls[0]![0]
    expect(payload).not.toHaveProperty('triggerType')
    expect(payload.triggerSettings).toEqual({ channels: [] })
  })
})

describe('trigger settings draft: sanitizes a bogus stored frequencyCap on load', () => {
  it('a cap outside the discriminated union bounds loads as "No limit"', () => {
    const workflow = fixtureWorkflow({
      triggerSettings: { channels: [], frequencyCap: { type: 'once_per_days', days: 99999 } },
    })
    const { result } = renderBuilder(workflow)

    expect(result.current.triggerSettings.frequencyCap).toBeUndefined()
  })

  it('an unrecognized cap type loads as "No limit" too', () => {
    const workflow = fixtureWorkflow({
      triggerSettings: { channels: [], frequencyCap: { type: 'sometimes' } },
    })
    const { result } = renderBuilder(workflow)

    expect(result.current.triggerSettings.frequencyCap).toBeUndefined()
  })

  it('editing settings on such a row saves a clean, valid shape', () => {
    const workflow = fixtureWorkflow({
      triggerSettings: { channels: [], frequencyCap: { type: 'once_per_days', days: 99999 } },
    })
    const { result } = renderBuilder(workflow)

    act(() =>
      result.current.changeTriggerSettings({
        ...result.current.triggerSettings,
        frequencyCap: { type: 'n_total', count: 5 },
      })
    )
    act(() => result.current.save())

    const payload = mutate.mock.calls[0]![0]
    expect(payload.triggerSettings).toEqual({
      channels: [],
      frequencyCap: { type: 'n_total', count: 5 },
    })
  })
})

describe('editing and publishing', () => {
  const graph: WorkflowDTO['graph'] = {
    nodes: [
      { id: 'start', type: 'trigger' },
      { id: 'assign', type: 'action', action: { type: 'set_priority', priority: 'high' } },
    ],
    edges: [{ from: 'start', to: 'assign' }],
  }
  it.each([true, false])(
    'waits for connected addresses before reporting a setup issue (connected %s)',
    async (connected) => {
      const address = 'studio@folio.example'
      recipients.mockResolvedValueOnce(connected ? [{ address }] : [])
      const workflow = fixtureWorkflow({
        graph,
        triggerSettings: {
          channels: ['email'],
          audience: { field: 'conversation.inbound_address', op: 'eq', value: address },
        },
      })
      const { result } = renderBuilder(workflow)
      expect(result.current.checkingRecipients).toBe(true)
      expect(result.current.canGoLive).toBe(false)
      expect(result.current.issues.count).toBe(0)
      await waitFor(() => expect(result.current.checkingRecipients).toBe(false))
      expect(result.current.canGoLive).toBe(connected)
      expect(result.current.issues.count).toBe(connected ? 0 : 1)
    }
  )

  it('only saves a valid draft once typing stops, then waits for that revision before going live', () => {
    vi.useFakeTimers()
    const draft = fixtureWorkflow({ graph })
    const { result } = renderBuilder(draft)
    act(() => result.current.changeName('Urgent'))
    act(() => vi.advanceTimersByTime(800))
    act(() => result.current.changeName('Priority'))
    act(() => vi.advanceTimersByTime(950))
    expect(mutate).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(100))
    expect(mutate).toHaveBeenCalledTimes(1)
    const [patch, callbacks] = mutate.mock.calls[0]!
    expect(patch).toMatchObject({
      name: 'Priority',
      revision: { status: 'draft', updatedAt: draft.updatedAt },
    })
    act(() => result.current.changeName('New title'))
    act(() =>
      callbacks.onSuccess({ ...draft, name: 'Priority', updatedAt: '2026-01-02T00:00:00.000Z' })
    )
    expect(result.current.dirty).toBe(true)
    act(() => result.current.setLive())
    expect(mutate.mock.calls[1]![0]).toMatchObject({
      name: 'New title',
      revision: { updatedAt: '2026-01-02T00:00:00.000Z' },
    })
    expect(status).not.toHaveBeenCalled()
    act(() =>
      mutate.mock.calls[1]![1].onSuccess({
        ...draft,
        name: 'New title',
        updatedAt: '2026-01-03T00:00:00.000Z',
      })
    )
    expect(status.mock.calls[0]![0]).toMatchObject({
      status: 'live',
      revision: { status: 'draft', updatedAt: '2026-01-03T00:00:00.000Z' },
    })
  })

  it('never writes live edits until explicit publication, including after undo and redo', () => {
    vi.useFakeTimers()
    const { result } = renderBuilder(fixtureWorkflow({ status: 'live', graph }))
    act(() => result.current.changeName('New name'))
    act(() => result.current.undo())
    expect(result.current.dirty).toBe(false)
    act(() => result.current.redo())
    expect(result.current.name).toBe('New name')
    act(() => vi.advanceTimersByTime(4000))
    act(() => result.current.save())
    expect(mutate).not.toHaveBeenCalled()
    act(() => result.current.setLive())
    expect(mutate.mock.calls[0]![0]).toMatchObject({
      name: 'New name',
      revision: { status: 'live' },
    })
  })

  it('switches views without making a version and keeps an empty graph off the live path', () => {
    const { result } = renderBuilder(
      fixtureWorkflow({ graph: { nodes: [{ id: 'start', type: 'trigger' }], edges: [] } })
    )
    expect(result.current.canGoLive).toBe(false)
    act(() => result.current.setEditorMode('json'))
    expect(result.current.dirty).toBe(false)
    expect(result.current.canGoLive).toBe(false)
    act(() => result.current.setLive())
    expect(status).not.toHaveBeenCalled()
    expect(mutate).not.toHaveBeenCalled()
  })

  it('only infers class for an opted-in workflow and respects a later manual override', () => {
    const { result } = renderBuilder(
      fixtureWorkflow({ graph, triggerSettings: { automaticClass: true }, class: 'background' })
    )
    act(() =>
      result.current.changeGraphDraft({
        mode: 'visual',
        tree: {
          triggerId: 'start',
          steps: [{ id: 'reply', kind: 'message', body: { type: 'doc', content: [] } }],
        },
      })
    )
    expect(result.current.workflowClass).toBe('customer_facing')
    act(() => result.current.changeClass('background'))
    act(() => result.current.changeName('Manual'))
    expect(result.current.workflowClass).toBe('background')
  })
})

it('updates an open sample receipt when the roster confirms a missing team', () => {
  const teamId = createId('team')
  const workflow = fixtureWorkflow({
    graph: {
      nodes: [
        { id: 'start', type: 'trigger' },
        { id: 'route', type: 'action', action: { type: 'assign_team', teamId } },
      ],
      edges: [{ from: 'start', to: 'route' }],
    },
  })
  const client = new QueryClient()
  function Panel() {
    const builder = useWorkflowBuilder(workflow)
    return (
      <SamplePanel builder={builder} tree={builder.tree!} onResult={vi.fn()} onSelect={vi.fn()} />
    )
  }
  const panel = () => (
    <EnglishIntl>
      <QueryClientProvider client={client}>
        <WorkflowEntitiesProvider missingAssignmentIds={[teamId]}>
          <Panel />
        </WorkflowEntitiesProvider>
      </QueryClientProvider>
    </EnglishIntl>
  )
  refreshing = true
  const view = render(panel())
  fireEvent.click(view.getByRole('button', { name: /run test/i }))
  const receipt = view.container.querySelector('.wf-receipt')
  expect(receipt).not.toHaveTextContent('Skipped:')
  refreshing = false
  view.rerender(panel())
  expect(receipt).toHaveTextContent('Skipped: this team no longer exists')
})
