import { describe, expect, it } from 'vitest'
import { ROOT_CAUSE_TEXT, fillRootCause } from '../status-root-cause'

describe('fillRootCause', () => {
  it('fills the placeholder with the value', () => {
    expect(fillRootCause(ROOT_CAUSE_TEXT.alertSaid, 'state', 'DOWN')).toBe('The alert said DOWN')
  })

  it('puts in a value holding replacement patterns as it was sent', () => {
    // An inbound alert's state is the sender's words: `$&`, `$'`, `$1` and
    // `$$` are not expanded into the template.
    for (const state of ['$&', "$'", '$`', '$1', '$$', 'down $& now']) {
      expect(fillRootCause(ROOT_CAUSE_TEXT.alertSaid, 'state', state)).toBe(
        `The alert said ${state}`
      )
    }
    expect(fillRootCause(ROOT_CAUSE_TEXT.tlsDetail, 'detail', '$&')).toBe(
      'Certificate problem ($&)'
    )
  })
})
