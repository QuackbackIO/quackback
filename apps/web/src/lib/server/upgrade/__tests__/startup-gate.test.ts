/**
 * The startup gate: what waits for the first floor check, and what a shutdown
 * that begins during it prevents.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  __resetStartupGateForTests,
  armFirstFloorCheck,
  floorCheckArmed,
  instanceLeaseSettled,
  isShuttingDown,
  markShuttingDown,
  startAfterFloorCheck,
} from '../startup-gate'

afterEach(() => {
  __resetStartupGateForTests()
  vi.useRealTimers()
})

describe('startAfterFloorCheck', () => {
  it('starts the work once the floor check has an answer', async () => {
    let checked!: () => void
    const floorChecked = new Promise<void>((resolve) => (checked = resolve))
    const start = vi.fn(() => 'started')
    const result = startAfterFloorCheck(floorChecked, start)
    await Promise.resolve()
    expect(start).not.toHaveBeenCalled()
    checked()
    expect(await result).toBe('started')
    expect(start).toHaveBeenCalledTimes(1)
  })

  it('starts nothing when shutdown began while the check was still running', async () => {
    // SIGTERM during the first tick: the drain ran with nothing to drain. The
    // job worker and the sweeps must not then start just before the exit.
    let checked!: () => void
    const floorChecked = new Promise<void>((resolve) => (checked = resolve))
    const start = vi.fn()
    const result = startAfterFloorCheck(floorChecked, start)
    markShuttingDown()
    expect(isShuttingDown()).toBe(true)
    checked()
    expect(await result).toBeUndefined()
    expect(start).not.toHaveBeenCalled()
  })
})

describe('instanceLeaseSettled', () => {
  it('resolves at once when no check was armed', async () => {
    expect(floorCheckArmed()).toBe(false)
    await expect(instanceLeaseSettled()).resolves.toBeUndefined()
  })

  it('is closed from the moment the check is armed, before anything has loaded', () => {
    armFirstFloorCheck(new Promise<void>(() => {}))
    expect(floorCheckArmed()).toBe(true)
    let settled = false
    void instanceLeaseSettled().then(() => (settled = true))
    return Promise.resolve().then(() => expect(settled).toBe(false))
  })

  it('waits for the first check, then for nothing', async () => {
    vi.useFakeTimers()
    let checked!: () => void
    armFirstFloorCheck(new Promise<void>((resolve) => (checked = resolve)))
    let settled = false
    void instanceLeaseSettled().then(() => (settled = true))
    await vi.advanceTimersByTimeAsync(1_000)
    expect(settled).toBe(false)
    checked()
    await vi.advanceTimersByTimeAsync(1)
    expect(settled).toBe(true)
    // One wait limit for the process, cleared once settled: no timer per request.
    for (let i = 0; i < 50; i++) await instanceLeaseSettled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stops waiting after its limit when the database does not answer', async () => {
    vi.useFakeTimers()
    armFirstFloorCheck(new Promise<void>(() => {}))
    let settled = false
    void instanceLeaseSettled().then(() => (settled = true))
    await vi.advanceTimersByTimeAsync(4_000)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(settled).toBe(true)
  })
})

describe('the module', () => {
  it('imports nothing, so the server entry can load it before the boot checks', () => {
    const source = readFileSync(path.resolve(__dirname, '../startup-gate.ts'), 'utf8')
    expect(source).not.toMatch(/^\s*import\s/m)
    const server = readFileSync(path.resolve(__dirname, '../../../../server.ts'), 'utf8')
    expect(server).toContain("from '@/lib/server/upgrade/startup-gate'")
    expect(server).not.toMatch(/from '@\/lib\/server\/upgrade\/instance-lease'/)
  })

  it('gates both deferred starts in startup on shutdown', () => {
    const startup = readFileSync(path.resolve(__dirname, '../../startup.ts'), 'utf8')
    // Nothing chains heavy work straight onto the floor check any more.
    expect(startup).not.toMatch(/floorChecked\s*\.then\(/)
    expect(startup.match(/startAfterFloorCheck\(floorChecked/g)?.length).toBe(3)
    expect(startup).toMatch(/inProgress = true\s+markShuttingDown\(\)/)
  })

  it('is armed by startup in the same turn, not by the lease module once it has loaded', () => {
    // A request that arrives while the lease module is still loading (it
    // brings the database client and the schema) must already wait.
    const startup = readFileSync(path.resolve(__dirname, '../../startup.ts'), 'utf8')
    expect(startup).toMatch(/if \(!config\.isPooledTenancy\) armFirstFloorCheck\(floorChecked\)/)
    const lease = readFileSync(path.resolve(__dirname, '../instance-lease.ts'), 'utf8')
    expect(lease).not.toContain('armFirstFloorCheck(')
  })
})
