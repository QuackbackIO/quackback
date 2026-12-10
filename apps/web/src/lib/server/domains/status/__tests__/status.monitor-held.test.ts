/**
 * When a Not posted incident waits for a person: the rule Snooze is judged by
 * and the hold every admin screen shows, so the two always agree.
 */
import { describe, expect, it } from 'vitest'
import { heldForAPerson, lastingHoldOf, shownHold } from '../status.monitor-held'

const upOnce = { checkType: 'http', firstUpAt: new Date('2026-12-01T09:00:00Z') }
const neverUp = { checkType: 'http', firstUpAt: null }
const manual = { checkType: 'manual', firstUpAt: upOnce.firstUpAt }

describe('lastingHoldOf', () => {
  it('follows the post guard: no automatic check, then never Up', () => {
    expect(lastingHoldOf(manual)).toBe('not_monitored')
    expect(lastingHoldOf({ checkType: 'manual', firstUpAt: null })).toBe('not_monitored')
    expect(lastingHoldOf(neverUp)).toBe('never_up')
    expect(lastingHoldOf({ checkType: 'heartbeat', firstUpAt: null })).toBe('never_up')
    expect(lastingHoldOf(upOnce)).toBeNull()
    expect(lastingHoldOf({ checkType: 'inbound', firstUpAt: upOnce.firstUpAt })).toBeNull()
  })
})

describe('heldForAPerson', () => {
  it('keeps a stamped hold that does not clear by itself', () => {
    expect(heldForAPerson('never_up', [upOnce])).toBe('never_up')
    expect(heldForAPerson('paused', [])).toBe('paused')
  })

  it('judges the waiting monitors when nothing lasting is stamped yet', () => {
    expect(heldForAPerson(null, [neverUp])).toBe('never_up')
    expect(heldForAPerson('maintenance', [neverUp])).toBe('never_up')
    expect(heldForAPerson(null, [upOnce])).toBeNull()
    expect(heldForAPerson('not_checked', [upOnce])).toBeNull()
  })

  it('lets a group post while one waiting monitor may pass, and has nothing to judge with none', () => {
    expect(heldForAPerson(null, [neverUp, upOnce])).toBeNull()
    expect(heldForAPerson(null, [neverUp, manual])).toBe('never_up')
    expect(heldForAPerson(null, [])).toBeNull()
  })
})

describe('shownHold', () => {
  it('shows the hold Snooze is refused for, else the stamped one', () => {
    expect(shownHold(null, [neverUp])).toBe('never_up')
    // A never-Up monitor in maintenance is stamped maintenance, but still waits for a person.
    expect(shownHold('maintenance', [neverUp])).toBe('never_up')
    expect(shownHold('maintenance', [upOnce])).toBe('maintenance')
    expect(shownHold(null, [upOnce])).toBeNull()
  })
})
