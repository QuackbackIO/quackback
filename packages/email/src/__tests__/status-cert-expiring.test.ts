import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { render } from '@react-email/components'
import {
  StatusCertExpiringEmail,
  statusCertExpiringSubject,
  type StatusCertExpiring,
} from '../templates/status-cert-expiring'

const ALERT: StatusCertExpiring = {
  name: 'Checkout API health',
  expiresAt: '2026-12-15T12:00:00Z',
  daysLeft: 14,
}
const PAGE = 'https://acme.example.com/admin/status/monitors/status_component_1'

describe('the certificate expiry warning email', () => {
  it('says which monitor and how many days are left in the subject', () => {
    expect(statusCertExpiringSubject(ALERT)).toBe(
      'Certificate expiring: Checkout API health (in 14 days)'
    )
    expect(statusCertExpiringSubject({ ...ALERT, daysLeft: 1 })).toBe(
      'Certificate expiring: Checkout API health (in 1 day)'
    )
  })

  it('gives the expiry date and one link to the monitor page', async () => {
    const html = await render(
      createElement(StatusCertExpiringEmail, { ...ALERT, monitorUrl: PAGE })
    )
    expect(html).toContain('The certificate for Checkout API health expires soon')
    expect(html).toContain('15 Dec 2026')
    expect(html).toContain(`href="${PAGE}"`)
    expect(html).toContain('Open monitor')
  })
})
