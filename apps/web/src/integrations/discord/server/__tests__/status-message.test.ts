/**
 * Discord messages for status page events: one embed from the notice, and
 * nothing at all without one.
 */
import { describe, it, expect } from 'vitest'
import { buildDiscordMessage } from '../message'
import {
  INCIDENT_URL,
  LINKS,
  MAINTENANCE_NOTICE,
  NOTICE,
  STATUS_HOST_LINKS,
  STATUS_NOTICE_EVENT_TYPES,
  statusEvent,
} from '@/lib/server/integrations/__tests__/status-notice-fixtures'

describe('buildDiscordMessage for status events', () => {
  it.each(STATUS_NOTICE_EVENT_TYPES)('%s posts nothing without a notice', (type) => {
    expect(buildDiscordMessage(statusEvent(type), LINKS)).toBeNull()
    expect(buildDiscordMessage(statusEvent(type), LINKS, null)).toBeNull()
  })

  it.each(STATUS_NOTICE_EVENT_TYPES)('%s posts one embed and no plain content', (type) => {
    const msg = buildDiscordMessage(statusEvent(type), LINKS, NOTICE)
    expect(msg?.content).toBeUndefined()
    expect(msg?.embeds).toHaveLength(1)
  })

  it('titles the embed with the incident, linked to its page, and fields its facts', () => {
    const [embed] = buildDiscordMessage(
      statusEvent('status.incident_created'),
      LINKS,
      NOTICE
    )!.embeds!
    expect(embed).toMatchObject({
      title: 'Checkout <is> slow',
      url: INCIDENT_URL,
      description: NOTICE.update,
      author: { name: '🚨 New incident' },
      color: 0xed4245,
    })
    expect(embed.fields).toEqual([
      { name: 'Status', value: 'Investigating', inline: true },
      { name: 'Impact', value: 'Major impact', inline: true },
      { name: 'Affected', value: 'Checkout, API', inline: false },
    ])
  })

  it("links the status section's own host", () => {
    const [embed] = buildDiscordMessage(
      statusEvent('status.incident_created'),
      STATUS_HOST_LINKS,
      NOTICE
    )!.embeds!
    expect(embed.url).toBe('https://status.acme.example.com/status/status_incident_1')
  })

  it('shows a maintenance window and leaves out what the notice lacks', () => {
    const [embed] = buildDiscordMessage(
      statusEvent('status.maintenance_scheduled'),
      LINKS,
      MAINTENANCE_NOTICE
    )!.embeds!
    expect(embed.description).toBeUndefined()
    expect(embed.fields).toEqual([
      { name: 'Status', value: 'Scheduled', inline: true },
      { name: 'Window', value: MAINTENANCE_NOTICE.window, inline: false },
    ])
  })

  it('colours a resolution green', () => {
    const [embed] = buildDiscordMessage(statusEvent('status.incident_updated'), LINKS, {
      ...NOTICE,
      tone: 'resolved',
    })!.embeds!
    expect(embed.color).toBe(0x57f287)
  })
})
