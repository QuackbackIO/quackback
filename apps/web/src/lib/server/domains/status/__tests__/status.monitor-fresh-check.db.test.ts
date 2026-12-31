/**
 * The unattended post guard's fresh check asked of the prober, against real
 * Postgres: in process when this process holds the workspace, through the
 * confirming source's row otherwise (the sweep stamps a request, the prober
 * answers it), and a prober that never answers holds the post back and tells
 * the team, once, without making the rest of the tick wait.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StatusComponentId } from '@quackback/ids'
import { testDb } from '@/lib/server/__tests__/db-test-fixture'
import { and, eq, statusComponents, statusMonitorSourceState } from '@/lib/server/db'
import { runEscalationSweep, type EscalationDeps } from '../status.monitor-escalation'
import { runFreshCheck } from '../status.monitor-guard-facts'
import {
  freshCheckWaitMs,
  answerFreshCheck,
  pendingFreshChecks,
  type FreshCheckAnswer,
} from '../prober/prober-fresh-check'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))
vi.mock('@/lib/server/events/scheduler', () => ({
  scheduleDispatch: vi.fn().mockResolvedValue(undefined),
  cancelScheduledDispatch: vi.fn().mockResolvedValue(undefined),
}))

import {
  URL_B,
  addMonitor,
  beginPostTest,
  deps as harnessDeps,
  downtime,
  eventsOfType,
  fixture,
  goDown,
} from './status-monitor-post-harness'

/** The sweep's deps with the real fresh check: no double, the prober asked for real. */
function proberDeps(options: {
  inProcess?: () => Promise<FreshCheckAnswer | null>
  /** Plays the prober on each of the sweep's waits; returns nothing to leave it unanswered. */
  prober?: () => Promise<void>
}) {
  let t = 0
  const sleeps = { count: 0 }
  const deps: EscalationDeps = {
    ...harnessDeps,
    freshCheck: undefined,
    prober: {
      inProcess: options.inProcess ?? (async () => null),
      now: () => t,
      sleep: async (ms) => {
        sleeps.count++
        t += ms
        await options.prober?.()
      },
    },
  }
  return { deps, sleeps }
}

/** The prober for `loc_a`: answers every open request with `outcome`. */
function answering(outcome: FreshCheckAnswer) {
  return async () => {
    for (const request of await pendingFreshChecks('loc_a')) {
      await answerFreshCheck('loc_a', request, outcome)
    }
  }
}

async function sourceRow(componentId: StatusComponentId) {
  const [row] = await testDb
    .select()
    .from(statusMonitorSourceState)
    .where(
      and(
        eq(statusMonitorSourceState.componentId, componentId),
        eq(statusMonitorSourceState.sourceId, 'loc_a')
      )
    )
  return row
}

