/**
 * Which status events start a status workflow, and as which trigger. Each
 * trigger fires once per change of state; maintenance and a new monitor's
 * first Up never do.
 */
import { describe, expect, it } from 'vitest'
import { incidentChangeKey } from '@/lib/server/events/status-change'
import type { EventData } from '@/lib/server/events/types'
import { statusEventToWorkflowTrigger } from '../status-trigger'
import { eventToWorkflowTrigger } from '../event-trigger'
import { STATUS_TRIGGER_TYPES, actionFitsTrigger } from '@/lib/shared/workflow-trigger-types'

const event = (type: string, data: Record<string, unknown>) =>
  ({
    id: 'evt_1',
    type,
    timestamp: new Date().toISOString(),
    actor: { type: 'service' },
    data,
  }) as unknown as EventData

describe('monitor delivery identity', () => {
  it('recognises a replay of the same transition, including equivalent timestamps', () => {
    const time = '2026-06-01T16:00:00Z'
    const change = incidentChangeKey(
      event('status.monitor_down', { downtimeId: 'dt_1', confirmedAt: time })
    )
    expect(change).toBeDefined()
    expect(
      incidentChangeKey(
        event('status.monitor_down', {
          downtimeId: 'dt_1',
          confirmedAt: '2026-06-01T17:00:00+01:00',
        })
      )
    ).toBe(change)
    expect(
      incidentChangeKey(event('status.monitor_up', { downtimeId: 'dt_1', endedAt: time }))
    ).not.toBe(change)
    expect(
      incidentChangeKey(event('status.monitor_down', { downtimeId: 'dt_2', confirmedAt: time }))
    ).not.toBe(change)
  })

  it('keeps the event identity without a downtime and a reliable transition time', () => {
    expect(
      incidentChangeKey(event('status.monitor_up', { endedAt: '2026-06-01T16:00:00Z' }))
    ).toBeUndefined()
    expect(incidentChangeKey(event('status.monitor_down', { downtimeId: 'dt_1' }))).toBeUndefined()
    expect(
      incidentChangeKey(event('status.monitor_up', { downtimeId: 'dt_1', endedAt: 'unknown' }))
    ).toBeUndefined()
  })
})

describe('statusEventToWorkflowTrigger', () => {
  it('maps a confirmed Down to "Monitor went down", with its monitor and downtime', () => {
    expect(
      statusEventToWorkflowTrigger(
        event('status.monitor_down', { componentId: 'status_component_1', downtimeId: 'dt_1' })
      )
    ).toMatchObject({
      triggerType: 'status.monitor_down',
      componentIds: ['status_component_1'],
      downtimeId: 'dt_1',
      incidentId: null,
    })
  })

  it('maps a recovery to "Monitor recovered", but not a new monitor\'s first Up', () => {
    expect(
      statusEventToWorkflowTrigger(
        event('status.monitor_up', {
          componentId: 'status_component_1',
          downtimeId: 'dt_1',
          incidentId: 'status_incident_1',
        })
      )
    ).toMatchObject({ triggerType: 'status.monitor_up', incidentId: 'status_incident_1' })
    expect(
      statusEventToWorkflowTrigger(
        event('status.monitor_up', { componentId: 'status_component_1', downtimeId: null })
      )
    ).toBeNull()
  })

  it('maps a published incident to "Incident posted", and never a maintenance window', () => {
    expect(
      statusEventToWorkflowTrigger(
        event('status.incident_created', {
          incident: { id: 'status_incident_1', kind: 'incident', componentIds: ['c1', 'c2'] },
        })
      )
    ).toMatchObject({ triggerType: 'status.incident_posted', componentIds: ['c1', 'c2'] })
    expect(
      statusEventToWorkflowTrigger(
        event('status.incident_created', {
          incident: { id: 'status_incident_1', kind: 'maintenance', componentIds: [] },
        })
      )
    ).toBeNull()
    expect(
      statusEventToWorkflowTrigger(
        event('status.maintenance_scheduled', {
          incident: { id: 'status_incident_1', kind: 'maintenance', componentIds: [] },
        })
      )
    ).toBeNull()
  })

  it('maps the update that resolves an incident to "Incident resolved", once', () => {
    const update = (data: Record<string, unknown>) =>
      statusEventToWorkflowTrigger(
        event('status.incident_updated', {
          incidentId: 'status_incident_1',
          kind: 'incident',
          body: 'x',
          ...data,
        })
      )
    expect(update({ status: 'resolved', previousStatus: 'monitoring' })).toMatchObject({
      triggerType: 'status.incident_resolved',
      incidentId: 'status_incident_1',
    })
    // A past incident's resolution carries no status before it.
    expect(update({ status: 'resolved' })).not.toBeNull()
    expect(update({ status: 'resolved', previousStatus: 'resolved' })).toBeNull()
    expect(update({ status: 'monitoring', previousStatus: 'investigating' })).toBeNull()
    expect(update({ status: 'completed', kind: 'maintenance' })).toBeNull()
  })

  it('leaves every other event, and the conversation mapping, alone', () => {
    expect(
      statusEventToWorkflowTrigger(
        event('conversation.created', { conversation: { id: 'conversation_1' } })
      )
    ).toBeNull()
    expect(
      eventToWorkflowTrigger(
        event('status.monitor_down', { componentId: 'status_component_1', downtimeId: 'dt_1' })
      )
    ).toBeNull()
  })
})

describe('actionFitsTrigger', () => {
  it('keeps each subject to its own actions', () => {
    for (const trigger of STATUS_TRIGGER_TYPES) {
      expect(actionFitsTrigger(trigger, 'notify_team')).toBe(true)
      expect(actionFitsTrigger(trigger, 'send_webhook')).toBe(true)
      expect(actionFitsTrigger(trigger, 'close')).toBe(false)
    }
    expect(actionFitsTrigger('conversation.created', 'notify_team')).toBe(false)
    expect(actionFitsTrigger('conversation.created', 'send_webhook')).toBe(true)
    expect(actionFitsTrigger('status.monitor_down', 'post_status_incident')).toBe(true)
    expect(actionFitsTrigger('status.incident_posted', 'post_status_incident')).toBe(false)
    expect(actionFitsTrigger('status.monitor_up', 'snooze_status_incident')).toBe(false)
  })
})
