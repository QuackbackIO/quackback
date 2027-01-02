// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import { createId } from '@quackback/ids'
import { englishIntl } from '@/test/english-intl'
import { canCopyField } from '@/lib/shared/workflows/fields'
import { workflowGraphSchema } from '@/lib/server/domains/workflows/workflow.schemas'
import {
  actionSummary,
  actionTypesForTrigger,
  collectStepIssues,
  defaultAction,
  graphToTree,
  treeToGraph,
  validateGraph,
  type GraphAction,
  type WorkflowTree,
} from '../../workflow-graph'
import { buildStepNodeData } from '../step-content'
import { ActionEditor } from '../inspector/action-editor'
// Loaded on demand by the editor. Load it here, so a busy machine cannot time out.
import '@/components/ui/date-time-input'
import { initialSample, runSample, sampleContext } from '../sample'

const typeId = createId('ticket_type')
const field = 'ticket_type.' + typeId + '.day'
const selects = ['first', 'second'].map((name) => ({
  id: 'workspace.' + name,
  name,
  fieldType: 'select',
  options: [{ id: 'opt_' + crypto.randomUUID(), label: 'New' }],
}))
const due = { id: 'workspace.due', name: 'Due', fieldType: 'date', options: null }
vi.mock('../entities', () => ({
  useWorkflowEntities: () => ({
    members: [{ id: person, name: 'Alex' }],
    teams: [],
    attributes: [{ key: 'due', label: 'Due', fieldType: 'date', options: null }],
    ticketFields: [
      due,
      ...selects,
      {
        ...due,
        id: 'ticket_type.' + typeId + '.category',
        name: 'Request / Category',
        fieldType: 'select',
        options: [{ id: 'New', label: 'New' }],
        form: { type: 'select', options: ['New'], optionAliases: { Old: 'New' } },
      },
      { ...due, id: field, name: 'Request / Day' },
      { ...due, id: 'workspace.call', name: 'Call', fieldType: 'date_time' },
      { ...due, id: 'workspace.notes', name: 'Notes', fieldType: 'text' },
    ],
  }),
}))
vi.mock('@/lib/server/functions/workflows', () => ({ getWorkflowWebhookSecretFn: vi.fn() }))
afterEach(cleanup)

function Editor({ initial }: { initial: GraphAction }) {
  const [action, change] = useState(initial)
  return (
    <IntlProvider locale="en">
      <ActionEditor action={action} onChange={change} officeTimezone="Asia/Tokyo" />
      <output>{JSON.stringify(action)}</output>
    </IntlProvider>
  )
}

it('offers one Set field action and keeps old Set attribute graphs intact', () => {
  const legacy = { type: 'set_attribute', key: 'due', value: '2026-02-01' } as const
  const tree: WorkflowTree = {
    triggerId: 't',
    steps: [{ kind: 'action', id: 'a', action: legacy }],
  }
  const stored = workflowGraphSchema.parse(treeToGraph(tree))
  expect(graphToTree(stored)).toEqual({ ok: true, value: tree })
  expect(actionSummary(englishIntl, legacy)).toBe('Set due')
  render(<Editor initial={legacy} />)
  expect(screen.getByText('Set attribute')).toBeInTheDocument()
  expect(screen.getByDisplayValue('2026-02-01')).toBeInTheDocument()
  const actions = actionTypesForTrigger('ticket.created')
  expect(actions).toContain('set_field')
  expect(actions).not.toContain('set_attribute')
  expect(actionTypesForTrigger('status.monitor_down')).not.toContain('set_field')
})

it('edits a ticket date, offers only compatible sources and resets the value on clear', async () => {
  const user = userEvent.setup()
  render(<Editor initial={{ type: 'set_field', field, value: { kind: 'days', days: 3 } }} />)
  expect(screen.getByText('Set field')).toBeInTheDocument()
  expect(screen.getByText('Request / Day')).toBeInTheDocument()
  fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '5' } })
  expect(screen.getByRole('status')).toHaveTextContent('"days":5')
  await user.click(screen.getByText('days from now'))
  await user.click(await screen.findByRole('option', { name: 'Copy from field' }))
  await user.click(screen.getByText('Choose a field'))
  expect(screen.queryByRole('option', { name: 'Notes' })).toBeNull()
  await user.click(await screen.findByRole('option', { name: 'Due' }))
  expect(screen.getByRole('status')).toHaveTextContent('"kind":"copy","field":"workspace.due"')
  await user.click(screen.getByRole('combobox', { name: 'Value' }))
  await user.click(await screen.findByRole('option', { name: 'Clear' }))
  expect(screen.getByRole('status')).toHaveTextContent(
    JSON.stringify({ type: 'set_field', field, value: { kind: 'clear' } })
  )
})