describe.skipIf(!fixture.available)('the fresh check asked of the prober (real Postgres)', () => {
  let monitor: StatusComponentId

  beforeEach(async () => {
    await beginPostTest()
    monitor = await addMonitor()
  })
  afterEach(() => fixture.rollback())
  afterAll(() => fixture.close())

  it('follows the quorum: one confirming source passing is not enough while the rest still make it', async () => {
    const answers: Record<string, FreshCheckAnswer> = { loc_a: 'up', loc_b: 'down', loc_c: 'down' }
    const deps: EscalationDeps = {
      prober: { inProcess: async (_ws, _id, _rev, sourceId) => answers[sourceId] ?? null },
    }
    const [row] = await testDb
      .select()
      .from(statusComponents)
      .where(eq(statusComponents.id, monitor))
    const sources = ['loc_a', 'loc_b', 'loc_c']
    // Two of three must fail to be Down: two still do.
    expect(await runFreshCheck(row, sources, deps, 2)).toBe('down')
    // All three must: one passes, so it may be Up again.
    expect(await runFreshCheck(row, sources, deps, 3)).toBe('up')
    // Unknown quorum: every source must still fail.
    expect(await runFreshCheck(row, sources, deps, null)).toBe('up')
    answers.loc_a = 'not_checked'
    expect(await runFreshCheck(row, sources, deps, 2)).toBe('down')
    expect(await runFreshCheck(row, sources, deps, 3)).toBe('not_checked')
  })

  it('in process: the prober here answers and nothing is stamped on the row', async () => {
    const dt = await goDown(monitor)
    const inProcess = vi.fn(async () => 'down' as const)
    const { deps } = proberDeps({ inProcess })
    expect(await runEscalationSweep(new Date(dt.postAt!.getTime() + 1_000), deps)).toMatchObject({
      posted: 1,
    })
    expect(inProcess).toHaveBeenCalledTimes(1)
    expect((await sourceRow(monitor)).freshCheckRequestedAt).toBeNull()
  })

  it('through the row: the sweep asks, the prober answers Down, and it posts', async () => {
    const dt = await goDown(monitor)
    const { deps } = proberDeps({ prober: answering('down') })
    expect(await runEscalationSweep(new Date(dt.postAt!.getTime() + 1_000), deps)).toMatchObject({
      posted: 1,
    })
    const row = await sourceRow(monitor)
    expect(row.freshCheckRevision).toBe(0)
    expect(row.freshCheckOutcome).toBe('down')
    expect(row.freshCheckAnsweredAt).not.toBeNull()
    expect(await pendingFreshChecks('loc_a')).toEqual([])
  })

  it('through the row: an Up from the prober holds the post back', async () => {
    const dt = await goDown(monitor)
    const { deps } = proberDeps({ prober: answering('up') })
    expect(await runEscalationSweep(new Date(dt.postAt!.getTime() + 1_000), deps)).toMatchObject({
      blocked: 1,
    })
    expect((await downtime(dt.id)).postBlockedReason).toBe('check_passed')
  })

  it('an answer for another config revision is not taken', async () => {
    const dt = await goDown(monitor)
    const { deps } = proberDeps({
      prober: async () => {
        await testDb
          .update(statusMonitorSourceState)
          .set({ freshCheckRevision: 7 })
          .where(eq(statusMonitorSourceState.componentId, monitor))
        await answering('down')()
      },
    })
    expect(await runEscalationSweep(new Date(dt.postAt!.getTime() + 1_000), deps)).toMatchObject({
      blocked: 1,
    })
    expect((await downtime(dt.id)).postBlockedReason).toBe('not_checked')
  })

  it('no answer in time holds the post, tells the team once, and the next row does not wait', async () => {
    const other = await addMonitor({ checkConfig: { url: URL_B } })
    const first = await goDown(monitor)
    const second = await goDown(other)
    const { deps, sleeps } = proberDeps({})
    const at = new Date(Math.max(first.postAt!.getTime(), second.postAt!.getTime()) + 1_000)

    expect(await runEscalationSweep(at, deps)).toMatchObject({ posted: 0, blocked: 2 })
    expect((await downtime(first.id)).state).toBe('not_posted')
    expect((await downtime(first.id)).postBlockedReason).toBe('not_checked')
    expect((await downtime(second.id)).postBlockedReason).toBe('not_checked')
    // One row waited out the timeout; the other read the source as timed out.
    expect(sleeps.count).toBe(freshCheckWaitMs() / 1_000)
    const blocked = (await eventsOfType('status.monitor_post_blocked')).map((e) => e.payload)
    expect(blocked).toHaveLength(2)
    expect(blocked.every((p) => (p as { reason: string }).reason === 'not_checked')).toBe(true)

    // The next tick asks again, and a prober that answers now lets it post.
    // The wait follows the monitor's own check timeout: a 30 s timeout waits longer.
    expect(freshCheckWaitMs(30_000)).toBeGreaterThan(3 * 30_000)

    const next = proberDeps({ prober: answering('down') })
    expect(await runEscalationSweep(new Date(at.getTime() + 60_000), next.deps)).toMatchObject({
      posted: 2,
    })
  })
})
