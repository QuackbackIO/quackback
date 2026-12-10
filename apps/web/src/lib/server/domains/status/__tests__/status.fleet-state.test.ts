/**
 * A refused per-fleet feature is logged again every minute while it lasts,
 * not once per process, and is reported until its table answers.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

const errors = vi.hoisted(() => [] as unknown[][])
vi.mock('@/lib/server/logger', () => {
  const child = { error: (...args: unknown[]) => errors.push(args) }
  return { logger: { child: () => child } }
})

import {
  clearFleetStateRefusal,
  FLEET_STATE_REFUSAL_LOG_MS,
  fleetStateRefusals,
  refuseFleetState,
} from '../status.fleet-state'

describe('per-fleet uptime state refusals', () => {
  afterEach(() => {
    clearFleetStateRefusal('ingestLiveness')
    clearFleetStateRefusal('breakers')
    errors.length = 0
  })

  it('logs an error at most once a minute while refused, naming the table', () => {
    refuseFleetState('ingestLiveness', 'fleet-a', 0)
    refuseFleetState('ingestLiveness', 'fleet-a', 15_000)
    expect(errors).toHaveLength(1)
    expect(errors[0]![0]).toMatchObject({
      feature: 'ingestLiveness',
      fleet: 'fleet-a',
      table: 'cp_status_fleet_ingest_liveness',
    })
    refuseFleetState('ingestLiveness', 'fleet-a', FLEET_STATE_REFUSAL_LOG_MS)
    expect(errors).toHaveLength(2)
    expect(fleetStateRefusals()).toEqual(['ingestLiveness'])
  })

  it('reports each feature apart, and stops once its table answers', () => {
    refuseFleetState('breakers', 'fleet-a', 0)
    refuseFleetState('ingestLiveness', 'fleet-a', 0)
    expect(fleetStateRefusals()).toEqual(['breakers', 'ingestLiveness'])
    clearFleetStateRefusal('breakers')
    expect(fleetStateRefusals()).toEqual(['ingestLiveness'])
  })
})
