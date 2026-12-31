import { describe, it, expect } from 'vitest'
import { decideShortlist } from '../vector-search'

const row = (id: string, eligible = true) => ({ id, eligible })

describe('decideShortlist', () => {
  it('restricts scoring to a full shortlist of usable passages', () => {
    expect(decideShortlist([row('a'), row('b'), row('c')], 3)).toEqual(['a', 'b', 'c'])
  })

  it('scores everything when the index returned fewer than asked', () => {
    expect(decideShortlist([row('a'), row('b')], 3)).toBeNull()
    expect(decideShortlist([], 3)).toBeNull()
  })

  it('scores everything when an unusable passage took a place', () => {
    expect(decideShortlist([row('a'), row('b', false), row('c')], 3)).toBeNull()
  })
})
