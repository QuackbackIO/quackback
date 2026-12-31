// @vitest-environment happy-dom
/**
 * The Inbound alert fields' signing: unsigned alerts say that anyone with the
 * webhook URL can send them, and a signed one can also require a signed
 * timestamp, which refuses an old alert sent again.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import { InboundAlertFields } from '../monitor-inbound-fields'
import { inboundFormFrom, type InboundFormValues } from '../monitor-model'
import { INBOUND_ALERT_PRESETS } from '@/lib/shared/status-inbound-alert'

afterEach(cleanup)

function renderFields(inbound: InboundFormValues, onChange = vi.fn()) {
  render(
    <IntlProvider locale="en" defaultLocale="en" onError={() => {}}>
      <InboundAlertFields
        inbound={inbound}
        onChange={onChange}
        issued={false}
        errorFor={() => undefined}
        fieldError={() => null}
      />
    </IntlProvider>
  )
  return onChange
}

const unsigned = inboundFormFrom(INBOUND_ALERT_PRESETS.status_up_down)

describe('Inbound alert signing', () => {
  it('warns that anyone with the URL can send an unsigned alert', () => {
    renderFields(unsigned)
    expect(screen.getByText(/anyone with the webhook URL can send alerts/i)).toBeTruthy()
  })

  it('drops the warning once alerts are signed, and offers a signed timestamp', () => {
    renderFields({ ...unsigned, signed: true })
    expect(screen.queryByText(/anyone with the webhook URL can send alerts/i)).toBeNull()
    // Clicking a checkbox inside a label loops in happy-dom; its presence is the point.
    expect(screen.getByRole('checkbox', { name: /signed timestamp/i })).toBeTruthy()
    expect(screen.queryByLabelText(/timestamp header/i)).toBeNull()
  })

  it('names the timestamp header while a signed timestamp is required', () => {
    renderFields({ ...unsigned, signed: true, timestamped: true })
    expect(screen.getByLabelText(/timestamp header/i)).toBeTruthy()
  })
})

describe('Webhook mapping preview', () => {
  it.each([
    ['{"status":"DOWN"}', 'Matches Down'],
    ['{"status":"up"}', 'Matches Up'],
    ['{"status":"paused"}', 'matches neither'],
    ['{"state":"up"}', 'no field at status'],
    ['{', 'Invalid JSON'],
    ['x'.repeat(65537), '64 KiB'],
  ])('previews sample %# without editing the monitor', (value, expected) => {
    const onChange = renderFields(unsigned)
    fireEvent.click(screen.getByRole('button', { name: /Preview a JSON alert/ }))
    fireEvent.change(screen.getByLabelText('Preview a JSON alert'), { target: { value } })
    expect(screen.getByRole('status').textContent).toContain(expected)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('reads a custom nested boolean and leaves the example choices unselected', () => {
    renderFields({ ...inboundFormFrom(INBOUND_ALERT_PRESETS.is_up), statePath: 'checks.0.is_up' })
    expect(screen.queryByRole('button', { pressed: true })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Preview a JSON alert/ }))
    fireEvent.change(screen.getByLabelText('Preview a JSON alert'), {
      target: { value: '{"checks":[{"is_up":false}]}' },
    })
    expect(screen.getByRole('status').textContent).toContain('Matches Down')
  })

  it('shows failure and recovery together and preserves signing when choosing an example', () => {
    const onChange = renderFields({ ...unsigned, signed: true })
    fireEvent.click(screen.getByRole('button', { name: /state.*alerting.*ok/i }))
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        statePath: 'state',
        downValues: 'alerting',
        upValues: 'ok',
        signed: true,
      })
    )
  })
})
