// @vitest-environment happy-dom
/**
 * A "Date and time" field holds one moment. Everyone reads and types it on
 * their own clock, and the zone shows beside it.
 */
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createIntl, IntlProvider } from 'react-intl'
import { act, useState, type ReactElement } from 'react'
import { hydrateRoot } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import type { TicketId } from '@quackback/ids'
import { validateTicketIntakeValues, type TicketFormField } from '@/lib/shared/tickets'

const save = vi.hoisted(() => vi.fn())
vi.mock('@/lib/server/functions/conversation-attributes', async (original) => ({
  ...(await original<typeof import('@/lib/server/functions/conversation-attributes')>()),
  setTicketFieldValueFn: save,
}))

import { TicketFieldEditor } from '@/components/admin/conversation/conversation-attributes-editor'
import { AttributeValueInput } from '@/components/admin/conversation/attribute-value-input'
import { ConversationRow } from '@/components/admin/conversation/conversation-list-column'
import { TicketActivityTimeline } from '@/components/admin/inbox/ticket-activity-timeline'
import { BlockCollectField } from '@/components/shared/conversation/block-affordance'
import { formatIntakeValue } from '@/components/shared/conversation/ticket-header-card'
import DateTimeInput from '@/components/ui/date-time-input'
import { activityQueries } from '@/lib/client/queries/activity'
import { TicketFormFields } from '../ticket-form-fields'

const zone = process.env.TZ
beforeEach(() => {
  process.env.TZ = 'America/New_York'
  save.mockReset().mockResolvedValue({})
})
afterEach(() => {
  cleanup()
  if (zone === undefined) delete process.env.TZ
  else process.env.TZ = zone
})

const moment = '2026-01-02T20:00:00.000Z'
const field: TicketFormField = {
  key: 'call',
  label: 'Call',
  type: 'date_time',
  required: false,
  visibleToCustomer: true,
  order: 0,
}

function show(ui: ReactElement, client = new QueryClient()) {
  return render(
    <QueryClientProvider client={client}>
      <IntlProvider locale="en">{ui}</IntlProvider>
    </QueryClientProvider>
  )
}

function Form({ initial, onValue }: { initial?: string; onValue: (value: unknown) => void }) {
  const [value, setValue] = useState<unknown>(initial)
  return (
    <TicketFormFields
      fields={[field]}
      values={{ call: value }}
      onChange={(_, next) => {
        setValue(next)
        onValue(next)
      }}
    />
  )
}

describe('a form', () => {
  it('takes a local time, gives back the moment and shows the zone', async () => {
    const onValue = vi.fn()
    show(<Form onValue={onValue} />)
    const input = await screen.findByLabelText('Call')
    expect(input).toHaveAttribute('type', 'datetime-local')
    expect(screen.queryByText('EST')).toBeNull()
    fireEvent.change(input, { target: { value: '2026-01-02T15:00' } })
    expect(onValue).toHaveBeenLastCalledWith(moment)
    expect(input).toHaveValue('2026-01-02T15:00')
    expect(screen.getByText('EST')).toBeInTheDocument()
    fireEvent.change(input, { target: { value: '' } })
    expect(onValue).toHaveBeenLastCalledWith('')
  })

  it('keeps the text while a year is typed, and settles a skipped hour on blur', async () => {
    show(<Form onValue={vi.fn()} />)
    const input = await screen.findByLabelText('Call')
    fireEvent.change(input, { target: { value: '0002-03-08T02:30' } })
    expect(input).toHaveValue('0002-03-08T02:30')
    fireEvent.change(input, { target: { value: '2026-03-08T02:30' } })
    expect(input).toHaveValue('2026-03-08T02:30')
    fireEvent.blur(input)
    expect(input).toHaveValue('2026-03-08T03:30')
    expect(screen.getByText('EDT')).toBeInTheDocument()
  })

  it('shows one moment to two people as two local times', async () => {
    show(<Form initial={moment} onValue={vi.fn()} />)
    expect(await screen.findByLabelText('Call')).toHaveValue('2026-01-02T15:00')
    cleanup()
    process.env.TZ = 'Europe/Berlin'
    show(<Form initial={moment} onValue={vi.fn()} />)
    expect(await screen.findByLabelText('Call')).toHaveValue('2026-01-02T21:00')
  })
})

