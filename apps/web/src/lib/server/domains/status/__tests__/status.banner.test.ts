import { describe, expect, it } from 'vitest'
import type { StatusIncidentId } from '@quackback/ids'
import { rankStatusBannerItems } from '../status.banner'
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
    postedAt: at('2026-12-01T09:00:00Z'),
    nextUpdateAt: null,
    affectedComponents: [],
    ...overrides,
    id: overrides.id as StatusIncidentId,
    updates: (overrides.updates ?? []) as PublicStatusIncident['updates'],
  }
}

const rank = (active: PublicStatusIncident[], setting: 'all' | 'major_critical' | 'off' = 'all') =>
  rankStatusBannerItems(active, setting)
const ids = (active: PublicStatusIncident[], setting?: 'all' | 'major_critical' | 'off') =>
  rank(active, setting).map((item) => item.id)

const maintenance = (id: string) =>
  incident({ id, kind: 'maintenance', status: 'in_progress', impact: 'maintenance' })

const everything = () => [
  incident({ id: 'minor', impact: 'minor' }),
  incident({ id: 'none', impact: 'none' }),
  incident({ id: 'critical', impact: 'critical' }),
  maintenance('maint'),
  incident({ id: 'major', impact: 'major' }),
]

describe('rankStatusBannerItems', () => {
  it('shows nothing when nothing is active', () => {
    expect(rank([])).toEqual([])
  })

  it('never shows an incident with no impact', () => {
    expect(rank([incident({ id: 'a', impact: 'none' })])).toEqual([])
  })

  it('orders by severity, maintenance below every incident impact', () => {
    expect(ids(everything())).toEqual(['critical', 'major', 'minor', 'maint'])
  })

  it('shows maintenance on its own', () => {
    expect(ids([maintenance('maint')])).toEqual(['maint'])
  })

  it('between equally severe items, leads with the one updated last', () => {
    expect(
      ids([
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
    ).toEqual(['newer', 'older'])
  })

  it('carries the public title, the latest update and when it was posted', () => {
    const [item] = rank([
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
    expect(item).toEqual({
      id: 'a',
      kind: 'incident',
      title: 'Slow sign-in',
      impact: 'major',
      latestUpdate: 'Fix on the way',
      updatedAt: at('2026-12-01T09:51:00Z'),
    })
  })

  it('falls back to the start time when an item has no updates yet', () => {
    const [item] = rank([incident({ id: 'a', impact: 'minor' })])
    expect(item.latestUpdate).toBeNull()
    expect(item.updatedAt).toEqual(at('2026-12-01T09:00:00Z'))
  })

  describe('workspace setting', () => {
    it('shows every incident and maintenance in progress on "all"', () => {
      expect(ids(everything(), 'all')).toEqual(['critical', 'major', 'minor', 'maint'])
    })

    it('shows only major and critical incidents on "major_critical"', () => {
      expect(ids(everything(), 'major_critical')).toEqual(['critical', 'major'])
      expect(
        ids([incident({ id: 'minor', impact: 'minor' }), maintenance('m')], 'major_critical')
      ).toEqual([])
    })

    it('shows nothing on "off"', () => {
      expect(ids(everything(), 'off')).toEqual([])
    })
  })
})
