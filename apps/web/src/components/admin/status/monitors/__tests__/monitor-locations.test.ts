import { describe, expect, it } from 'vitest'
import type { StatusComponentAdmin } from '@/lib/client/queries/status'
import {
  chosenLocations,
  effectiveQuorum,
  effectiveCheckSources,
  locationsOffered,
  majorityOf,
  toggleLocation,
} from '../monitor-locations'
import { emptyMonitorForm, formFromComponent, toSavePayload } from '../monitor-model'

const NL = { id: 'builtin', label: 'Netherlands' }
const VA = { id: 'us-va', label: 'Virginia' }
const SG = { id: 'sg', label: 'Singapore' }
const ALL = [NL, VA, SG]

describe('where a monitor is checked from', () => {
  it('is offered only with more than one location the plan allows', () => {
    expect(locationsOffered([NL], null)).toBe(false)
    expect(locationsOffered([NL, VA], 1)).toBe(false)
    expect(locationsOffered([NL, VA], null)).toBe(true)
    expect(locationsOffered(ALL, 2)).toBe(true)
  })

  it('defaults to every location, or the first the plan allows', () => {
    expect(effectiveCheckSources(null, ALL, null)).toBeNull()
    expect(effectiveCheckSources(null, ALL, 3)).toBeNull()
    expect(effectiveCheckSources(null, ALL, 2)).toEqual(['builtin', 'us-va'])
    expect(effectiveCheckSources(['sg'], ALL, 2)).toEqual(['sg'])
    expect(effectiveCheckSources(['gone', 'sg', 'builtin', 'us-va'], ALL, 2)).toEqual([
      'sg',
      'builtin',
    ])
  })

  it('reads every location checked again as every location, and keeps the last one', () => {
    const one = toggleLocation(null, ALL, 'us-va', false)
    expect(one).toEqual(['builtin', 'sg'])
    expect(toggleLocation(one, ALL, 'us-va', true)).toBeNull()
    expect(toggleLocation(['sg'], ALL, 'sg', false)).toEqual(['sg'])
    expect(chosenLocations(['sg', 'builtin'], ALL).map((l) => l.id)).toEqual(['builtin', 'sg'])
  })

  it('defaults Down to a majority and keeps a chosen X within Y', () => {
    expect([1, 2, 3, 4].map(majorityOf)).toEqual([1, 2, 2, 3])
    expect(effectiveQuorum(null, 3)).toBe(2)
    expect(effectiveQuorum(3, 2)).toBe(2)
    expect(effectiveQuorum(1, 3)).toBe(1)
  })

  it('sends the locations only when offered, and only when they change', () => {
    const values = { ...emptyMonitorForm(60), name: 'API', url: 'https://example.com' }
    const chosen = { ...values, checkSources: ['us-va'], downQuorum: 1 }
    expect(toSavePayload(chosen, null, 60).monitor.checkSources).toBeUndefined()
    const offered = toSavePayload(chosen, null, 60, { locations: true }).monitor
    expect(offered).toMatchObject({ checkSources: ['us-va'], downQuorum: 1 })
    const defaults = toSavePayload(values, null, 60, { locations: true }).monitor
    expect('checkSources' in defaults || 'downQuorum' in defaults).toBe(false)

    const stored = {
      id: 'status_comp_api',
      groupId: null,
      name: 'API',
      checkType: 'http',
      visibility: 'everyone',
      segmentIds: [],
      showUptime: true,
      showResponseTime: false,
      publishMode: 'confirm_first',
      downStatus: 'major_outage',
      escalationMinutes: 10,
      intervalSeconds: 60,
      checkConfig: { url: 'https://example.com' },
      checkSources: ['us-va', 'sg'],
      downQuorum: 2,
    } as unknown as StatusComponentAdmin
    const same = formFromComponent(stored, 60)
    expect(same).toMatchObject({ checkSources: ['us-va', 'sg'], downQuorum: 2 })
    const unchanged = toSavePayload(same, stored, 60, { locations: true }).monitor
    expect(unchanged.checkSources).toBeUndefined()
    expect(unchanged.downQuorum).toBeUndefined()
    const majority = toSavePayload({ ...same, downQuorum: null }, stored, 60, { locations: true })
    expect(majority.monitor).toMatchObject({ downQuorum: null })
  })
})
