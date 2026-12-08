/**
 * A one-shot cron job (`QUACKBACK_CRON_JOB`) takes an instance lease for its
 * floor check like any other process on a single-database install. It gives
 * the lease up on every way out, so the row does not go on vouching for a
 * process that has exited.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  order: [] as string[],
  job: (async () => true) as () => Promise<boolean>,
}))

vi.mock('@/lib/server/logger', () => {
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), fatal: vi.fn() }
  return { logger: { ...log, child: () => log } }
})
vi.mock('../config', () => ({ config: { isPooledTenancy: false } }))
vi.mock('@/lib/server/cron/fleet-jobs', () => ({
  FLEET_CRON_JOBS: { hourly: {} },
  isFleetCronJobName: (name: string) => name === 'hourly',
  runFleetCronJob: async () => {
    state.order.push('job')
    return state.job()
  },
}))
vi.mock('../upgrade/instance-lease', () => ({
  stopInstanceLease: async () => {
    state.order.push('release')
  },
}))

import { runCronJobAndExit } from '../startup'
import { __resetStartupGateForTests, armFirstFloorCheck } from '../upgrade/startup-gate'

class Exited extends Error {
  constructor(readonly code: number) {
    super(`exit ${code}`)
  }
}
const exit = (code: number): never => {
  state.order.push(`exit ${code}`)
  throw new Exited(code)
}

beforeEach(() => {
  state.order.length = 0
  state.job = async () => true
  // What startup does on a single-database install before the job runs.
  __resetStartupGateForTests()
  armFirstFloorCheck(Promise.resolve())
})

describe('a one-shot cron job and its instance lease', () => {
  it('releases the lease after the job, before it exits 0', async () => {
    await expect(runCronJobAndExit('hourly', exit)).rejects.toMatchObject({ code: 0 })
    expect(state.order).toEqual(['job', 'release', 'exit 0'])
  })

  it('releases the lease when the job reports failure', async () => {
    state.job = async () => false
    await expect(runCronJobAndExit('hourly', exit)).rejects.toMatchObject({ code: 1 })
    expect(state.order).toEqual(['job', 'release', 'exit 1'])
  })

  it('releases the lease when the job throws', async () => {
    state.job = async () => {
      throw new Error('boom')
    }
    await expect(runCronJobAndExit('hourly', exit)).rejects.toMatchObject({ code: 1 })
    expect(state.order).toEqual(['job', 'release', 'exit 1'])
  })

  it('releases the lease when the job name is unknown', async () => {
    await expect(runCronJobAndExit('nope', exit)).rejects.toMatchObject({ code: 1 })
    expect(state.order).toEqual(['release', 'exit 1'])
  })

  it('touches no lease under pooled tenancy, where none is taken', async () => {
    __resetStartupGateForTests()
    await expect(runCronJobAndExit('hourly', exit)).rejects.toMatchObject({ code: 0 })
    expect(state.order).toEqual(['job', 'exit 0'])
  })
})
