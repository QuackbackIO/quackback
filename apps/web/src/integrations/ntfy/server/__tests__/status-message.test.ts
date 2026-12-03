/**
 * ntfy pushes for status page events: built from the notice, and nothing at
 * all without one.
 */
import { describe, it, expect } from 'vitest'
import { buildNtfyPayload } from '../message'
import {
  INCIDENT_URL,
  LINKS,
  MAINTENANCE_NOTICE,
  NOTICE,
  STATUS_HOST_LINKS,
  STATUS_NOTICE_EVENT_TYPES,
  statusEvent,
} from '@/lib/server/integrations/__tests__/status-notice-fixtures'

describe('buildNtfyPayload for status events', () => {
  it.each(STATUS_NOTICE_EVENT_TYPES)('%s sends nothing without a notice', (type) => {
    expect(buildNtfyPayload(statusEvent(type), 'alerts', LINKS)).toBeNull()
    expect(buildNtfyPayload(statusEvent(type), 'alerts', LINKS, null)).toBeNull()
  })

  it.each(STATUS_NOTICE_EVENT_TYPES)('%s sends the notice to the topic', (type) => {
    expect(buildNtfyPayload(statusEvent(type), 'alerts', LINKS, NOTICE)?.topic).toBe('alerts')
  })

  it('titles the push, lists the facts and opens the incident page', () => {
    expect(
      buildNtfyPayload(statusEvent('status.incident_created'), 'alerts', LINKS, NOTICE)
    ).toEqual({
      topic: 'alerts',
      title: 'New incident: Checkout <is> slow',
      message: ['Investigating · Major impact', NOTICE.update, 'Affected: Checkout, API'].join(
        '\n'
      ),
      click: INCIDENT_URL,
      tags: ['rotating_light'],
    })
  })

  it("opens the status section's own host", () => {
    const payload = buildNtfyPayload(
      statusEvent('status.incident_created'),
      'alerts',
      STATUS_HOST_LINKS,
      NOTICE
    )
    expect(payload?.click).toBe('https://status.acme.example.com/status/status_incident_1')
  })

  it('shows a maintenance window and leaves out what the notice lacks', () => {
    const payload = buildNtfyPayload(
      statusEvent('status.maintenance_scheduled'),
      'alerts',
      LINKS,
      MAINTENANCE_NOTICE
    )
    expect(payload?.message).toBe(`Scheduled\nWindow: ${MAINTENANCE_NOTICE.window}`)
    expect(payload?.tags).toEqual(['hammer_and_wrench'])
  })
})