it('checks setup and ticket type on the sample path and names the target', () => {
  const tree: WorkflowTree = {
    triggerId: 't',
    steps: [{ kind: 'action', id: 'a', action: defaultAction('set_field') }],
  }
  expect(collectStepIssues(tree).has('a')).toBe(true)
  const action = { type: 'set_field', field, value: { kind: 'days', days: 3 } } as const
  tree.steps = [{ kind: 'action', id: 'a', action }]
  expect(
    actionSummary(englishIntl, action, { ticketFields: new Map([[field, 'Request / Day']]) })
  ).toContain('Request / Day')
  const card = buildStepNodeData(tree.steps[0]!, {
    intl: englishIntl,
    labels: { ticketFields: new Map([[field, 'Request / Day']]) },
    stepIssues: new Map(),
    selectedId: null,
  })
  expect(card.chips?.map((chip) => chip.label)).toEqual(['Request / Day', '3 days from now'])
  expect(initialSample(tree, { channels: [] })).toHaveProperty(['ticket.type'])
  const skip = (type: string) =>
    runSample(
      tree,
      { channels: [] },
      sampleContext('conversation.created', { 'ticket.type': type }),
      collectStepIssues(tree)
    ).trace[1]?.skipReason
  expect(skip('')).toBe('ticket_skipped:no_ticket')
  expect(skip(createId('ticket_type'))).toBe('ticket_skipped:wrong_type')
  expect(skip(typeId)).toBeUndefined()
})

it('checks the same bounded field shapes in JSON and the save schema', () => {
  const valid = { type: 'set_field', field, value: { kind: 'days', days: 3650 } }
  function check(action: unknown, ok: boolean) {
    const graph = {
      nodes: [
        { id: 't', type: 'trigger' },
        { id: 'a', type: 'action', action },
      ],
      edges: [{ from: 't', to: 'a' }],
    }
    expect(validateGraph(graph).ok).toBe(ok)
    expect(workflowGraphSchema.safeParse(graph).success).toBe(ok)
  }
  check(valid, true)
  check({ ...valid, field: 'workspace.' + 'x'.repeat(101) }, false)
  for (const value of [
    { kind: 'copy', field: '' },
    { kind: 'days', days: -1 },
    { kind: 'days', days: 1.5 },
    { kind: 'days', days: 3651 },
    { kind: 'fixed', value: 'x'.repeat(4001) },
    { kind: 'fixed', value: Array(101).fill('x') },
    { kind: 'fixed', value: null },
    { kind: 'fixed', value: 'a\0b' },
    { kind: 'clear', value: 5 },
  ])
    check({ ...valid, value }, false)
})

it('shows the current option name for a saved ticket answer', () => {
  render(
    <Editor
      initial={{
        type: 'set_field',
        field: 'ticket_type.' + typeId + '.category',
        value: { kind: 'fixed', value: 'Old' },
      }}
    />
  )
  expect(screen.getByText('New')).toBeInTheDocument()
  expect(screen.getByRole('status')).toHaveTextContent('"value":"Old"')
})

it('does not offer a select copy when only the labels match', async () => {
  const user = userEvent.setup()
  render(
    <Editor initial={{ type: 'set_field', field: 'workspace.first', value: { kind: 'clear' } }} />
  )
  await user.click(screen.getByRole('combobox', { name: 'Value' }))
  expect(await screen.findByRole('option', { name: 'Clear' })).toBeInTheDocument()
  expect(screen.queryByRole('option', { name: 'Copy from field' })).toBeNull()
})

