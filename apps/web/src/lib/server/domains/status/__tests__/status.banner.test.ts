import { describe, expect, it } from 'vitest'
import type { StatusIncidentId } from '@quackback/ids'
import { pickStatusBanner } from '../status.banner'
import type { PublicStatusIncident } from '../status.types'

const at = (iso: string) => new Date(iso)

function incident(
  overrides: Partial<Omit<PublicStatusIncident, 'id' | 'updates'>> & {
    id: string
    updates?: { id: string; status: string; body: string; createdAt: Date }[]
  }
): PublicStatusIncident {
  return {
    kind: 'incident',
    title: `Incident ${overrides.id}`,
    status: 'investigating',
    impact: 'minor',
    scheduledStartAt: null,
    scheduledEndAt: null,
    startedAt: at('2026-12-01T09:00:00Z'),
    resolvedAt: null,
    affectedComponents: [],
    ...overrides,
    id: overrides.id as StatusIncidentId,
    updates: (overrides.updates ?? []) as PublicStatusIncident['updates'],
  }
}

describe('pickStatusBanner', () => {
  it('shows nothing when nothing is active', () => {
    expect(pickStatusBanner([])).toBeNull()
  })

  it('never shows an incident with no impact', () => {
    expect(pickStatusBanner([incident({ id: 'a', impact: 'none' })])).toBeNull()
  })

  it('leads with the most severe item and counts the others', () => {
    const banner = pickStatusBanner([
      incident({ id: 'minor', impact: 'minor' }),
      incident({ id: 'none', impact: 'none' }),
      incident({ id: 'critical', impact: 'critical' }),
      incident({ id: 'maint', kind: 'maintenance', status: 'in_progress', impact: 'maintenance' }),
      incident({ id: 'major', impact: 'major' }),
    ])
    expect(banner?.incident.id).toBe('critical')
    // The no-impact incident is not counted.
    expect(banner?.moreCount).toBe(3)
  })

  it('ranks in-progress maintenance below every incident impact', () => {
    const banner = pickStatusBanner([
      incident({ id: 'maint', kind: 'maintenance', status: 'in_progress', impact: 'maintenance' }),
      incident({ id: 'minor', impact: 'minor' }),
    ])
    expect(banner?.incident.id).toBe('minor')
  })

  it('shows maintenance on its own', () => {
    const banner = pickStatusBanner([
      incident({ id: 'maint', kind: 'maintenance', status: 'in_progress', impact: 'maintenance' }),
    ])
    expect(banner?.incident).toMatchObject({ id: 'maint', impact: 'maintenance' })
    expect(banner?.moreCount).toBe(0)
  })

  it('between equally severe items, leads with the one updated last', () => {
    const banner = pickStatusBanner([
      incident({
        id: 'older',
        impact: 'major',
        updates: [
          { id: 'u1', status: 'investigating', body: 'x', createdAt: at('2026-12-01T09:00:00Z') },
        ],
      }),
      incident({
        id: 'newer',
        impact: 'major',
        updates: [
          { id: 'u2', status: 'identified', body: 'y', createdAt: at('2026-12-01T10:00:00Z') },
        ],
      }),
    ])
    expect(banner?.incident.id).toBe('newer')
  })

  it('carries the public title, the latest update and when it was posted', () => {
    const banner = pickStatusBanner([
      incident({
        id: 'a',
        title: 'Slow sign-in',
        impact: 'major',
        status: 'identified',
        updates: [
          {
            id: 'u1',
            status: 'investigating',
            body: 'Looking into it',
            createdAt: at('2026-12-01T09:00:00Z'),
          },
          {
            id: 'u2',
            status: 'identified',
            body: 'Fix on the way',
            createdAt: at('2026-12-01T09:51:00Z'),
          },
        ],
      }),
    ])
    expect(banner).toEqual({
      incident: {
        id: 'a',
        kind: 'incident',
        title: 'Slow sign-in',
        impact: 'major',
        latestUpdate: 'Fix on the way',
        updatedAt: at('2026-12-01T09:51:00Z'),
      },
      moreCount: 0,
    })
  })

  it('falls back to the start time when an item has no updates yet', () => {
    const banner = pickStatusBanner([incident({ id: 'a', impact: 'minor' })])
    expect(banner?.incident.latestUpdate).toBeNull()
    expect(banner?.incident.updatedAt).toEqual(at('2026-12-01T09:00:00Z'))
  })
})
