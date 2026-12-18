import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { render } from '@react-email/components'
import { ENGLISH_EMAIL, formatEnglish, type EmailLocale } from '../i18n'
import {
  StatusDownAlertEmail,
  statusDownAlertState,
  statusDownAlertSubject,
  type StatusDownAlert,
} from '../templates/status-down-alert'

const ALERT: StatusDownAlert = {
  name: 'Checkout API health',
  monitorName: 'Checkout API health',
  posted: false,
  hidden: false,
  neverUp: false,
  startedAt: '2026-12-01T09:41:00Z',
  postAt: '2026-12-01T09:51:00Z',
  postedAt: null,
  rootCause: 'HTTP 503 Service Unavailable',
  statusPageShows: 'operational',
  ifPosted: { status: 'major_outage', title: 'Checkout API is unavailable' },
}
const NOW = new Date('2026-12-01T09:46:00Z')
const PAGE = 'https://acme.example.com/admin/status/incidents/status_downtime_1'

/** A reader whose catalogue has a German subject. */
const GERMAN: EmailLocale = {
  lang: 'de',
  dir: 'ltr',
  t: (message, values) =>
    formatEnglish(
      message.id === 'email.statusDownAlert.subjectDeadline'
        ? 'Ausgefallen: {name} (nicht veröffentlicht, wird um {time} veröffentlicht)'
        : message.defaultMessage,
      values
    ),
}

describe('the Down alert email', () => {
  it('carries the story in the subject', () => {
    expect(statusDownAlertSubject(ALERT, ENGLISH_EMAIL, NOW)).toBe(
      'Down: Checkout API health (not posted, posts at 09:51 UTC)'
    )
    expect(statusDownAlertSubject({ ...ALERT, postAt: null, neverUp: true })).toBe(
      'Down: Checkout API health (not posted)'
    )
    expect(statusDownAlertSubject({ ...ALERT, hidden: true, postAt: null })).toBe(
      'Down: Checkout API health (hidden)'
    )
    expect(
      statusDownAlertSubject({
        ...ALERT,
        name: 'Checkout API is unavailable',
        posted: true,
        postAt: null,
        postedAt: '2026-12-01T09:51:00Z',
      })
    ).toBe('Down: Checkout API is unavailable (posted at 09:51 UTC)')
  })

  it("words the subject and times in the reader's language", () => {
    expect(statusDownAlertSubject(ALERT, GERMAN, NOW)).toBe(
      'Ausgefallen: Checkout API health (nicht veröffentlicht, wird um 09:51 UTC veröffentlicht)'
    )
  })

  it('gives the deadline line in the body', () => {
    expect(statusDownAlertState(ALERT, NOW)).toBe(
      'Not posted. Posts in 5 min, at 09:51 UTC, unless someone acts.'
    )
    expect(statusDownAlertState({ ...ALERT, postAt: null, neverUp: true }, NOW)).toBe(
      'Not posted. Down since it was set up; check its settings.'
    )
    // Read after its time to post (or Post automatically): no countdown.
    const late = new Date('2026-12-01T09:52:00Z')
    expect(statusDownAlertState(ALERT, late)).toBe('Not posted.')
    expect(statusDownAlertSubject(ALERT, ENGLISH_EMAIL, late)).toBe(
      'Down: Checkout API health (not posted)'
    )
  })

  it('repeats Down since, Root cause, Status page shows and If posted, with one link', async () => {
    const html = await render(
      createElement(StatusDownAlertEmail, {
        ...ALERT,
        incidentUrl: PAGE,
        now: NOW.toISOString(),
        i18n: ENGLISH_EMAIL,
      })
    )
    for (const text of [
      'Checkout API health is down',
      'Down since',
      '09:41 UTC',
      'HTTP 503 Service Unavailable',
      'Status page shows',
      'Operational',
      'If posted',
      'Major outage · Checkout API is unavailable',
      'Review and post',
    ]) {
      expect(html).toContain(text)
    }
    // Its one action opens the incident page; no link posts, snoozes or dismisses.
    const links = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1])
    const workspaceLinks = links.filter(
      (l) => URL.canParse(l) && new URL(l).host === 'acme.example.com'
    )
    expect(workspaceLinks).toEqual([PAGE])
    expect(html).not.toMatch(/action=|snooze|dismiss/i)
  })

  it('offers Open incident instead of Review and post once posted', async () => {
    const html = await render(
      createElement(StatusDownAlertEmail, {
        ...ALERT,
        posted: true,
        postAt: null,
        postedAt: '2026-12-01T09:51:00Z',
        ifPosted: null,
        incidentUrl: PAGE,
      })
    )
    expect(html).toContain('Open incident')
    expect(html).not.toContain('Review and post')
  })
})
