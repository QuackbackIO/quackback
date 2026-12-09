import { describe, expect, it } from 'vitest'
import {
  deadlineLine,
  monitorAlertAudience,
  monitorAlertHeadline,
  monitorAlertRoutingType,
  monitorAlertStatusLine,
  utcClock,
} from '../status-monitor-alert'
import { ALERT_NOW, autoPostedAlert, certAlert, downAlert, upAlert } from './monitor-alert-fixtures'

describe('the deadline line', () => {
  it('reads the same on every surface', () => {
    expect(deadlineLine('2026-12-01T09:51:00.000Z', ALERT_NOW, utcClock)).toBe(
      'Posts in 5 min, at 09:51 UTC, unless someone acts'
    )
  })

  it('never counts down below a minute', () => {
    expect(
      deadlineLine('2026-12-01T09:51:00.000Z', new Date('2026-12-01T09:52:00Z'), utcClock)
    ).toBe('Posts in 1 min, at 09:51 UTC, unless someone acts')
  })
})

describe('one name per stage', () => {
  it('uses the Friendly name before Post and on Up, and the public title once posted', () => {
    expect(monitorAlertHeadline(downAlert())).toBe('Down: Checkout API health')
    expect(monitorAlertHeadline(autoPostedAlert())).toBe('Posted: Checkout API is unavailable')
    expect(monitorAlertHeadline(upAlert())).toBe('Up again: Checkout API health')
  })
})

describe('where a Down alert says the incident stands', () => {
  const line = (overrides: Parameters<typeof downAlert>[0]) =>
    monitorAlertStatusLine(downAlert(overrides), ALERT_NOW, utcClock)

  it('gives the deadline while it will post with no person', () => {
    expect(line({})).toBe('Not posted. Posts in 5 min, at 09:51 UTC, unless someone acts')
  })

  it('says why nothing will post on its own', () => {
    expect(line({ neverUp: true, postAt: null })).toBe(
      'Not posted. Down since it was set up; check its settings'
    )
    expect(line({ hidden: true, postAt: null })).toBe(
      'Hidden: alerts only, never on the status page'
    )
    expect(line({ postAt: null })).toBe('Not posted')
  })

  it('stops counting down once the time to post has passed', () => {
    expect(monitorAlertStatusLine(downAlert(), new Date('2026-12-01T09:52:00Z'), utcClock)).toBe(
      'Not posted'
    )
  })

  it('says when it posted once it has', () => {
    expect(line({ posted: true, postAt: null, postedAt: '2026-12-01T09:51:00.000Z' })).toBe(
      'Posted at 09:51 UTC'
    )
  })
})

describe('what follows a Down alert', () => {
  it('tells an unattended post, and whether it emailed', () => {
    expect(monitorAlertStatusLine(autoPostedAlert(), ALERT_NOW, utcClock)).toBe(
      'Posted automatically at 09:51 UTC · subscribers emailed'
    )
    expect(
      monitorAlertStatusLine(
        autoPostedAlert({ emailed: false, emailCapReached: true }),
        ALERT_NOW,
        utcClock
      )
    ).toBe('Posted automatically at 09:51 UTC · not emailed, the daily email limit was reached')
  })

  it('tells a recovery with how long it was down', () => {
    expect(monitorAlertStatusLine(upAlert(), ALERT_NOW, utcClock)).toBe(
      'Up again at 10:04 UTC · Resolved automatically · Down 23 min'
    )
  })

  it('routes every follow-up of a Down alert to the Down alert channels', () => {
    expect(monitorAlertRoutingType('status.monitor_posted')).toBe('status.monitor_down')
    expect(monitorAlertRoutingType('status.monitor_auto_posted')).toBe('status.monitor_down')
    expect(monitorAlertRoutingType('status.monitor_post_blocked')).toBe('status.monitor_down')
    expect(monitorAlertRoutingType('status.monitor_flap_damped')).toBe('status.monitor_down')
    expect(monitorAlertRoutingType('status.monitor_up')).toBe('status.monitor_up')
    expect(monitorAlertRoutingType('status.incident_created')).toBe('status.incident_created')
  })

  it('follows the Up alert recipients only for a recovery', () => {
    expect(monitorAlertAudience('up')).toBe('up')
    expect(monitorAlertAudience('auto_posted')).toBe('down')
    expect(monitorAlertAudience('post_blocked')).toBe('down')
  })
})

describe('the alert recipients setting', () => {
  it('takes teammates by principal id only', async () => {
    const { monitorSettingsSchema } = await import('../status-monitor-config')
    const ok = (value: unknown) => monitorSettingsSchema.safeParse(value).success
    expect(ok({ downAlertRecipients: ['principal_01m8vpq6w1fetr3seckkecdz6x'] })).toBe(true)
    expect(ok({ downAlertRecipients: ['you@example.com'] })).toBe(false)
    expect(ok({ upAlertRecipients: null })).toBe(true)
  })
})

describe('a certificate expiry warning', () => {
  it('names the monitor, the days left and the date, and goes where Down alerts go', () => {
    const alert = certAlert()
    expect(monitorAlertHeadline(alert)).toBe('Certificate expiring: Checkout API health')
    expect(monitorAlertStatusLine(alert, ALERT_NOW, utcClock)).toBe(
      'The certificate expires in 14 days, on 15 Dec 2026. Renew it before then.'
    )
    expect(monitorAlertStatusLine(certAlert({ certDaysLeft: 1 }), ALERT_NOW, utcClock)).toContain(
      'in 1 day,'
    )
    expect(monitorAlertAudience(alert.kind)).toBe('down')
    expect(monitorAlertRoutingType('status.monitor_cert_expiring')).toBe('status.monitor_down')
  })
})