it('uses the customer default for a sample conversion unless a type or ticket is present', () => {
  const other = createId('ticket_type')
  const skip = (ticketTypeId?: string, existing = '') => {
    const tree: WorkflowTree = {
      triggerId: 't',
      steps: [
        { id: 'convert', kind: 'action', action: { type: 'convert_to_ticket', ticketTypeId } },
        {
          id: 'set',
          kind: 'action',
          action: { type: 'set_field', field, value: { kind: 'clear' } },
        },
      ],
    }
    return runSample(
      tree,
      { channels: [] },
      sampleContext('conversation.created', { 'ticket.type': existing }),
      collectStepIssues(tree),
      undefined,
      { defaultTicketTypeId: typeId }
    ).trace[2]?.skipReason
  }
  expect(skip()).toBeUndefined()
  expect(skip('')).toBeUndefined()
  expect(skip(other)).toBe('ticket_skipped:wrong_type')
  expect(skip(undefined, other)).toBe('ticket_skipped:wrong_type')
})

it.each(['select', 'multi_select'])(
  'requires at least one shared option id for %s',
  (fieldType) => {
    const source = { ...selects[0]!, fieldType }
    const target = { ...selects[1]!, fieldType }
    expect(canCopyField(source, target)).toBe(false)
    expect(
      canCopyField(source, { ...target, options: [...target.options, ...source.options] })
    ).toBe(true)
  }
)

it('keeps a copy working when the only shared option is renamed on the target', () => {
  const select = { fieldType: 'select' as const, visibleToCustomer: true }
  const source = { ...select, id: 'ticket_type.a.from', options: [{ id: 'Old' }] }
  const form = {
    key: 'to',
    label: 'To',
    type: 'select' as const,
    required: false,
    visibleToCustomer: true,
    order: 0,
    options: ['New'],
    optionAliases: { Old: 'New' },
  }
  const target = { ...select, id: 'ticket_type.a.to', options: [{ id: 'New' }], form }
  expect(canCopyField(source, target)).toBe(true)
  expect(canCopyField(source, { ...target, form: { ...form, optionAliases: {} } })).toBe(false)
})

const person = createId('principal')
it('edits a notification and validates the message and audience', async () => {
  const user = userEvent.setup()
  expect(actionTypesForTrigger('date.reached')).toContain('notify_teammates')
  expect(actionTypesForTrigger('status.monitor_down')).not.toContain('notify_teammates')
  const action = defaultAction('notify_teammates')
  render(<Editor initial={action} />)
  expect(screen.getByText('Assignee, else the team')).toBeInTheDocument()
  await user.type(screen.getByRole('textbox'), 'Due soon')
  await user.click(screen.getByText('Alex'))
  const edited = JSON.parse(screen.getByRole('status').textContent!)
  expect(edited).toMatchObject({ message: 'Due soon', assignee: true, principalIds: [person] })
  const { actionSchema } = await import('@/lib/server/domains/workflows/workflow.schemas')
  expect(actionSchema.safeParse(edited).success).toBe(true)
  for (const invalid of [
    action,
    { ...edited, message: 'x'.repeat(501) },
    { ...edited, assignee: false, principalIds: [] },
    { ...edited, principalIds: Array(26).fill(person) },
  ])
    expect(actionSchema.safeParse(invalid).success).toBe(false)
  expect(actionSummary(englishIntl, edited, { members: new Map([[person, 'Alex']]) })).toContain(
    'Alex'
  )
})

it('sets a date and time days from now at 09:00 in the office hours zone', async () => {
  const user = userEvent.setup()
  render(
    <Editor
      initial={{ type: 'set_field', field: 'workspace.call', value: { kind: 'fixed', value: '' } }}
    />
  )
  await vi.waitFor(() =>
    expect(document.querySelector('input[type="datetime-local"]')).not.toBeNull()
  )
  fireEvent.change(document.querySelector('input[type="datetime-local"]')!, {
    target: { value: '2026-01-02T15:00' },
  })
  expect(screen.getByRole('status')).toHaveTextContent(new Date('2026-01-02T15:00').toISOString())
  expect(screen.queryByText(/09:00/)).toBeNull()
  await user.click(screen.getByRole('combobox', { name: 'Value' }))
  // A day has no time to copy.
  expect(screen.queryByRole('option', { name: 'Copy from field' })).toBeNull()
  await user.click(await screen.findByRole('option', { name: 'days from now' }))
  expect(screen.getByText('09:00 · Asia/Tokyo')).toBeInTheDocument()
})
