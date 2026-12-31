// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { screen } from '@testing-library/react'
import { renderInEnglish } from '@/test/english-intl'
import {
  TOKEN_EXPIRY_NOTICE_WINDOW_MS,
  isRecentTokenExpiryWarning,
} from '@/lib/shared/widget/token-expiry'
import { WidgetTokenExpiryNotice } from '../widget-token-expiry-notice'

const now = new Date('2026-06-08T12:00:00.000Z')
const ago = (ms: number) => ({ at: new Date(now.getTime() - ms).toISOString() })

describe('isRecentTokenExpiryWarning', () => {
  it('is true for a warning from the last week', () => {
    expect(isRecentTokenExpiryWarning(ago(60_000), now)).toBe(true)
    expect(isRecentTokenExpiryWarning(ago(TOKEN_EXPIRY_NOTICE_WINDOW_MS - 1), now)).toBe(true)
  })

  it('is false once a week has passed', () => {
    expect(isRecentTokenExpiryWarning(ago(TOKEN_EXPIRY_NOTICE_WINDOW_MS), now)).toBe(false)
  })

  it.each([[undefined], [null], [{ at: '' }], [{ at: 'not a date' }]])(
    'is false with no usable time: %j',
    (warning) => {
      expect(isRecentTokenExpiryWarning(warning, now)).toBe(false)
    }
  )
})

describe('WidgetTokenExpiryNotice', () => {
  it('says what to set, and in which unit, after a recent warning', () => {
    renderInEnglish(<WidgetTokenExpiryNotice warning={ago(60_000)} now={now} />)
    const notice = screen.getByTestId('token-expiry-notice')
    expect(notice).toHaveTextContent('had no expiry, or one more than a day away')
    expect(notice).toHaveTextContent('in seconds')
  })

  it('shows nothing when no such token has been seen', () => {
    renderInEnglish(<WidgetTokenExpiryNotice warning={undefined} now={now} />)
    expect(screen.queryByTestId('token-expiry-notice')).toBeNull()
  })

  it('shows nothing once the last one is more than a week old', () => {
    renderInEnglish(
      <WidgetTokenExpiryNotice warning={ago(TOKEN_EXPIRY_NOTICE_WINDOW_MS + 1)} now={now} />
    )
    expect(screen.queryByTestId('token-expiry-notice')).toBeNull()
  })
})
