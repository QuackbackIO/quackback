import { describe, expect, it } from 'vitest'
import { incidentWaitsOnSomeone } from '../monitor-incident-line'

const downtime = {
  id: 'dt',
  startedAt: '2026-12-01T09:00:00.000Z',
  state: 'not_posted' as const,
  postAt: null,
  postBlockedReason: null,
  snoozedUntil: null,
  rootCause: null,
  incidentId: null,
}

describe('incidentWaitsOnSomeone', () => {
  it('is true only for a not posted incident on a monitor on the status page', () => {
    expect(incidentWaitsOnSomeone(downtime, false)).toBe(true)
    expect(incidentWaitsOnSomeone({ ...downtime, state: 'posted' }, false)).toBe(false)
    expect(incidentWaitsOnSomeone({ ...downtime, state: 'dismissed' }, false)).toBe(false)
  })

  it('is false for a hidden monitor, whose incident never posts', () => {
    expect(incidentWaitsOnSomeone(downtime, true)).toBe(false)
  })
})
