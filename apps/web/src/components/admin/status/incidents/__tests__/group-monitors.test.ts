import { describe, expect, it } from 'vitest'
import { createElement, Fragment, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createIntl } from 'react-intl'
import { groupMonitorsLine } from '../group-monitors'

type Group = NonNullable<Parameters<typeof groupMonitorsLine>[1]>

const intl = createIntl({ locale: 'en', messages: {}, onError: () => {} })

const markup = (node: ReactNode) => renderToStaticMarkup(createElement(Fragment, null, node))
/** The markup's text: tags removed until none are left. */
const text = (node: ReactNode) => {
  let out = markup(node)
  let before: string
  do {
    before = out
    out = out.replace(/<[^>]*>/g, '')
  } while (out !== before)
  return out
}

const monitor = (id: string, name: string, endedAt: string | null = null) => ({
  downtimeId: id as Group['monitors'][number]['downtimeId'],
  componentId: `status_component_${id}` as Group['monitors'][number]['componentId'],
  monitorName: name,
  publicName: name.replace(' health', ''),
  state: 'not_posted' as const,
  endedAt,
  rootCause: null,
  downStatus: 'major_outage' as const,
})

describe('groupMonitorsLine', () => {
  it('names the other monitors still down and those up again, by Friendly name', () => {
    const group: Group = {
      draftId: 'status_group_draft_g1' as Group['draftId'],
      name: 'Payments',
      monitors: [
        monitor('d1', 'Checkout health'),
        monitor('d2', 'Cards health'),
        monitor('d3', 'Refunds health'),
        monitor('d4', 'Payouts health', '2026-12-02T09:50:00.000Z'),
      ],
    }
    const line = groupMonitorsLine(intl, group, 'd1')
    expect(text(line)).toBe('Also down: Cards health and Refunds health · Up again: Payouts health')
    // Each Friendly name reads in its own direction inside the sentence.
    expect(markup(line)).toContain('<span class="written">Cards health</span>')
    expect(markup(line)).toContain('<span class="written">Payouts health</span>')
  })

  it('says nothing for a monitor of its own, or a group of one', () => {
    expect(groupMonitorsLine(intl, null, 'd1')).toBeNull()
    const alone: Group = {
      draftId: 'status_group_draft_g1' as Group['draftId'],
      name: 'Payments',
      monitors: [monitor('d1', 'Checkout health')],
    }
    expect(groupMonitorsLine(intl, alone, 'd1')).toBeNull()
  })
})
