import { describe, expect, it } from 'vitest'
import {
  assignedSourceIds,
  countsUpVote,
  isBreakerClosed,
  isSourceAvailable,
  type MonitorSource,
} from '../status.monitor-sources'

function source(id: string, values: Partial<MonitorSource> = {}): MonitorSource {
  return {
    id,
    kind: 'probe',
    label: null,
    region: null,
    enabled: true,
    shardCount: 1,
    breakerOpenUntil: null,
    ...values,
  }
}

describe('isSourceAvailable', () => {
  it('needs a live lease and a closed breaker for a probe source', () => {
    expect(isSourceAvailable({ kind: 'probe', leaseLive: true, breakerClosed: true })).toBe(true)
    expect(isSourceAvailable({ kind: 'probe', leaseLive: false, breakerClosed: true })).toBe(false)
    expect(isSourceAvailable({ kind: 'probe', leaseLive: true, breakerClosed: false })).toBe(false)
  })

  it('needs live ingest for a push source', () => {
    expect(isSourceAvailable({ kind: 'push', ingestAlive: true })).toBe(true)
    expect(isSourceAvailable({ kind: 'push', ingestAlive: false })).toBe(false)
  })

  it('treats a source with nothing known as unavailable', () => {
    expect(isSourceAvailable(undefined)).toBe(false)
  })
})

describe('countsUpVote', () => {
  it("counts a probe source's Up while its lease is live, whatever its breaker says", () => {
    expect(countsUpVote({ kind: 'probe', leaseLive: true, breakerClosed: false })).toBe(true)
    expect(countsUpVote({ kind: 'probe', leaseLive: false, breakerClosed: true })).toBe(false)
    expect(countsUpVote({ kind: 'push', ingestAlive: true })).toBe(true)
    expect(countsUpVote(undefined)).toBe(false)
  })
})

describe('isBreakerClosed', () => {
  const now = new Date('2026-12-01T09:00:00Z')
  it('is closed with no open-until, or one in the past', () => {
    expect(isBreakerClosed(source('a'), now)).toBe(true)
    expect(
      isBreakerClosed(source('a', { breakerOpenUntil: new Date('2026-12-01T08:59:00Z') }), now)
    ).toBe(true)
  })
  it('is open until the time passes', () => {
    expect(
      isBreakerClosed(source('a', { breakerOpenUntil: new Date('2026-12-01T09:01:00Z') }), now)
    ).toBe(false)
  })
})

describe('assignedSourceIds', () => {
  const sources = [
    source('loc_a'),
    source('loc_b'),
    source('loc_off', { enabled: false }),
    source('heartbeat', { kind: 'push' }),
  ]

  it('is every enabled probe source when the monitor chose none', () => {
    expect(assignedSourceIds(null, sources)).toEqual(['loc_a', 'loc_b'])
  })

  it('is the chosen list, without disabled, unknown or repeated sources', () => {
    expect(assignedSourceIds(['loc_b', 'loc_off', 'loc_gone', 'loc_b'], sources)).toEqual(['loc_b'])
  })

  it('is empty when every chosen source is gone', () => {
    expect(assignedSourceIds(['loc_gone'], sources)).toEqual([])
  })
})