it('the macro and workflow input clears to no value', async () => {
  const onChange = vi.fn()
  show(
    <AttributeValueInput
      definition={{ fieldType: 'date_time', options: null }}
      value={moment}
      onChange={onChange}
      label="Call"
    />
  )
  const input = await screen.findByLabelText('Call')
  expect(input).toHaveValue('2026-01-02T15:00')
  fireEvent.change(input, { target: { value: '' } })
  expect(onChange).toHaveBeenLastCalledWith(null)
})

describe('a half-typed time', () => {
  const halfTyped = (input: HTMLElement, value = true) =>
    Object.defineProperty(input, 'validity', {
      configurable: true,
      value: { badInput: value },
    })

  it('is refused by a form until it is finished or cleared', async () => {
    const onValue = vi.fn()
    show(<Form onValue={onValue} />)
    const input = await screen.findByLabelText('Call')
    halfTyped(input)
    fireEvent.focus(input)
    fireEvent.blur(input)
    const sent = onValue.mock.lastCall?.[0]
    expect(validateTicketIntakeValues([field], { call: sent }).ok).toBe(false)
    halfTyped(input, false)
    fireEvent.blur(input)
    expect(onValue).toHaveBeenLastCalledWith('')
    halfTyped(input)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onValue).toHaveBeenLastCalledWith(sent)
  })

  it('does not answer a question in a chat', async () => {
    const onSubmit = vi.fn()
    show(
      <BlockCollectField
        block={
          { kind: 'collect', prompt: 'When?', fieldType: 'date_time', required: false } as never
        }
        state="pending"
        submitting={false}
        onSubmit={onSubmit}
      />
    )
    await screen.findByRole('button', { name: 'Submit' })
    const input = await vi.waitFor(() => {
      const found = document.querySelector('input')
      if (!found) throw new Error('Not loaded')
      return found
    })
    halfTyped(input)
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.blur(input)
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }))
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByText('This field is required.')).toBeInTheDocument()
  })

  it('leaves a saved macro or workflow value as it was', async () => {
    const onChange = vi.fn()
    show(
      <AttributeValueInput
        definition={{ fieldType: 'date_time', options: null }}
        value={moment}
        onChange={onChange}
        label="Call"
      />
    )
    const input = await screen.findByLabelText('Call')
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '' } })
    halfTyped(input)
    fireEvent.blur(input)
    expect(onChange).toHaveBeenLastCalledWith(moment)
    expect(input).toHaveValue('2026-01-02T15:00')
  })
})

describe('the detail panel', () => {
  const edit = (value: unknown) => {
    show(
      <TicketFieldEditor
        ticketId={'ticket_1' as TicketId}
        field={field}
        value={value}
        onChanged={() => {}}
      />
    )
    return screen.getByLabelText('Call')
  }
  const saved = () => save.mock.calls.map(([input]) => input.data.value)

  it('saves the moment once the input is left', async () => {
    const input = edit(moment)
    expect(input).toHaveValue('2026-01-02T15:00')
    expect(input).toHaveAttribute('title', expect.stringContaining('EST'))
    fireEvent.change(input, { target: { value: '2026-01-02T16:30' } })
    expect(save).not.toHaveBeenCalled()
    fireEvent.blur(input)
    await vi.waitFor(() => expect(saved()).toEqual(['2026-01-02T21:30:00.000Z']))
  })

  it('leaves the second of a repeated hour alone when nothing was typed', () => {
    const input = edit('2026-11-01T06:30:00.000Z')
    expect(input).toHaveValue('2026-11-01T01:30')
    fireEvent.focus(input)
    fireEvent.blur(input)
    expect(save).not.toHaveBeenCalled()
  })

  it('shows the time that a skipped hour was saved as', async () => {
    const input = edit('2026-03-08T07:30:00.000Z')
    expect(input).toHaveValue('2026-03-08T03:30')
    fireEvent.change(input, { target: { value: '2026-03-08T02:30' } })
    fireEvent.blur(input)
    expect(input).toHaveValue('2026-03-08T03:30')
    expect(save).not.toHaveBeenCalled()
  })
})

