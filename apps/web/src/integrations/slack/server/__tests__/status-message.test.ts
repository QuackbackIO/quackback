/**
 * Slack messages for status page events: built from the notice, and nothing
 * at all without one.
 */
import { describe, it, expect } from 'vitest'
import { buildSlackMessage } from '../message'
import {
  INCIDENT_URL,
  LINKS,
  MAINTENANCE_NOTICE,
  NOTICE,
  STATUS_HOST_LINKS,
  STATUS_NOTICE_EVENT_TYPES,
  statusEvent,
} from '@/lib/server/integrations/__tests__/status-notice-fixtures'

type Block = { type: string; text?: { text: string }; elements?: { text: string }[] }

function blocksOf(type: string, notice = NOTICE, links = LINKS): Block[] {
  return buildSlackMessage(statusEvent(type), links, notice)!.blocks as Block[]
}

describe('buildSlackMessage for status events', () => {
  it.each(STATUS_NOTICE_EVENT_TYPES)('%s posts nothing without a notice', (type) => {
    expect(buildSlackMessage(statusEvent(type), LINKS)).toBeNull()
    expect(buildSlackMessage(statusEvent(type), LINKS, null)).toBeNull()
  })

  it.each(STATUS_NOTICE_EVENT_TYPES)('%s posts the notice', (type) => {
    const msg = buildSlackMessage(statusEvent(type), LINKS, NOTICE)
    expect(msg?.text).toBe('New incident: Checkout <is> slow')
    expect(msg?.blocks).toHaveLength(3)
  })

  it('heads the message, links the incident page and quotes the update', () => {
    const blocks = blocksOf('status.incident_created')
    expect(blocks[0].elements?.[0].text).toBe('🚨 *New incident*')
    expect(blocks[1].text?.text).toBe(
      [
        `> *<${INCIDENT_URL}|Checkout &lt;is&gt; slow>*`,
        '> Investigating · Major impact',
        '> We are looking into it.',
        '> More soon &amp; then some.',
      ].join('\n')
    )
    expect(blocks[2].elements?.[0].text).toBe('Affected: Checkout, API')
  })

  it("links the status section's own host", () => {
    const blocks = blocksOf('status.incident_created', NOTICE, STATUS_HOST_LINKS)
    expect(blocks[1].text?.text).toContain(
      '<https://status.acme.example.com/status/status_incident_1|'
    )
  })

  it('shows a maintenance window and leaves out what the notice lacks', () => {
    const blocks = blocksOf('status.maintenance_scheduled', MAINTENANCE_NOTICE)
    expect(blocks[0].elements?.[0].text).toBe('🛠️ *Maintenance scheduled*')
    expect(blocks[1].text?.text.split('\n')).toEqual([
      `> *<${INCIDENT_URL}|Checkout &lt;is&gt; slow>*`,
      '> Scheduled',
    ])
    expect(blocks[2].elements?.[0].text).toBe(`Window: ${MAINTENANCE_NOTICE.window}`)
  })

  it('drops the context row when there is nothing for it', () => {
    const msg = buildSlackMessage(statusEvent('status.incident_updated'), LINKS, {
      ...NOTICE,
      services: [],
    })
    expect(msg?.blocks).toHaveLength(2)
  })
})
