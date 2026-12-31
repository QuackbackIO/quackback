/**
 * The chat notice for a status event: only what the public status page shows,
 * worded from the event where it carries the words.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { EventData } from '@/lib/server/events/types'
import type { PublicStatusIncident } from '@/lib/server/domains/status/status.types'

const mocks = vi.hoisted(() => ({
  isFeatureEnabled: vi.fn(),
  getStatusSettings: vi.fn(),
  getPublicStatusIncident: vi.fn(),
  planVisibleComponentIds: vi.fn(),
  findComponent: vi.fn(),
}))

vi.mock('@/lib/server/db', () => ({
  db: { query: { statusComponents: { findFirst: mocks.findComponent } } },
  eq: vi.fn(),
  and: vi.fn(),
  isNull: vi.fn(),
  ne: vi.fn(),
  statusComponents: { id: 'id', deletedAt: 'deletedAt', visibility: 'visibility' },
}))
vi.mock('@/lib/server/domains/settings/settings.service', () => ({
  isFeatureEnabled: mocks.isFeatureEnabled,
}))
vi.mock('@/lib/server/domains/settings/settings.status', () => ({
  getStatusSettings: mocks.getStatusSettings,
}))
vi.mock('@/lib/server/domains/status/status.public', () => ({
  getPublicStatusIncident: mocks.getPublicStatusIncident,
}))
vi.mock('@/lib/server/domains/status/status.projection', () => ({
  planVisibleComponentIds: mocks.planVisibleComponentIds,
}))

const { loadStatusNotice } = await import('../status-notice')
const { isStatusNoticeEvent } = await import('../chat-status-notice')

const envelope = {
  id: 'evt_1',
  timestamp: '2026-12-02T09:00:00.000Z',
  actor: { type: 'user' as const },
}

function event(type: string, data: Record<string, unknown>): EventData {
  return { ...envelope, type, data } as unknown as EventData
}

function incident(overrides: Partial<PublicStatusIncident> = {}): PublicStatusIncident {
  return {
    id: 'status_incident_1',
    kind: 'incident',
    title: 'Checkout is slow',
    status: 'monitoring',
    impact: 'major',
    scheduledStartAt: null,
    scheduledEndAt: null,
    startedAt: new Date('2026-12-02T08:00:00Z'),
    resolvedAt: null,
    affectedComponents: [
      { id: 'status_component_1', name: 'Checkout', componentStatus: 'partial_outage' },
    ],
    updates: [
      {
        id: 'status_update_1',
        status: 'investigating',
        body: 'We are looking into it.',
        createdAt: new Date('2026-12-02T08:00:00Z'),
      },
      {
        id: 'status_update_2',
        status: 'monitoring',
        body: 'A fix is out.',
        createdAt: new Date('2026-12-02T08:30:00Z'),
      },
    ],
    ...overrides,
  } as PublicStatusIncident
}

const created = event('status.incident_created', {
  incident: { id: 'status_incident_1', status: 'investigating', componentIds: [] },
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.isFeatureEnabled.mockResolvedValue(true)
  mocks.getStatusSettings.mockResolvedValue({ enabled: true })
  mocks.getPublicStatusIncident.mockResolvedValue(incident())
  mocks.planVisibleComponentIds.mockResolvedValue(null)
  mocks.findComponent.mockResolvedValue({
    id: 'status_component_1',
    segmentIds: [],
    name: 'Checkout health check',
    publicName: 'Checkout',
  })
})

describe('isStatusNoticeEvent', () => {
  it('names the status events and nothing else', () => {
    expect(isStatusNoticeEvent('status.incident_created')).toBe(true)
    expect(isStatusNoticeEvent('status.component_changed')).toBe(true)
    expect(isStatusNoticeEvent('post.created')).toBe(false)
  })
})

describe('loadStatusNotice', () => {
  it('says nothing for an event that is not about the status page', async () => {
    expect(await loadStatusNotice(event('post.created', {}))).toBeNull()
    expect(mocks.getPublicStatusIncident).not.toHaveBeenCalled()
  })

  it('reads the incident as an anonymous viewer of the public page', async () => {
    await loadStatusNotice(created)
    expect(mocks.getPublicStatusIncident).toHaveBeenCalledWith(
      expect.objectContaining({ principalId: null }),
      'status_incident_1'
    )
  })

  it('words a new incident from its first update and the status it was posted with', async () => {
    const notice = await loadStatusNotice(created)
    expect(notice).toEqual({
      tone: 'incident',
      headline: 'New incident',
      title: 'Checkout is slow',
      state: 'Investigating',
      impact: 'Major impact',
      update: 'We are looking into it.',
      services: ['Checkout'],
      window: null,
      path: '/status/status_incident_1',
    })
  })

  it('leaves out an impact of none', async () => {
    mocks.getPublicStatusIncident.mockResolvedValue(incident({ impact: 'none' }))
    expect((await loadStatusNotice(created))?.impact).toBeNull()
  })

  it('says nothing about an incident the public page does not show', async () => {
    mocks.getPublicStatusIncident.mockResolvedValue(null)
    expect(await loadStatusNotice(created)).toBeNull()
  })

  it('says nothing while the status page is unpublished', async () => {
    mocks.isFeatureEnabled.mockResolvedValue(false)
    expect(await loadStatusNotice(created)).toBeNull()

    mocks.isFeatureEnabled.mockResolvedValue(true)
    mocks.getStatusSettings.mockResolvedValue({ enabled: false })
    expect(await loadStatusNotice(created)).toBeNull()
    expect(mocks.getPublicStatusIncident).not.toHaveBeenCalled()
  })

  it('words an update from the event, not from whatever the incident says now', async () => {
    const notice = await loadStatusNotice(
      event('status.incident_updated', {
        incidentId: 'status_incident_1',
        kind: 'incident',
        status: 'identified',
        body: 'The cause is a bad deploy.',
      })
    )
    expect(notice).toMatchObject({
      tone: 'update',
      headline: 'Incident update',
      state: 'Identified',
      update: 'The cause is a bad deploy.',
    })
  })

  it('calls a resolving update a resolution', async () => {
    const notice = await loadStatusNotice(
      event('status.incident_updated', {
        incidentId: 'status_incident_1',
        kind: 'incident',
        status: 'resolved',
        body: 'All clear.',
      })
    )
    expect(notice).toMatchObject({ tone: 'resolved', headline: 'Incident resolved' })
  })

  it('leaves a maintenance update to the window started and completed events', async () => {
    const notice = await loadStatusNotice(
      event('status.incident_updated', {
        incidentId: 'status_incident_1',
        kind: 'maintenance',
        status: 'in_progress',
        body: 'Started.',
      })
    )
    expect(notice).toBeNull()
    expect(mocks.getPublicStatusIncident).not.toHaveBeenCalled()
  })

  it('words scheduled maintenance with its window and no impact', async () => {
    mocks.getPublicStatusIncident.mockResolvedValue(
      incident({
        kind: 'maintenance',
        impact: 'maintenance',
        scheduledStartAt: new Date('2026-12-03T09:00:00Z'),
        scheduledEndAt: new Date('2026-12-03T11:00:00Z'),
      })
    )
    const notice = await loadStatusNotice(
      event('status.maintenance_scheduled', {
        incident: { id: 'status_incident_1', status: 'scheduled', componentIds: [] },
      })
    )
    expect(notice).toMatchObject({
      tone: 'maintenance',
      headline: 'Maintenance scheduled',
      state: 'Scheduled',
      impact: null,
      window: 'Dec 3, 2026, 9:00 AM to Dec 3, 2026, 11:00 AM UTC',
    })
  })

  it('words a window that started or completed from its own update', async () => {
    mocks.getPublicStatusIncident.mockResolvedValue(
      incident({
        kind: 'maintenance',
        impact: 'maintenance',
        updates: [
          {
            id: 'status_update_1',
            status: 'in_progress',
            body: 'This scheduled maintenance is now in progress.',
            createdAt: new Date(),
          },
          { id: 'status_update_2', status: 'completed', body: 'Done.', createdAt: new Date() },
        ] as PublicStatusIncident['updates'],
      })
    )
    const data = { incidentId: 'status_incident_1', title: 'Upgrade', componentIds: [] }
    expect(await loadStatusNotice(event('status.maintenance_started', data))).toMatchObject({
      tone: 'maintenance',
      headline: 'Maintenance started',
      state: 'In progress',
      update: 'This scheduled maintenance is now in progress.',
    })
    expect(await loadStatusNotice(event('status.maintenance_completed', data))).toMatchObject({
      tone: 'resolved',
      headline: 'Maintenance completed',
      state: 'Completed',
      update: 'Done.',
    })
  })

  describe('a service status change', () => {
    const changed = event('status.component_changed', {
      componentId: 'status_component_1',
      componentName: 'Checkout health check',
      previousStatus: 'operational',
      status: 'major_outage',
      source: 'manual',
    })

    // The event carries the Friendly name; chat reads the Name on status page.
    it('names the service by its Name on status page and its move, linking the status page', async () => {
      expect(await loadStatusNotice(changed)).toEqual({
        tone: 'service',
        headline: 'Service status changed',
        title: 'Checkout',
        state: 'Operational → Major outage',
        impact: null,
        update: null,
        services: ['Checkout'],
        window: null,
        path: '/status',
      })
    })

    it('says nothing about a service gated to some segments', async () => {
      mocks.findComponent.mockResolvedValue({
        id: 'status_component_1',
        segmentIds: ['segment_1'],
      })
      expect(await loadStatusNotice(changed)).toBeNull()
    })

    it('says nothing about a deleted service', async () => {
      mocks.findComponent.mockResolvedValue(undefined)
      expect(await loadStatusNotice(changed)).toBeNull()
    })

    it('says nothing about a service the plan hides', async () => {
      mocks.planVisibleComponentIds.mockResolvedValue(['status_component_2'])
      expect(await loadStatusNotice(changed)).toBeNull()
    })
  })
})