it('a page rendered on a server in another zone settles on the viewer clock', async () => {
  const ui = () => (
    <QueryClientProvider client={new QueryClient()}>
      <IntlProvider locale="en">
        <TicketFieldEditor
          ticketId={'ticket_1' as TicketId}
          field={field}
          value={moment}
          onChanged={() => {}}
        />
        <DateTimeInput aria-label="Form" value={moment} onChange={() => {}} />
      </IntlProvider>
    </QueryClientProvider>
  )
  process.env.TZ = 'UTC'
  const container = document.createElement('div')
  container.innerHTML = renderToString(ui())
  process.env.TZ = 'America/New_York'
  const errors: unknown[] = []
  const logged = vi.spyOn(console, 'error').mockImplementation((...args) => void errors.push(args))
  await act(async () => {
    hydrateRoot(container, ui(), { onRecoverableError: (error) => errors.push(error) })
  })
  logged.mockRestore()
  expect(errors).toEqual([])
  expect([...container.querySelectorAll('input')].map((input) => input.value)).toEqual([
    '2026-01-02T15:00',
    '2026-01-02T15:00',
  ])
})

it('a sorted row shows the local time, with the zone on hover', () => {
  const item = {
    kind: 'conversation',
    conversation: {
      id: 'conversation_1',
      status: 'open',
      priority: 'none',
      channel: 'messenger',
      subject: null,
      lastMessagePreview: 'Hi',
      lastMessageAt: moment,
      createdAt: moment,
      visitor: { principalId: 'principal_1', displayName: 'Rita', avatarUrl: null },
      assignedAgent: null,
      unreadCount: 0,
      tags: [],
    },
    linkedTicket: null,
    sortField: { label: 'Call', type: 'date_time', value: moment, overdue: true },
  }
  show(
    <ConversationRow
      item={item as never}
      id="conversation_1"
      selected={false}
      onSelect={() => {}}
    />
  )
  const value = screen.getByText(/Jan 2, 3:00\sPM/)
  expect(value).toHaveClass('text-destructive')
  expect(value).toHaveAttribute('title', expect.stringContaining('EST'))
})

it('the activity list shows both sides of a change in local time', () => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  const ticketId = 'ticket_1' as TicketId
  client.setQueryData(activityQueries.forTicket(ticketId).queryKey, [
    {
      id: 'a',
      ticketId,
      principalId: null,
      type: 'field.changed',
      metadata: { key: 'call', label: 'Call', from: null, to: moment },
      createdAt: moment,
      actorName: 'Dana',
    },
  ] as never)
  show(<TicketActivityTimeline ticketId={ticketId} />, client)
  expect(screen.getByText(/None.*Jan 2, 2026, 3:00\sPM EST/)).toBeInTheDocument()
})

it('a customer reads their answer in their own time and language', () => {
  expect(formatIntakeValue(field, moment, createIntl({ locale: 'en' }))).toMatch(
    /^Jan 2, 2026, 3:00\sPM EST$/
  )
  process.env.TZ = 'Europe/Berlin'
  expect(formatIntakeValue(field, moment, createIntl({ locale: 'de' }))).toContain('21:00')
  expect(formatIntakeValue(field, 'soon', createIntl({ locale: 'en' }))).toBe('soon')
})

it('a workflow question sends the moment and shows the local time', async () => {
  const onSubmit = vi.fn()
  show(
    <BlockCollectField
      block={{
        v: 1,
        runId: 'r',
        nodeId: 'n',
        waiting: true,
        kind: 'collect',
        attributeKey: 'call',
        fieldType: 'date_time',
        required: true,
      }}
      state="pending"
      submitting={false}
      onSubmit={onSubmit}
    />
  )
  await vi.waitFor(() =>
    expect(document.querySelector('input[type="datetime-local"]')).not.toBeNull()
  )
  const input = document.querySelector('input')!
  fireEvent.change(input, { target: { value: '2026-01-02T15:00' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(onSubmit).toHaveBeenCalledWith(
    moment,
    expect.stringMatching(/^Jan 2, 2026, 3:00\sPM EST$/)
  )
})
