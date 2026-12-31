import { describe, expect, it } from 'vitest'
import {
  SHORT_INCIDENT_MS,
  defaultNotifyOnUpdate,
  updateEmailAllowed,
} from '../status-update-notify'

const incident = {
  kind: 'incident' as const,
  fromStatus: 'identified',
  toStatus: 'resolved',
  backfilled: false,
  publishEmailed: true,
}

describe('defaultNotifyOnUpdate', () => {
  it('is on for an update that resolves an emailed incident', () => {
    expect(defaultNotifyOnUpdate(incident)).toBe(true)
  })

  it('is off for an update that does not resolve', () => {
    expect(defaultNotifyOnUpdate({ ...incident, toStatus: 'monitoring' })).toBe(false)
    expect(defaultNotifyOnUpdate({ ...incident, toStatus: 'identified' })).toBe(false)
  })

  it('is off for a note on an incident already resolved', () => {
    expect(defaultNotifyOnUpdate({ ...incident, fromStatus: 'resolved' })).toBe(false)
  })

  it('is off for a reopen', () => {
    expect(
      defaultNotifyOnUpdate({ ...incident, fromStatus: 'resolved', toStatus: 'investigating' })
    ).toBe(false)
  })

  it('is off for a maintenance window completing', () => {
    expect(
      defaultNotifyOnUpdate({
        ...incident,
        kind: 'maintenance',
        fromStatus: 'in_progress',
        toStatus: 'completed',
      })
    ).toBe(false)
  })

  it('is off for an incident published without emailing subscribers', () => {
    expect(defaultNotifyOnUpdate({ ...incident, publishEmailed: false })).toBe(false)
  })

  it('is off for a backfilled incident', () => {
    expect(defaultNotifyOnUpdate({ ...incident, backfilled: true })).toBe(false)
  })
})

describe('updateEmailAllowed', () => {
  const start = new Date('2026-12-01T10:00:00Z')
  const after = (ms: number) => new Date(start.getTime() + ms)
  const resolved = {
    requested: true,
    kind: 'incident' as const,
    toStatus: 'resolved',
    backfilled: false,
    startedAt: start,
    resolvedAt: after(SHORT_INCIDENT_MS),
    postedByPerson: false,
  }

  it('sends nothing that was not asked for', () => {
    expect(updateEmailAllowed({ ...resolved, requested: false })).toBe(false)
  })

  it('never emails about a backfilled incident', () => {
    expect(updateEmailAllowed({ ...resolved, backfilled: true, postedByPerson: true })).toBe(false)
  })

  it('sends a Resolved email for an incident that lasted 5 minutes or more', () => {
    expect(updateEmailAllowed(resolved)).toBe(true)
  })

  it('holds the Resolved email for an incident shorter than 5 minutes', () => {
    expect(updateEmailAllowed({ ...resolved, resolvedAt: after(SHORT_INCIDENT_MS - 1) })).toBe(
      false
    )
  })

  it('sends the Resolved email for a short incident a person posted', () => {
    expect(
      updateEmailAllowed({ ...resolved, resolvedAt: after(60_000), postedByPerson: true })
    ).toBe(true)
  })

  it('leaves other updates on a short incident alone', () => {
    expect(
      updateEmailAllowed({ ...resolved, toStatus: 'monitoring', resolvedAt: after(60_000) })
    ).toBe(true)
  })

  it('applies the short rule to incidents only', () => {
    expect(
      updateEmailAllowed({
        ...resolved,
        kind: 'maintenance',
        toStatus: 'completed',
        resolvedAt: after(60_000),
      })
    ).toBe(true)
  })
})
