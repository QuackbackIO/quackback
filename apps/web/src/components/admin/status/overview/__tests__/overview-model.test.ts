import { describe, expect, it } from 'vitest'
import { monitorCounts, problemMonitors, suggestedSnooze } from '../overview-model'

const at = (hhmm: string) => new Date(`2026-12-01T${hhmm}:00`)

describe('suggestedSnooze', () => {
  it('is about 30 minutes ahead, rounded to the quarter hour', () => {
    expect(suggestedSnooze(at('09:46'))).toEqual(at('10:15'))
    expect(suggestedSnooze(at('09:41'))).toEqual(at('10:15'))
    expect(suggestedSnooze(at('09:52'))).toEqual(at('10:15'))
    expect(suggestedSnooze(at('09:53'))).toEqual(at('10:30'))
  })

  it('drops seconds and is always at least 20 minutes ahead', () => {
    const now = new Date('2026-12-01T09:37:59')
    const until = suggestedSnooze(now)
    expect(until).toEqual(at('10:00'))
    expect(until.getTime() - now.getTime()).toBeGreaterThanOrEqual(20 * 60_000)
  })
})

const monitor = (
  name: string,
  state: 'up' | 'down' | 'paused' | 'pending' | 'manual',
  status = 'operational'
) => ({ id: name, name, state, status, since: null, rootCause: null })

describe('monitorCounts', () => {
  it('counts each state', () => {
    expect(
      monitorCounts([
        monitor('a', 'up'),
        monitor('b', 'up'),
        monitor('c', 'down'),
        monitor('d', 'paused'),
        monitor('e', 'manual'),
        monitor('f', 'pending'),
      ])
    ).toEqual({ up: 2, down: 1, paused: 1, pending: 1, manual: 1 })
  })
})

describe('problemMonitors', () => {
  it('lists Down monitors and Manual ones not operational, Down first', () => {
    const list = [
      monitor('Website', 'up'),
      monitor('Support desk', 'manual', 'partial_outage'),
      monitor('Docs', 'manual'),
      monitor('Checkout', 'down', 'operational'),
      monitor('Staging', 'paused'),
    ]
    expect(problemMonitors(list).map((m) => m.name)).toEqual(['Checkout', 'Support desk'])
  })
})
