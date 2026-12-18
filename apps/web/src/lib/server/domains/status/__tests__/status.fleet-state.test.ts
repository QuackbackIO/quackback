/**
 * A refused per-fleet feature is logged again every minute while it lasts,
 * not once per process, and is reported until its table answers.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

const errors = vi.hoisted(() => [] as unknown[][])
vi.mock('@/lib/server/workspaces/registry', () => ({ getControlSql: () => null }))
vi.mock('@/lib/server/logger', () => {
  const child = { error: (...args: unknown[]) => errors.push(args), warn: () => {} }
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

describe('the minute check for per-fleet uptime tables', () => {
  afterEach(async () => {
    const { stopFleetStateChecks } = await import('../status.fleet-state-check')
    stopFleetStateChecks()
    clearFleetStateRefusal('ingestLiveness')
    clearFleetStateRefusal('breakers')
    errors.length = 0
    vi.unstubAllEnvs()
    vi.useRealTimers()
  })

  /** A registry that holds the tables in `present`, answering the check's one query. */
  function registry(present: Set<string>) {
    return (() => async (_strings: TemplateStringsArray, tables: string[]) =>
      tables.map((name) => ({ name, present: present.has(name) }))) as never
  }

  it('runs at start and every minute with a fleet id, setting and clearing the refusals', async () => {
    vi.useFakeTimers()
    vi.stubEnv('QUACKBACK_TENANCY', 'pooled')
    vi.stubEnv('QUACKBACK_FLEET_ID', 'fleet-a')
    const present = new Set(['cp_status_fleet_ingest_liveness'])
    const { startFleetStateChecks } = await import('../status.fleet-state-check')
    startFleetStateChecks(registry(present))
    await vi.advanceTimersByTimeAsync(0)
    expect(fleetStateRefusals()).toEqual(['breakers'])
    expect(errors).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(60_000)
    expect(errors).toHaveLength(2)

    present.add('cp_monitor_fleet_breakers')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fleetStateRefusals()).toEqual([])
    expect(errors).toHaveLength(2)
  })

  it('checks nothing without a fleet id', async () => {
    vi.useFakeTimers()
    vi.stubEnv('QUACKBACK_TENANCY', 'pooled')
    vi.stubEnv('QUACKBACK_FLEET_ID', '')
    const { startFleetStateChecks } = await import('../status.fleet-state-check')
    startFleetStateChecks(registry(new Set()))
    await vi.advanceTimersByTimeAsync(120_000)
    expect(fleetStateRefusals()).toEqual([])
  })
})
