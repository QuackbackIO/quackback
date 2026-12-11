import { describe, expect, it } from 'vitest'
import { searchSchema } from '../settings.help-center'

describe('the help center settings tab in the URL', () => {
  it('opens Domain by its name, and by its name in older links', () => {
    expect(searchSchema.parse({ tab: 'domain' })).toEqual({ tab: 'domain' })
    expect(searchSchema.parse({ tab: 'domains-languages' })).toEqual({ tab: 'domain' })
    expect(searchSchema.parse({})).toEqual({})
  })

  it('opens General for a tab it does not know', () => {
    expect(searchSchema.parse({ tab: 'nope' }).tab).toBeUndefined()
  })
})
