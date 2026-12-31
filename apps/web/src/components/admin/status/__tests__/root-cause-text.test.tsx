import { createElement, Fragment, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createIntl } from 'react-intl'
import { describe, expect, it } from 'vitest'
import de from '@/locales/de.json'
import ar from '@/locales/ar.json'
import { rootCauseText } from '../root-cause-text'

const en = createIntl({ locale: 'en', onError: () => {} })
const german = createIntl({ locale: 'de', messages: de })
const arabic = createIntl({ locale: 'ar', messages: ar })

const markup = (node: ReactNode) => renderToStaticMarkup(createElement(Fragment, null, node))

describe('rootCauseText', () => {
  it("draws what an inbound alert sent as the workspace's own text", () => {
    expect(markup(rootCauseText(arabic, 'CPU above 95% on db-1'))).toBe(
      '<span class="written">CPU above 95% on db-1</span>'
    )
  })

  it('draws the state an alert said as written, inside the translated sentence', () => {
    const line = markup(rootCauseText(en, 'The alert said CRITICAL'))
    expect(line).toBe('The alert said <span class="written">CRITICAL</span>')
    expect(markup(rootCauseText(german, 'The alert said CRITICAL'))).toContain(
      '<span class="written">CRITICAL</span>'
    )
  })

  it('words a cause of our own in the teammate language, with nothing marked as written', () => {
    const line = markup(rootCauseText(german, 'Timed out'))
    expect(line).toBe(de['admin.status.monitors.cause.timeout'])
    expect(line).not.toContain('written')
  })
})
