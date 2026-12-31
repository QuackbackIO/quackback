import type { MonitorAlert } from '../status-monitor-alert'

/** A confirmed Down on Acme's checkout monitor, Not posted, posting at 09:51 UTC. */
export function downAlert(overrides: Partial<MonitorAlert> = {}): MonitorAlert {
  return {
    kind: 'down',
    componentId: 'status_component_01kbqf0000000000000000000a',
    downtimeId: 'status_downtime_01kbqf0000000000000000000b',
    name: 'Checkout API health',
    friendlyName: 'Checkout API health',
    incidentTitle: null,
    posted: false,
    hidden: false,
    startedAt: '2026-12-01T09:41:00.000Z',
    confirmedAt: '2026-12-01T09:42:00.000Z',
    postAt: '2026-12-01T09:51:00.000Z',
    neverUp: false,
    rootCause: 'HTTP 503 Service Unavailable',
    statusPageShows: 'operational',
    ifPosted: { status: 'major_outage', title: 'Checkout API is unavailable' },
    postedAt: null,
    postedByName: null,
    emailed: false,
    emailCapReached: false,
    reopened: false,
    pastIncident: false,
    blockedReason: null,
    endedAt: null,
    incidentResolved: null,
    autoPosts: null,
    windowMinutes: null,
    certExpiresAt: null,
    certDaysLeft: null,
    path: '/admin/status/incidents/status_downtime_01kbqf0000000000000000000b',
    ...overrides,
  }
}

/** A certificate expiry warning on the same monitor: 14 days left. */
export function certAlert(overrides: Partial<MonitorAlert> = {}): MonitorAlert {
  return downAlert({
    kind: 'cert_expiring',
    downtimeId: null,
    postAt: null,
    startedAt: null,
    confirmedAt: null,
    rootCause: null,
    ifPosted: null,
    certExpiresAt: '2026-12-15T12:00:00.000Z',
    certDaysLeft: 14,
    path: '/admin/status/monitors/status_component_01kbqf0000000000000000000a',
    ...overrides,
  })
}

/** The same incident once it posted unattended, under its public title. */
export function autoPostedAlert(overrides: Partial<MonitorAlert> = {}): MonitorAlert {
  return downAlert({
    kind: 'auto_posted',
    name: 'Checkout API is unavailable',
    incidentTitle: 'Checkout API is unavailable',
    posted: true,
    postAt: null,
    postedAt: '2026-12-01T09:51:00.000Z',
    emailed: true,
    ifPosted: null,
    ...overrides,
  })
}

/** The monitor recovered at 10:04 and its incident resolved itself. An Up
 * alert names the monitor, not the posted incident. */
export function upAlert(overrides: Partial<MonitorAlert> = {}): MonitorAlert {
  return autoPostedAlert({
    kind: 'up',
    name: 'Checkout API health',
    endedAt: '2026-12-01T10:04:00.000Z',
    incidentResolved: true,
    emailed: false,
    ...overrides,
  })
}

/** 09:46 UTC: five minutes before the post. */
export const ALERT_NOW = new Date('2026-12-01T09:46:00.000Z')
