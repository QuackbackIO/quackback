// @vitest-environment happy-dom
/**
 * The Inbound alert fields' signing: unsigned alerts say that anyone with the
 * webhook URL can send them, and a signed one can also require a signed
 * timestamp, which refuses an old alert sent again.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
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
