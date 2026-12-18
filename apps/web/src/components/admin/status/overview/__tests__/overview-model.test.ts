import { describe, expect, it } from 'vitest'
import { monitorCounts, problemMonitors } from '../overview-model'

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
