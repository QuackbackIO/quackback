import { describe, expect, it } from 'vitest'
import { createIntl } from 'react-intl'
import en from '@/locales/en.json'
import fr from '@/locales/fr.json'
import { notificationText } from '../notification-text'
import { monitorAlertText } from '../monitor-alert-text'
import {
  ALERT_NOW,
  autoPostedAlert,
  certAlert,
  downAlert,
  upAlert,
} from '@/lib/shared/__tests__/monitor-alert-fixtures'

const english = createIntl({ locale: 'en', messages: en, timeZone: 'UTC' })
const french = createIntl({ locale: 'fr', messages: fr, timeZone: 'UTC' })

describe('a monitor alert in the bell', () => {
  it('words a Down alert with the deadline line, in local time', () => {
    expect(monitorAlertText(downAlert(), english, ALERT_NOW)).toEqual({
      title: 'Down: Checkout API health',
      body: 'Not posted. Posts in 5 min, at 09:51 AM, unless someone acts',
    })
  })

  it('stops counting down once the time to post has passed', () => {
    const late = new Date('2026-12-01T10:30:00.000Z')
    expect(monitorAlertText(downAlert(), english, late).body).toBe('Not posted')
  })

  it("words it in the reader's language", () => {
    const text = monitorAlertText(downAlert(), french, ALERT_NOW)
    expect(text.title).toBe('En panne : Checkout API health')
    expect(text.body).toBe(
      'Non publié. Publication dans 5 min, à 09:51, sauf si quelqu’un intervient'
    )
  })

  it('names the public title once posted, with what happened', () => {
    expect(monitorAlertText(autoPostedAlert(), english, ALERT_NOW)).toEqual({
      title: 'Posted: Checkout API is unavailable',
      body: 'Posted automatically at 09:51 AM · Subscribers emailed',
    })
    expect(monitorAlertText(upAlert(), english, ALERT_NOW)).toEqual({
      title: 'Up again: Checkout API health',
      body: 'Down 23 min · Resolved automatically',
    })
  })

  it('is worded from the row the server stored', () => {
    const row = {
      type: 'status_monitor_alert' as const,
      title: 'Down: Checkout API health',
      body: 'stored',
      actorName: null,
      params: { monitorAlert: downAlert({ neverUp: true, postAt: null }) },
    }
    expect(notificationText(row, french, monitorAlertText).body).toBe(
      'Non publié. En panne depuis sa configuration ; vérifiez ses paramètres'
    )
    expect(notificationText({ ...row, params: {} }, french, monitorAlertText)).toEqual({
      title: 'Down: Checkout API health',
      body: 'stored',
    })
  })

  it('keeps the stored text until the wording is loaded', () => {
    const row = {
      type: 'status_monitor_alert' as const,
      title: 'Down: Checkout API health',
      body: 'stored',
      actorName: null,
      params: { monitorAlert: downAlert() },
    }
    expect(notificationText(row, french)).toEqual({
      title: 'Down: Checkout API health',
      body: 'stored',
    })
  })

  it('words a certificate expiry warning in the reader language', () => {
    expect(monitorAlertText(certAlert(), english, ALERT_NOW)).toEqual({
      title: 'Certificate expiring: Checkout API health',
      body: 'The certificate expires in 14 days, on Dec 15, 2026. Renew it before then.',
    })
    expect(monitorAlertText(certAlert(), french, ALERT_NOW).title).toBe(
      'Certificat bientôt expiré : Checkout API health'
    )
  })
})
