import { describe, expect, it } from 'vitest'
import { createIntl } from 'react-intl'
import { alertRecipientsSummary } from '../monitor-alert-recipients'

const intl = createIntl({ locale: 'en', defaultLocale: 'en', onError: () => {} })
const team = [
  { id: 'principal_ada', name: 'Ada', email: 'ada@example.com' },
  { id: 'principal_bo', name: null, email: 'bo@example.com' },
]

describe('the alert recipients summary on the monitor page', () => {
  it('names the default, Off, and chosen teammates', () => {
    expect(alertRecipientsSummary(intl, null, team)).toBe('Everyone who manages the status page')
    expect(alertRecipientsSummary(intl, [], team)).toBe('Off')
    expect(alertRecipientsSummary(intl, ['principal_ada', 'principal_bo'], team)).toBe(
      'Ada and bo@example.com'
    )
  })

  it('counts teammates it cannot name', () => {
    expect(alertRecipientsSummary(intl, ['principal_ada', 'principal_x'], team)).toBe(
      'Ada and 1 other'
    )
    expect(alertRecipientsSummary(intl, ['principal_x', 'principal_y'], [])).toBe('2 teammates')
  })
})
