/**
 * The messenger's status banner (`runGetWidgetStatusBanner`): the same gates
 * as the public status page, for the widget's own caller, and nothing while
 * all is well.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StatusIncidentId } from '@quackback/ids'
import type { PublicStatusIncident } from '@/lib/server/domains/status'

vi.mock('@tanstack/react-start', () => ({
  createServerOnlyFn: <T>(fn: T) => fn,
  createServerFn: () => {
    const chain = { validator: () => chain, handler: (fn: unknown) => fn }
    return chain
  },
}))

const hoisted = vi.hoisted(() => ({
  getOptionalAuth: vi.fn(),
  policyActorFromAuth: vi.fn(),
  resolvePortalAccessForRequest: vi.fn(),
  getStatusSettings: vi.fn(),
  isFeatureEnabled: vi.fn(),
  listActiveStatusIncidents: vi.fn(),
}))

vi.mock('../auth-helpers', () => ({
  requireAuth: vi.fn(),
  getOptionalAuth: hoisted.getOptionalAuth,
  policyActorFromAuth: hoisted.policyActorFromAuth,
}))
vi.mock('../portal-access', () => ({
  resolvePortalAccessForRequest: hoisted.resolvePortalAccessForRequest,
}))
vi.mock('@/lib/server/domains/settings/settings.status', () => ({
  getStatusSettings: hoisted.getStatusSettings,
  updateStatusSettings: vi.fn(),
}))
vi.mock('@/lib/server/domains/settings/settings.service', () => ({
  isFeatureEnabled: hoisted.isFeatureEnabled,
}))
vi.mock('@/lib/server/domains/settings/tier-enforce', () => ({
  enforceStatusComponentLimit: vi.fn(),
}))
vi.mock('@/lib/server/domains/status', async () => ({
  listActiveStatusIncidents: hoisted.listActiveStatusIncidents,
  isStatusAudienceGranted: (await import('@/lib/server/domains/status/status.audience'))
    .isStatusAudienceGranted,
  rankStatusBannerItems: (await import('@/lib/server/domains/status/status.banner'))
    .rankStatusBannerItems,
}))

import { runGetWidgetStatusBanner } from '../status'

const widgetAuth = { principal: { id: 'principal_widget' } } as never
const visitor = {
  principalId: 'principal_widget',
  role: 'user',
  principalType: 'user',
  segmentIds: new Set<string>(),
}

function active(id: string, impact: PublicStatusIncident['impact']): PublicStatusIncident {
  return {
    id: id as StatusIncidentId,
    kind: impact === 'maintenance' ? 'maintenance' : 'incident',
    title: `Title ${id}`,
    status: impact === 'maintenance' ? 'in_progress' : 'investigating',
    impact,
    scheduledStartAt: null,
    scheduledEndAt: null,
    startedAt: new Date('2026-12-01T09:00:00Z'),
    resolvedAt: null,
    postedAt: new Date('2026-12-01T09:00:00Z'),
    nextUpdateAt: null,
    affectedComponents: [],
    updates: [
      {
        id: `u-${id}` as never,
        status: 'investigating',
        body: `Update ${id}`,
        createdAt: new Date('2026-12-01T09:51:00Z'),
      },
    ],
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  hoisted.resolvePortalAccessForRequest.mockResolvedValue({ granted: true })
  hoisted.getStatusSettings.mockResolvedValue({
    enabled: true,
    audience: 'public',
    allowedSegmentIds: [],
    messengerBanner: 'all',
  })
  hoisted.isFeatureEnabled.mockResolvedValue(true)
  hoisted.policyActorFromAuth.mockResolvedValue(visitor)
  hoisted.listActiveStatusIncidents.mockResolvedValue([])
})

describe('runGetWidgetStatusBanner', () => {
  it('returns the active items, most severe first, serialized', async () => {
    hoisted.listActiveStatusIncidents.mockResolvedValue([
      active('minor', 'minor'),
      active('major', 'major'),
    ])

    expect(await runGetWidgetStatusBanner(widgetAuth)).toEqual({
      items: [
        {
          id: 'major',
          kind: 'incident',
          title: 'Title major',
          impact: 'major',
          latestUpdate: 'Update major',
          updatedAt: '2026-12-01T09:51:00.000Z',
        },
        expect.objectContaining({ id: 'minor', updatedAt: '2026-12-01T09:51:00.000Z' }),
      ],
    })
  })

  it('reads as the widget caller, not the cookie session', async () => {
    await runGetWidgetStatusBanner(widgetAuth)
    expect(hoisted.policyActorFromAuth).toHaveBeenCalledWith(widgetAuth)
    expect(hoisted.getOptionalAuth).not.toHaveBeenCalled()
    expect(hoisted.listActiveStatusIncidents).toHaveBeenCalledWith(visitor)
  })

  it('returns nothing when everything is operational', async () => {
    expect(await runGetWidgetStatusBanner(widgetAuth)).toBeNull()
  })

  it('returns nothing when the only active incident has no impact', async () => {
    hoisted.listActiveStatusIncidents.mockResolvedValue([active('quiet', 'none')])
    expect(await runGetWidgetStatusBanner(widgetAuth)).toBeNull()
  })

  it('returns nothing, without reading incidents, when the portal turns the caller away', async () => {
    hoisted.resolvePortalAccessForRequest.mockResolvedValue({ granted: false })
    hoisted.listActiveStatusIncidents.mockResolvedValue([active('major', 'major')])
    expect(await runGetWidgetStatusBanner(widgetAuth)).toBeNull()
    expect(hoisted.listActiveStatusIncidents).not.toHaveBeenCalled()
  })

  it('returns nothing when the status page is switched off', async () => {
    hoisted.isFeatureEnabled.mockResolvedValue(false)
    hoisted.listActiveStatusIncidents.mockResolvedValue([active('major', 'major')])
    expect(await runGetWidgetStatusBanner(widgetAuth)).toBeNull()
    expect(hoisted.listActiveStatusIncidents).not.toHaveBeenCalled()
  })

  it('returns nothing when the status page is unpublished', async () => {
    hoisted.getStatusSettings.mockResolvedValue({
      enabled: false,
      audience: 'public',
      allowedSegmentIds: [],
    })
    hoisted.listActiveStatusIncidents.mockResolvedValue([active('major', 'major')])
    expect(await runGetWidgetStatusBanner(widgetAuth)).toBeNull()
  })

  it('returns nothing to an anonymous visitor when the page is for signed-in users', async () => {
    hoisted.getStatusSettings.mockResolvedValue({
      enabled: true,
      audience: 'authenticated',
      allowedSegmentIds: [],
      messengerBanner: 'all',
    })
    hoisted.policyActorFromAuth.mockResolvedValue({
      principalId: null,
      role: null,
      principalType: 'anonymous',
      segmentIds: new Set(),
    })
    hoisted.listActiveStatusIncidents.mockResolvedValue([active('major', 'major')])
    expect(await runGetWidgetStatusBanner(null)).toBeNull()
    expect(hoisted.listActiveStatusIncidents).not.toHaveBeenCalled()
  })

  it('returns nothing to a visitor outside the segments a private page allows', async () => {
    hoisted.getStatusSettings.mockResolvedValue({
      enabled: true,
      audience: 'segments',
      allowedSegmentIds: ['segment_beta'],
      messengerBanner: 'all',
    })
    hoisted.listActiveStatusIncidents.mockResolvedValue([active('major', 'major')])
    expect(await runGetWidgetStatusBanner(widgetAuth)).toBeNull()
  })

  it('shows the banner to a visitor inside the allowed segments', async () => {
    hoisted.getStatusSettings.mockResolvedValue({
      enabled: true,
      audience: 'segments',
      allowedSegmentIds: ['segment_beta'],
      messengerBanner: 'all',
    })
    hoisted.policyActorFromAuth.mockResolvedValue({
      ...visitor,
      segmentIds: new Set(['segment_beta']),
    })
    hoisted.listActiveStatusIncidents.mockResolvedValue([active('major', 'major')])
    expect((await runGetWidgetStatusBanner(widgetAuth))?.items[0].id).toBe('major')
  })

  describe('the workspace banner setting', () => {
    function withSetting(messengerBanner: string) {
      hoisted.getStatusSettings.mockResolvedValue({
        enabled: true,
        audience: 'public',
        allowedSegmentIds: [],
        messengerBanner,
      })
    }

    it('shows only major and critical incidents on "major_critical"', async () => {
      withSetting('major_critical')
      hoisted.listActiveStatusIncidents.mockResolvedValue([
        active('minor', 'minor'),
        active('maint', 'maintenance'),
        active('critical', 'critical'),
      ])
      const banner = await runGetWidgetStatusBanner(widgetAuth)
      expect(banner?.items.map((item) => item.id)).toEqual(['critical'])
    })

    it('returns nothing on "major_critical" while only minor items are active', async () => {
      withSetting('major_critical')
      hoisted.listActiveStatusIncidents.mockResolvedValue([active('minor', 'minor')])
      expect(await runGetWidgetStatusBanner(widgetAuth)).toBeNull()
    })

    it('returns nothing, without reading incidents, when the banner is off', async () => {
      withSetting('off')
      hoisted.listActiveStatusIncidents.mockResolvedValue([active('critical', 'critical')])
      expect(await runGetWidgetStatusBanner(widgetAuth)).toBeNull()
      expect(hoisted.listActiveStatusIncidents).not.toHaveBeenCalled()
    })
  })
})
