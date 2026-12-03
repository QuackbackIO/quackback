/**
 * The sweep runner's allow-list and clock handling. The sweeps themselves are
 * doubles that record the instant they were given, so a runner that dropped
 * `asOf` (or passed the wall clock) fails here.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const calls: Array<{ job: string; at?: Date }> = []

vi.mock('@/lib/server/db', () => ({ db: { execute: vi.fn() } }))
vi.mock('@/lib/server/domains/sla/sla-breach-sweep-queue', () => ({
  runSlaBreachSweepAt: vi.fn(async (at: Date) => {
    calls.push({ job: 'sla-breach-sweep', at })
    return { recorded: 1, ticketRecorded: 0 }
  }),
}))
vi.mock('@/lib/server/domains/conversation/snooze-sweep-queue', () => ({
  runSnoozeSweepAt: vi.fn(async (at: Date) => {
    calls.push({ job: 'snooze-sweep', at })
    return { woken: 2 }
  }),
}))
vi.mock('@/lib/server/domains/workflows/workflow-sweep-queue', () => ({
  runWorkflowSweepAt: vi.fn(async (at: Date) => {
    calls.push({ job: 'workflow-sweep', at })
  }),
}))
vi.mock('@/lib/server/domains/analytics/analytics-queue', () => ({
  runAnalyticsRefresh: vi.fn(async () => {
    calls.push({ job: 'analytics-refresh' })
  }),
}))
vi.mock('@/lib/server/domains/summary/summary.service', () => ({
  refreshStaleSummaries: vi.fn(async () => {
    calls.push({ job: 'summary-sweep' })
  }),
}))
vi.mock('@/lib/server/domains/merge-suggestions/merge-check.service', () => ({
  sweepMergeSuggestions: vi.fn(async () => {
    calls.push({ job: 'merge-sweep' })
  }),
}))
vi.mock('@/lib/server/email/email-log.retention', () => ({
  runEmailLogRetention: vi.fn(async () => {
    calls.push({ job: 'email-log-retention' })
  }),
}))

vi.mock('@/lib/server/domains/status/status.maintenance', () => ({
  reconcileMaintenanceWindows: vi.fn(async () => {
    calls.push({ job: 'status-maintenance' })
    return { started: 1, completed: 2 }
  }),
}))
vi.mock('@/lib/server/domains/status/status.monitor-escalation', () => ({
  autoPostDowntime: vi.fn(async (id: string, at: Date) => {
    calls.push({ job: `status-escalation:${id}`, at })
    return 'posted'
  }),
}))
vi.mock('@/lib/server/domains/status/status.heartbeat', () => ({
  runHeartbeatSweep: vi.fn(async () => {
    calls.push({ job: 'status-heartbeat' })
    return { down: 1, held: 0 }
  }),
}))
vi.mock('@/lib/server/domains/status/status.service', () => ({
  reconcileStatusNotifications: vi.fn(async () => {
    calls.push({ job: 'status-notify' })
    return 3
  }),
}))

vi.mock('@/lib/server/events/segment-scheduler', () => ({
  segmentEvaluationSchedules: vi.fn(async () => [
    { key: 'seg_a', cron: '0 * * * *', payload: { segmentId: 'seg_a' } },
    { key: 'seg_b', cron: '0 * * * *', payload: { segmentId: 'seg_b' } },
  ]),
  runSegmentEvaluation: vi.fn(async (job: { payload: { segmentId: string } }) => {
    calls.push({ job: `segment-evaluation:${job.payload.segmentId}` })
    if (job.payload.segmentId === 'seg_b') throw new Error('Segment seg_b not found')
  }),
}))

vi.mock('@/lib/server/domains/changelog/changelog.service', () => ({
  reconcileChangelogNotifications: vi.fn(async () => {
    calls.push({ job: 'changelog-notify' })
    return 3
  }),
}))

import { db } from '@/lib/server/db'
import { E2E_SWEEP_NAMES, runE2eSweep } from '../sweeps'

beforeEach(() => {
  calls.length = 0
})

vi.mock('@/lib/server/domains/summary/summary.service', () => ({
  refreshStaleSummaries: vi.fn(async () => {
    calls.push({ job: 'summary-sweep' })
  }),
}))
vi.mock('@/lib/server/domains/merge-suggestions/merge-check.service', () => ({
  sweepMergeSuggestions: vi.fn(async () => {
    calls.push({ job: 'merge-sweep' })
  }),
}))

describe('runE2eSweep', () => {
  it('passes asOf through to the sweep as its clock', async () => {
    const outcome = await runE2eSweep({ job: 'snooze-sweep', asOf: '2030-05-01T10:00:00.000Z' })
    expect(outcome).toEqual({
      ok: true,
      job: 'snooze-sweep',
      asOf: '2030-05-01T10:00:00.000Z',
      result: { woken: 2 },
    })
    expect(calls).toHaveLength(1)
    expect(calls[0].at?.toISOString()).toBe('2030-05-01T10:00:00.000Z')
  })

  it('uses the wall clock when no asOf is given', async () => {
    const before = Date.now()
    await runE2eSweep({ job: 'sla-breach-sweep' })
    const at = calls[0].at!.getTime()
    expect(at).toBeGreaterThanOrEqual(before)
    expect(at).toBeLessThanOrEqual(Date.now())
  })

  it('refuses a name outside the allow-list without running anything', async () => {
    for (const job of ['import', 'export', 'events', '__proto__', 'constructor', '']) {
      const outcome = await runE2eSweep({ job })
      expect(outcome, job).toMatchObject({ ok: false, status: 400 })
    }
    expect(calls).toHaveLength(0)
  })

  it('refuses asOf for a sweep that cannot honour it', async () => {
    const outcome = await runE2eSweep({ job: 'email-log-retention', asOf: '2030-01-01T00:00:00Z' })
    expect(outcome).toMatchObject({ ok: false, status: 400 })
    expect(calls).toHaveLength(0)
  })

  it('refuses an unreadable asOf', async () => {
    const outcome = await runE2eSweep({ job: 'workflow-sweep', asOf: 'next tuesday' })
    expect(outcome).toMatchObject({ ok: false, status: 400 })
    expect(calls).toHaveLength(0)
  })

  it('runs a wall-clock-only sweep when no asOf is sent', async () => {
    const outcome = await runE2eSweep({ job: 'email-log-retention' })
    expect(outcome).toMatchObject({ ok: true, job: 'email-log-retention' })
    expect(calls).toEqual([{ job: 'email-log-retention' }])
  })

  it('runs the status maintenance and notify reconcilers at the wall clock only', async () => {
    expect(await runE2eSweep({ job: 'status-maintenance' })).toMatchObject({
      ok: true,
      result: { started: 1, completed: 2 },
    })
    expect(await runE2eSweep({ job: 'status-notify' })).toMatchObject({
      ok: true,
      result: { notified: 3 },
    })
    expect(calls).toEqual([{ job: 'status-maintenance' }, { job: 'status-notify' }])
    for (const job of ['status-maintenance', 'status-notify']) {
      const refused = await runE2eSweep({ job, asOf: '2030-01-01T00:00:00Z' })
      expect(refused, job).toMatchObject({ ok: false, status: 400 })
    }
    expect(calls).toHaveLength(2)
  })

  it('promotes the onboarding emails due by asOf and reports how many', async () => {
    const { db } = await import('@/lib/server/db')
    vi.mocked(db.execute).mockResolvedValueOnce([] as never)
    const outcome = await runE2eSweep({ job: 'onboarding-email', asOf: '2030-05-03T10:00:00.000Z' })
    expect(outcome).toEqual({
      ok: true,
      job: 'onboarding-email',
      asOf: '2030-05-03T10:00:00.000Z',
      result: { promoted: 0 },
    })
    const query = JSON.stringify(vi.mocked(db.execute).mock.calls.at(-1)?.[0])
    expect(query).toContain('onboarding-email')
    expect(query).toContain('2030-05-03T10:00:00.000Z')
  })

  it('runs the analytics refresh at the wall clock and refuses asOf for it', async () => {
    expect(await runE2eSweep({ job: 'analytics-refresh' })).toMatchObject({
      ok: true,
      job: 'analytics-refresh',
    })
    expect(calls).toEqual([{ job: 'analytics-refresh' }])
    const refused = await runE2eSweep({ job: 'analytics-refresh', asOf: '2030-01-01T00:00:00Z' })
    expect(refused).toMatchObject({ ok: false, status: 400 })
    expect(calls).toHaveLength(1)
  })

  it('runs segment evaluation for every scheduled segment and reports failures', async () => {
    const outcome = await runE2eSweep({ job: 'segment-evaluation' })
    expect(outcome).toMatchObject({
      ok: true,
      job: 'segment-evaluation',
      result: {
        evaluated: ['seg_a'],
        failed: [{ segmentId: 'seg_b', error: 'Segment seg_b not found' }],
      },
    })
    expect(calls.map((c) => c.job)).toEqual([
      'segment-evaluation:seg_a',
      'segment-evaluation:seg_b',
    ])
    const refused = await runE2eSweep({ job: 'segment-evaluation', asOf: '2030-01-01T00:00:00Z' })
    expect(refused).toMatchObject({ ok: false, status: 400 })
  })

  it('runs the feedback summary and merge sweeps on the wall clock only', async () => {
    for (const job of ['summary-sweep', 'merge-sweep']) {
      expect(await runE2eSweep({ job }), job).toMatchObject({ ok: true, job })
      expect(await runE2eSweep({ job, asOf: '2030-01-01T00:00:00Z' }), job).toMatchObject({
        ok: false,
        status: 400,
      })
    }
    expect(calls).toEqual([{ job: 'summary-sweep' }, { job: 'merge-sweep' }])
  })

  it('lists the sweeps it accepts and never the one-shot queues', () => {
    expect(E2E_SWEEP_NAMES).toContain('sla-breach-sweep')
    expect(E2E_SWEEP_NAMES).toContain('snooze-sweep')
    expect(E2E_SWEEP_NAMES).toContain('workflow-sweep')
    expect(E2E_SWEEP_NAMES).toContain('workflow-wait')
    expect(E2E_SWEEP_NAMES).not.toContain('import')
    expect(E2E_SWEEP_NAMES).not.toContain('export')
  })

  it('runs the changelog reconciler at the wall clock and reports what it announced', async () => {
    const outcome = await runE2eSweep({ job: 'changelog-notify' })
    expect(outcome).toEqual({
      ok: true,
      job: 'changelog-notify',
      asOf: expect.any(String),
      result: { announced: 3 },
    })
    expect(calls).toEqual([{ job: 'changelog-notify' }])
    expect(
      await runE2eSweep({ job: 'changelog-notify', asOf: '2030-01-01T00:00:00Z' })
    ).toMatchObject({ ok: false, status: 400 })
  })

  it('promotes only changelog-publish jobs of the events queue due by asOf', async () => {
    const execute = vi.mocked(db.execute)
    execute.mockResolvedValueOnce({ rows: [] } as never)
    const outcome = await runE2eSweep({
      job: 'changelog-publish',
      asOf: '2030-05-01T10:00:00.000Z',
    })
    expect(outcome).toMatchObject({ ok: true, result: { promoted: 0 } })
    const query = JSON.stringify(execute.mock.calls.at(-1)?.[0])
    expect(query).toContain('"events"')
    expect(query).toContain('"changelog-publish--"')
    expect(query).toContain('2030-05-01T10:00:00.000Z')
  })

  it("promotes only the named post's held status notices, due by asOf", async () => {
    const execute = vi.mocked(db.execute)
    execute.mockResolvedValueOnce({ rows: [] } as never)
    const outcome = await runE2eSweep({
      job: 'post-status-notice',
      asOf: '2030-05-01T10:00:00.000Z',
      scope: 'post_01kabc',
    })
    expect(outcome).toMatchObject({ ok: true, result: { promoted: 0 } })
    const query = JSON.stringify(execute.mock.calls.at(-1)?.[0])
    expect(query).toContain('"events"')
    expect(query).toContain('"post-status-notice--post_01kabc--"')
  })

  it('refuses a held status notice sweep without a post, and a scope on any other sweep', async () => {
    const execute = vi.mocked(db.execute)
    execute.mockClear()
    expect(await runE2eSweep({ job: 'post-status-notice' })).toMatchObject({
      ok: false,
      status: 400,
    })
    expect(await runE2eSweep({ job: 'post-status-notice', scope: "post_1' OR 1=1" })).toMatchObject(
      { ok: false, status: 400 }
    )
    expect(await runE2eSweep({ job: 'changelog-publish', scope: 'post_01kabc' })).toMatchObject({
      ok: false,
      status: 400,
    })
    expect(execute).not.toHaveBeenCalled()
  })

  it('posts only the named monitor downtime, as of asOf', async () => {
    calls.length = 0
    const outcome = await runE2eSweep({
      job: 'status-escalation',
      asOf: '2030-05-01T10:00:00.000Z',
      scope: 'status_downtime_01kabc',
    })
    expect(outcome).toMatchObject({ ok: true, result: { outcome: 'posted' } })
    expect(calls).toEqual([
      { job: 'status-escalation:status_downtime_01kabc', at: new Date('2030-05-01T10:00:00.000Z') },
    ])
    expect(await runE2eSweep({ job: 'status-escalation' })).toMatchObject({
      ok: false,
      status: 400,
    })
  })

  it('runs the heartbeat sweep at the wall clock only', async () => {
    calls.length = 0
    expect(await runE2eSweep({ job: 'status-heartbeat' })).toMatchObject({
      ok: true,
      result: { down: 1, held: 0 },
    })
    expect(
      await runE2eSweep({ job: 'status-heartbeat', asOf: '2030-05-01T10:00:00.000Z' })
    ).toMatchObject({ ok: false, status: 400 })
    expect(calls).toEqual([{ job: 'status-heartbeat' }])
  })
})
