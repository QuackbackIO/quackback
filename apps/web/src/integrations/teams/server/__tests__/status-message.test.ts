/**
 * Teams cards for status page events: built from the notice, and nothing at
 * all without one.
 */
import { describe, it, expect } from 'vitest'
import { buildTeamsMessage } from '../message'
import {
  INCIDENT_URL,
  LINKS,
  MAINTENANCE_NOTICE,
  NOTICE,
  STATUS_HOST_LINKS,
  STATUS_NOTICE_EVENT_TYPES,
  statusEvent,
} from '@/lib/server/integrations/__tests__/status-notice-fixtures'

interface Card {
  body: { type: string; text: string }[]
  actions?: { type: string; title: string; url: string }[]
}

function cardOf(type: string, notice = NOTICE, links = LINKS): Card {
  const msg = buildTeamsMessage(statusEvent(type), links, notice)
  return JSON.parse(msg!.attachments[0].content) as Card
}

describe('buildTeamsMessage for status events', () => {
  it.each(STATUS_NOTICE_EVENT_TYPES)('%s posts nothing without a notice', (type) => {
    expect(buildTeamsMessage(statusEvent(type), LINKS)).toBeNull()
    expect(buildTeamsMessage(statusEvent(type), LINKS, null)).toBeNull()
  })

  it.each(STATUS_NOTICE_EVENT_TYPES)('%s posts an adaptive card', (type) => {
    const msg = buildTeamsMessage(statusEvent(type), LINKS, NOTICE)
    expect(msg?.attachments[0].contentType).toBe('application/vnd.microsoft.card.adaptive')
    expect(msg?.body.content).toContain(`<attachment id="${msg?.attachments[0].id}">`)
  })

  it('says what happened, the incident, its state and update, and links its page', () => {
    const card = cardOf('status.incident_created')
    expect(card.body.map((block) => block.text)).toEqual([
      '🚨 New incident',
      'Checkout <is> slow',
      'Investigating · Major impact',
      NOTICE.update,
      'Affected: Checkout, API',
    ])
    expect(card.actions).toEqual([
      { type: 'Action.OpenUrl', title: 'View status page', url: INCIDENT_URL },
    ])
  })

  it("links the status section's own host", () => {
    const card = cardOf('status.incident_created', NOTICE, STATUS_HOST_LINKS)
    expect(card.actions?.[0].url).toBe('https://status.acme.example.com/status/status_incident_1')
  })

  it('shows a maintenance window and leaves out what the notice lacks', () => {
    const card = cardOf('status.maintenance_scheduled', MAINTENANCE_NOTICE)
    expect(card.body.map((block) => block.text)).toEqual([
      '🛠️ Maintenance scheduled',
      'Checkout <is> slow',
      'Scheduled',
      `Window: ${MAINTENANCE_NOTICE.window}`,
    ])
  })
})
