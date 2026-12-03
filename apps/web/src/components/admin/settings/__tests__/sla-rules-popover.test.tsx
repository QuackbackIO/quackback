// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createIntl, IntlProvider } from 'react-intl'
import { renderInEnglish } from '@/test/english-intl'
import de from '@/locales/de.json'
import ar from '@/locales/ar.json'
import { SlaRulesPopover } from '../sla-rules-popover'
import { formatTarget, targetsSummary } from '../sla/sla-words'

afterEach(cleanup)

describe('SlaRulesPopover', () => {
  it('keeps the rules out of the page until the link is opened', async () => {
    const user = userEvent.setup()
    renderInEnglish(<SlaRulesPopover />)
    expect(screen.queryByText(/A conversation carries one active SLA/)).toBeNull()
    await user.click(screen.getByRole('button', { name: 'How SLAs apply' }))
    expect(await screen.findByText(/A conversation carries one active SLA/)).toBeTruthy()
    expect(screen.getByText(/Targets are snapshotted at apply time/)).toBeTruthy()
  })

  it('reads in the teammate language', async () => {
    const user = userEvent.setup()
    render(
      <IntlProvider locale="de" messages={de}>
        <SlaRulesPopover />
      </IntlProvider>
    )
    await user.click(screen.getByRole('button', { name: 'So gelten SLAs' }))
    expect(await screen.findByText(/Eine Unterhaltung hat ein aktives SLA/)).toBeTruthy()
  })
})

describe('an SLA policy row summary', () => {
  const policy = {
    firstResponseTargetSecs: 4 * 3600,
    nextResponseTargetSecs: null,
    timeToCloseTargetSecs: 3 * 86400,
    timeToResolveTargetSecs: 90 * 60,
  }

  it('names each set target and its duration in the teammate language', () => {
    const german = createIntl({ locale: 'de', messages: de })
    expect(targetsSummary(german, policy)).toBe(
      `Erste Antwort ${formatTarget(german, 4 * 3600)} · Schließen ${formatTarget(german, 3 * 86400)} · Lösung ${formatTarget(german, 90 * 60)}`
    )
    expect(formatTarget(german, 4 * 3600)).toMatch(/^4\s?Std\.?$/)
    const arabic = createIntl({ locale: 'ar', messages: ar })
    expect(
      targetsSummary(arabic, {
        firstResponseTargetSecs: null,
        nextResponseTargetSecs: null,
        timeToCloseTargetSecs: null,
      })
    ).toBe('لا أهداف')
  })

  it('reads in English as the policy list showed it', () => {
    const english = createIntl({ locale: 'en', messages: {} })
    expect(targetsSummary(english, policy)).toBe('First response 4h · Close 3d · Resolve 90m')
  })
})
