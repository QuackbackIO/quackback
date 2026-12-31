/**
 * The status page MCP tools: gated like their REST routes. Reading needs
 * read:feedback and status_page.publish or status_page.manage; acting on an
 * incident or scheduling maintenance needs write:feedback and
 * status_page.publish. A refusal from the
 * status domain (already posted, a time out of range) comes back as an error
 * naming it. The status domain itself is stood in for.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CallToolResult } from '@modelcontextprotocol/server'
import { checkedAgainstOutputSchema } from './output-schema-check'

const status = vi.hoisted(() => ({
  postDowntimeGuarded: vi.fn(),
  snoozeDowntime: vi.fn(),
  dismissDowntime: vi.fn(),
  postIncidentUpdate: vi.fn(),
  listStatusIncidents: vi.fn(),
  findStatusComponentRow: vi.fn(),
  listStatusComponentGroupsWithComponents: vi.fn(),
  listUngroupedStatusComponents: vi.fn(),
  listMonitorHealth: vi.fn(),
  getMonitorDetail: vi.fn(),
  listOpenNotPosted: vi.fn(),
  listIncidentHistory: vi.fn(),
  createMaintenanceWindow: vi.fn(),
}))

vi.mock('@/lib/server/domains/status', () => status)
vi.mock('@/lib/server/domains/status/status.monitor-health', () => ({
  listMonitorHealth: status.listMonitorHealth,
  getMonitorDetail: status.getMonitorDetail,
}))
vi.mock('@/lib/server/domains/status/status.incident-admin', () => ({
  listOpenNotPosted: status.listOpenNotPosted,
}))
vi.mock('@/lib/server/domains/status/status.incident-history', () => ({
  listIncidentHistory: status.listIncidentHistory,
}))
vi.mock('@/lib/server/mcp/tool-call-audit', () => ({ recordMcpToolCall: async () => {} }))

import { registerStatusTools } from '../status'
import type { McpAuthContext } from '../../types'

type Handler = (args: Record<string, unknown>) => Promise<CallToolResult>

const ALL_SCOPES = ['read:feedback', 'write:feedback']
const PUBLISH = 'status_page.publish'

function tools(permissions: string[], scopes: string[] = ALL_SCOPES): Map<string, Handler> {
  const handlers = new Map<string, Handler>()
  registerStatusTools(
    {
      registerTool: (name: string, config: unknown, handler: Handler) =>
        handlers.set(name, checkedAgainstOutputSchema(config, handler)),
    } as never,
    {
      principalId: 'principal_lead',
      name: 'Lead',
      role: 'member',
      permissions: new Set(permissions),
      authMethod: 'oauth',
      scopes,
    } as unknown as McpAuthContext
  )
  return handlers
}

const text = (result: CallToolResult) => (result.content[0] as { text: string }).text
const body = (result: CallToolResult) => JSON.parse(text(result))

const DOWNTIME = 'status_downtime_01h455vb4pex5vsknk084sn02q'
const MONITOR = 'status_component_01h455vb4pex5vsknk084sn02q'
const INCIDENT = 'status_incident_01h455vb4pex5vsknk084sn02q'

beforeEach(() => {
  vi.clearAllMocks()
  status.listStatusComponentGroupsWithComponents.mockResolvedValue([
    {
      id: 'status_group_1',
      name: 'Core',
      components: [
        {
          id: MONITOR,
          name: 'Acme API',
          groupId: 'status_group_1',
          checkType: 'http',
          visibility: 'everyone',
          status: 'operational',
        },
      ],
    },
  ])
  status.listUngroupedStatusComponents.mockResolvedValue([
    {
      id: 'status_component_manual',
      name: 'Billing',
      groupId: null,
      checkType: 'manual',
      visibility: 'everyone',
      status: 'operational',
    },
  ])
  status.listMonitorHealth.mockResolvedValue({
    monitors: [
      {
        componentId: MONITOR,
        state: 'down',
        since: '2026-12-02T09:00:00.000Z',
        uptime24h: 98.5,
        openDowntime: { id: DOWNTIME, state: 'not_posted', postAt: '2026-12-02T09:10:00.000Z' },
      },
    ],
  })
})

describe('reading monitors and incidents', () => {
  it('list_monitors gives each monitor its state now; manual ones have none', async () => {
    const result = await tools([PUBLISH]).get('list_monitors')!({})
    expect(result.isError).toBeFalsy()
    const { monitors } = body(result)
    expect(monitors).toEqual([
      expect.objectContaining({ id: MONITOR, group: 'Core', state: 'down', uptime24h: 98.5 }),
      expect.objectContaining({ id: 'status_component_manual', state: null }),
    ])
    expect(monitors[0].openDowntime.id).toBe(DOWNTIME)
  })

  it('reads with either status permission, and refuses without one or without the scope', async () => {
    expect((await tools(['status_page.manage']).get('list_monitors')!({})).isError).toBeFalsy()
    const noPermission = await tools([]).get('list_monitors')!({})
    expect(noPermission.isError).toBe(true)
    expect(text(noPermission)).toContain("'status_page.publish'")
    const noScope = await tools([PUBLISH], ['read:chat']).get('list_monitors')!({})
    expect(noScope.isError).toBe(true)
    expect(text(noScope)).toContain('read:feedback')
    expect(status.listMonitorHealth).toHaveBeenCalledTimes(1)
  })

  it('get_monitor gives its uptime and recent downtimes, and names an unknown id', async () => {
    status.findStatusComponentRow.mockResolvedValue({
      id: MONITOR,
      name: 'Acme API',
      groupId: null,
      checkType: 'http',
      visibility: 'everyone',
      status: 'operational',
      pausedAt: null,
    })
    status.getMonitorDetail.mockResolvedValue({
      health: { state: 'up', since: null, lastCheckedAt: null, openDowntime: null },
      uptime: { d1: 100, d7: 99.9, d30: 99.5 },
      avgLatency24h: 120,
      downtimes: [{ id: DOWNTIME, startedAt: '2026-11-30T10:00:00.000Z', state: 'posted' }],
    })
    const result = await tools([PUBLISH]).get('get_monitor')!({ monitor_id: MONITOR })
    expect(body(result)).toMatchObject({
      monitor: { id: MONITOR },
      state: 'up',
      uptime: { d30: 99.5 },
      downtimes: [{ id: DOWNTIME }],
    })

    status.findStatusComponentRow.mockResolvedValue(null)
    const missing = await tools([PUBLISH]).get('get_monitor')!({ monitor_id: MONITOR })
    expect(missing.isError).toBe(true)
    expect(text(missing)).toContain('NOT_FOUND')
  })

  it('list_status_incidents shows Not posted outages, open incidents and history', async () => {
    status.listOpenNotPosted.mockResolvedValue({
      items: [
        {
          id: DOWNTIME,
          componentId: MONITOR,
          monitorName: 'Acme API health',
          publicName: 'Acme API',
          startedAt: '2026-12-02T09:00:00.000Z',
          rootCause: 'HTTP 503',
          postAt: '2026-12-02T09:10:00.000Z',
          postBlockedReason: null,
          snoozedUntil: null,
          publishMode: 'confirm_first',
          subscriberCount: 3,
        },
      ],
      notPostedLast7d: 0,
    })
    const notPosted = body(
      await tools([PUBLISH]).get('list_status_incidents')!({ view: 'not_posted' })
    )
    expect(notPosted.incidents[0]).toMatchObject({
      downtimeId: DOWNTIME,
      postAt: expect.any(String),
    })

    status.listStatusIncidents.mockResolvedValue({
      items: [
        {
          id: INCIDENT,
          title: 'Acme API is down',
          status: 'investigating',
          impact: 'critical',
          startedAt: new Date('2026-12-02T09:00:00Z'),
          resolvedAt: null,
          affectedComponents: [{ componentId: MONITOR, name: 'Acme API' }],
          updates: [{ body: 'Looking into it.' }],
        },
      ],
      nextCursor: null,
      hasMore: false,
    })
    const open = body(await tools([PUBLISH]).get('list_status_incidents')!({ view: 'open' }))
    expect(open.incidents[0]).toMatchObject({
      id: INCIDENT,
      latestUpdate: 'Looking into it.',
    })
    expect(status.listStatusIncidents).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'incident', state: 'active' })
    )

    status.listIncidentHistory.mockResolvedValue({
      items: [
        {
          type: 'incident',
          sortAt: '2026-12-01T09:00:00.000Z',
          incident: { id: INCIDENT, title: 'Acme API is down', status: 'resolved' },
        },
        {
          type: 'downtime',
          sortAt: '2026-11-30T09:00:00.000Z',
          downtime: { id: DOWNTIME, monitorName: 'Acme API health', state: 'dismissed' },
        },
      ],
      nextCursor: 'next',
      hasMore: true,
    })
    const history = body(
      await tools([PUBLISH]).get('list_status_incidents')!({ view: 'history', limit: 5 })
    )
    expect(status.listIncidentHistory).toHaveBeenCalledWith({ cursor: undefined, limit: 5 })
    expect(history).toMatchObject({
      incidents: [
        { id: INCIDENT, posted: true, status: 'resolved' },
        { id: DOWNTIME, posted: false, downtimeId: DOWNTIME, state: 'dismissed' },
      ],
      nextCursor: 'next',
      hasMore: true,
    })
  })
})

describe('acting on incidents', () => {
  it('post, snooze and dismiss act as the caller', async () => {
    status.postDowntimeGuarded.mockResolvedValue({
      ok: true,
      incidentId: INCIDENT,
      emailed: true,
    })
    status.snoozeDowntime.mockResolvedValue({ ok: true })
    status.dismissDowntime.mockResolvedValue({ ok: true })
    const t = tools([PUBLISH])

    expect(body(await t.get('post_status_incident')!({ downtime_id: DOWNTIME }))).toEqual({
      ok: true,
      incidentId: INCIDENT,
      emailed: true,
    })
    // No person is looking: Post goes through the unattended post guard.
    expect(status.postDowntimeGuarded).toHaveBeenCalledWith(DOWNTIME, {
      notifySubscribers: undefined,
    })
    await t.get('snooze_status_incident')!({
      downtime_id: DOWNTIME,
      until: '2026-12-02T10:15:00Z',
    })
    expect(status.snoozeDowntime).toHaveBeenCalledWith(
      DOWNTIME,
      'principal_lead',
      new Date('2026-12-02T10:15:00Z')
    )
    await t.get('dismiss_status_incident')!({ downtime_id: DOWNTIME })
    expect(status.dismissDowntime).toHaveBeenCalledWith(DOWNTIME, 'principal_lead')
  })

  it('refuses an id of the wrong kind before acting', async () => {
    const result = await tools([PUBLISH]).get('post_status_incident')!({ downtime_id: MONITOR })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('Invalid downtime_id format')
    expect(status.postDowntimeGuarded).not.toHaveBeenCalled()
  })

  it('names the status domain refusal', async () => {
    status.postDowntimeGuarded.mockResolvedValue({
      ok: false,
      code: 'ALREADY_POSTED',
      message: 'Already posted at 09:51',
      postedAt: new Date(),
    })
    const result = await tools([PUBLISH]).get('post_status_incident')!({
      downtime_id: DOWNTIME,
    })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('Already posted at 09:51 (code: ALREADY_POSTED)')
  })

  it('names the guard hold and its reason when the post is BLOCKED', async () => {
    status.postDowntimeGuarded.mockResolvedValue({
      ok: false,
      code: 'BLOCKED',
      reason: 'check_passed',
      postAt: null,
      message: 'Not posted: a fresh check passed.',
    })
    const result = await tools([PUBLISH]).get('post_status_incident')!({
      downtime_id: DOWNTIME,
    })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('Not posted: a fresh check passed. Reason: check_passed')
    expect(text(result)).toContain('(code: BLOCKED)')
  })

  it('names the hold and its reason when a Snooze is refused as HELD', async () => {
    status.snoozeDowntime.mockResolvedValue({
      ok: false,
      code: 'HELD',
      reason: 'never_up',
      message: 'This incident does not post by itself, so there is nothing to snooze.',
    })
    const result = await tools([PUBLISH]).get('snooze_status_incident')!({
      downtime_id: DOWNTIME,
      until: '2026-12-01T10:00:00Z',
    })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('nothing to snooze. Reason: never_up')
    expect(text(result)).toContain('(code: HELD)')
  })

  it('add_status_incident_update posts the update as the caller', async () => {
    status.postIncidentUpdate.mockResolvedValue({
      id: INCIDENT,
      status: 'resolved',
      updates: [{}, {}],
    })
    const result = await tools([PUBLISH]).get('add_status_incident_update')!({
      incident_id: INCIDENT,
      status: 'resolved',
      body: 'Fixed.',
    })
    expect(body(result)).toEqual({ id: INCIDENT, status: 'resolved', updates: 2 })
    expect(status.postIncidentUpdate).toHaveBeenCalledWith(
      INCIDENT,
      { status: 'resolved', body: 'Fixed.', notifySubscribers: undefined },
      { principalId: 'principal_lead' }
    )
  })

  it('refuses every incident action without status_page.publish, manage included', async () => {
    const t = tools(['status_page.manage'])
    for (const [name, args] of [
      ['post_status_incident', { downtime_id: DOWNTIME }],
      ['snooze_status_incident', { downtime_id: DOWNTIME, until: '2026-12-02T10:15:00Z' }],
      ['dismiss_status_incident', { downtime_id: DOWNTIME }],
      ['add_status_incident_update', { incident_id: INCIDENT, status: 'resolved', body: 'x' }],
    ] as const) {
      const result = await t.get(name)!(args)
      expect(result.isError, name).toBe(true)
      expect(text(result)).toContain("'status_page.publish'")
    }
    expect(status.postDowntimeGuarded).not.toHaveBeenCalled()
    expect(status.snoozeDowntime).not.toHaveBeenCalled()
    expect(status.dismissDowntime).not.toHaveBeenCalled()
    expect(status.postIncidentUpdate).not.toHaveBeenCalled()
  })

  it('refuses an incident action to a credential without write:feedback', async () => {
    const result = await tools([PUBLISH], ['read:feedback']).get('dismiss_status_incident')!({
      downtime_id: DOWNTIME,
    })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('write:feedback')
  })
})

describe('scheduling maintenance', () => {
  const WINDOW = {
    id: 'status_window_01h455vb4pex5vsknk084sn02q',
    title: 'Database upgrade',
    message: 'Writes pause for a few minutes.',
    componentIds: [MONITOR],
    monitors: [{ id: MONITOR, name: 'Acme API' }],
    postOnStatusPage: true,
    startsOn: '2026-12-05',
    startTime: '02:00',
    timezone: 'Europe/London',
    durationMinutes: 30,
    repeat: 'none',
    repeatDays: [],
    pausedAt: null,
    state: 'upcoming',
    occurrenceStartAt: new Date('2026-12-05T02:00:00Z'),
    occurrenceEndAt: new Date('2026-12-05T02:30:00Z'),
    lastEndedAt: null,
    incidentId: INCIDENT,
  }

  it('create_maintenance_window creates the window as the caller, with the REST defaults', async () => {
    status.createMaintenanceWindow.mockResolvedValue(WINDOW)
    const result = await tools([PUBLISH]).get('create_maintenance_window')!({
      title: 'Database upgrade',
      message: 'Writes pause for a few minutes.',
      monitor_ids: [MONITOR],
      starts_on: '2026-12-05',
      start_time: '02:00',
      timezone: 'Europe/London',
      duration_minutes: 30,
    })
    expect(result.isError).toBeFalsy()
    expect(status.createMaintenanceWindow).toHaveBeenCalledWith(
      {
        title: 'Database upgrade',
        message: 'Writes pause for a few minutes.',
        componentIds: [MONITOR],
        postOnStatusPage: true,
        startsOn: '2026-12-05',
        startTime: '02:00',
        timezone: 'Europe/London',
        durationMinutes: 30,
        repeat: 'none',
        repeatDays: [],
      },
      { principalId: 'principal_lead' }
    )
    expect(body(result)).toEqual({
      id: WINDOW.id,
      title: 'Database upgrade',
      monitorIds: [MONITOR],
      postOnStatusPage: true,
      repeat: 'none',
      state: 'upcoming',
      nextStartAt: '2026-12-05T02:00:00.000Z',
      nextEndAt: '2026-12-05T02:30:00.000Z',
      incidentId: INCIDENT,
    })
  })

  it('refuses a monitor id of the wrong kind before creating', async () => {
    const result = await tools([PUBLISH]).get('create_maintenance_window')!({
      title: 'Database upgrade',
      monitor_ids: [DOWNTIME],
      starts_on: '2026-12-05',
      start_time: '02:00',
      duration_minutes: 30,
    })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('Invalid monitor_ids format')
    expect(status.createMaintenanceWindow).not.toHaveBeenCalled()
  })

  it('names the status domain refusal', async () => {
    const { ValidationError } = await import('@/lib/shared/errors')
    status.createMaintenanceWindow.mockRejectedValue(
      new ValidationError(
        'VALIDATION_ERROR',
        'This window ends in the past. Choose a later date or time.'
      )
    )
    const result = await tools([PUBLISH]).get('create_maintenance_window')!({
      title: 'Database upgrade',
      monitor_ids: [MONITOR],
      starts_on: '2020-01-01',
      start_time: '02:00',
      duration_minutes: 30,
    })
    expect(result.isError).toBe(true)
    expect(text(result)).toContain('This window ends in the past')
  })

  it('needs status_page.publish and write:feedback, as the REST endpoint does', async () => {
    const args = {
      title: 'Database upgrade',
      monitor_ids: [MONITOR],
      starts_on: '2026-12-05',
      start_time: '02:00',
      duration_minutes: 30,
    }
    const manageOnly = await tools(['status_page.manage']).get('create_maintenance_window')!(args)
    expect(manageOnly.isError).toBe(true)
    expect(text(manageOnly)).toContain("'status_page.publish'")
    const readOnly = await tools([PUBLISH], ['read:feedback']).get('create_maintenance_window')!(
      args
    )
    expect(readOnly.isError).toBe(true)
    expect(text(readOnly)).toContain('write:feedback')
    expect(status.createMaintenanceWindow).not.toHaveBeenCalled()
  })
})
