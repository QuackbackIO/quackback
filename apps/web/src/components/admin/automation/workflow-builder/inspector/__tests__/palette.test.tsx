// @vitest-environment happy-dom
/**
 * The step palette (support platform §4.6 fullscreen builder, React Flow
 * rebuild): search filters the Logic/Actions groups by label, and every item
 * still inserts the right step kind/action type at the active point.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render as rtlRender, screen } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import type { ReactElement, ReactNode } from 'react'
import { StepPalette } from '../palette'

/** The status trigger and action names are worded through react-intl. */
const intlWrapper = ({ children }: { children: ReactNode }) => (
  <IntlProvider locale="en" defaultLocale="en" onError={() => {}}>
    {children}
  </IntlProvider>
)
const render = (ui: ReactElement) => rtlRender(ui, { wrapper: intlWrapper })

afterEach(cleanup)

describe('StepPalette', () => {
  it('lists both groups with no query', () => {
    render(<StepPalette onInsert={vi.fn()} />)
    expect(screen.getByText('Logic')).toBeInTheDocument()
    expect(screen.getByText('Actions')).toBeInTheDocument()
    expect(screen.getByText('Condition')).toBeInTheDocument()
    expect(screen.getByText('Apply SLA policy')).toBeInTheDocument()
  })

  it('filters items by label, case-insensitively, and hides empty groups', () => {
    render(<StepPalette onInsert={vi.fn()} />)
    fireEvent.change(screen.getByPlaceholderText('Search steps…'), { target: { value: 'tag' } })

    expect(screen.getByText('Add tag')).toBeInTheDocument()
    expect(screen.getByText('Remove tag')).toBeInTheDocument()
    expect(screen.queryByText('Condition')).not.toBeInTheDocument()
    expect(screen.queryByText('Logic')).not.toBeInTheDocument()
    expect(screen.getByText('Actions')).toBeInTheDocument()
  })

  it('shows a no-match message when nothing filters in', () => {
    render(<StepPalette onInsert={vi.fn()} />)
    fireEvent.change(screen.getByPlaceholderText('Search steps…'), {
      target: { value: 'zzz-nope' },
    })
    expect(screen.getByText(/No steps match/)).toBeInTheDocument()
  })

  it('inserts a condition, a branch, and a typed action', () => {
    const onInsert = vi.fn()
    render(<StepPalette onInsert={onInsert} />)

    fireEvent.click(screen.getByText('Condition'))
    expect(onInsert).toHaveBeenLastCalledWith('condition')

    fireEvent.click(screen.getByText('Branch into paths'))
    expect(onInsert).toHaveBeenLastCalledWith('branch')

    fireEvent.click(screen.getByText('Set priority'))
    expect(onInsert).toHaveBeenLastCalledWith('action', 'set_priority')
  })

  it('lists the Send and Collect conversational-block groups above Logic/Actions', () => {
    render(<StepPalette onInsert={vi.fn()} />)
    expect(screen.getByText('Send')).toBeInTheDocument()
    expect(screen.getByText('Collect')).toBeInTheDocument()
    expect(screen.getByText('Message')).toBeInTheDocument()
    expect(screen.getByText('Show expected reply time')).toBeInTheDocument()
    expect(screen.getByText('Let the AI agent answer')).toBeInTheDocument()
    expect(screen.getByText('Disable replies')).toBeInTheDocument()
    expect(screen.getByText('Reply buttons')).toBeInTheDocument()
    expect(screen.getByText('Collect data')).toBeInTheDocument()
    expect(screen.getByText('Collect customer reply')).toBeInTheDocument()
    expect(screen.getByText('Ask for a rating')).toBeInTheDocument()
  })

  it('inserts a conversational block step with no action type', () => {
    const onInsert = vi.fn()
    render(<StepPalette onInsert={onInsert} />)

    fireEvent.click(screen.getByText('Reply buttons'))
    expect(onInsert).toHaveBeenLastCalledWith('reply_buttons')

    fireEvent.click(screen.getByText('Ask for a rating'))
    expect(onInsert).toHaveBeenLastCalledWith('request_csat')
  })

  it('offers a status trigger its own actions only: no blocks, logic or conversation actions', () => {
    const onInsert = vi.fn()
    render(
      <StepPalette
        onInsert={onInsert}
        workflowClass="background"
        triggerType="status.monitor_down"
      />
    )
    for (const group of ['Send', 'Collect', 'Logic']) {
      expect(screen.queryByText(group)).not.toBeInTheDocument()
    }
    expect(screen.queryByText('Set priority')).not.toBeInTheDocument()
    for (const label of [
      'Notify teammates',
      'Post to a chat channel',
      'Post the incident',
      'Snooze the incident',
      'Add an incident update',
      'Send webhook',
    ]) {
      expect(screen.getByText(label)).toBeInTheDocument()
    }
    fireEvent.click(screen.getByText('Post the incident'))
    expect(onInsert).toHaveBeenLastCalledWith('action', 'post_status_incident')
  })

  it('offers Post and Snooze on "Monitor went down" only, and no status action to a conversation', () => {
    render(<StepPalette onInsert={vi.fn()} triggerType="status.incident_resolved" />)
    expect(screen.getByText('Notify teammates')).toBeInTheDocument()
    expect(screen.queryByText('Post the incident')).not.toBeInTheDocument()
    expect(screen.queryByText('Snooze the incident')).not.toBeInTheDocument()
    cleanup()
    render(<StepPalette onInsert={vi.fn()} triggerType="conversation.created" />)
    expect(screen.queryByText('Notify teammates')).not.toBeInTheDocument()
    expect(screen.getByText('Set priority')).toBeInTheDocument()
  })

  it('disables Let the AI agent answer in a background workflow with the wait reason', () => {
    const onInsert = vi.fn()
    render(<StepPalette onInsert={onInsert} workflowClass="background" />)

    const quinn = screen.getByRole('button', { name: /Let the AI agent answer/ })
    expect(quinn).toBeDisabled()
    expect(quinn.textContent).toContain(
      "Customer-facing workflows only: a background run can't wait for the reply"
    )
    fireEvent.click(quinn)
    expect(onInsert).not.toHaveBeenCalled()
  })
})
