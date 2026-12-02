/**
 * Checked status monitors on each plan, and what a lower plan does to them:
 * monitors over the cap pause, keep their history and never block the switch.
 */
import { describe, expect, it } from 'vitest'
import {
  PLAN_NUMERIC_CAPS,
  PLAN_STATUS_MONITOR_LIMITS,
  featuresDisabledOnDowngrade,
  featuresDisabledOnFree,
  planDowngradeInfo,
  planDowngradeIssues,
} from '../plan-downgrade'
import {
  PLAN_CAP_LABELS,
  capConsequence,
  infoRowNote,
  keepEverythingLines,
  pausedSummary,
} from '../plan-limits-copy'
import { planUsageLines } from '../plan-usage'

const MONITORS_PAUSE = 'Checked monitors pause after 7 days. Their history stays.'

describe('status monitor plan values', () => {
  it('allows no checked monitors on Free and a small number on each paid plan', () => {
    expect(PLAN_NUMERIC_CAPS.free.maxStatusMonitors).toBe(0)
    expect(PLAN_NUMERIC_CAPS.pro.maxStatusMonitors).toBe(10)
    expect(PLAN_NUMERIC_CAPS.business.maxStatusMonitors).toBe(50)
    expect(PLAN_NUMERIC_CAPS.enterprise.maxStatusMonitors).toBe(200)
  })

  it('sets the interval floor and locations for each plan', () => {
    expect(PLAN_STATUS_MONITOR_LIMITS).toEqual({
      free: { minStatusMonitorIntervalSeconds: null, maxStatusMonitorLocations: 0 },
      pro: { minStatusMonitorIntervalSeconds: 60, maxStatusMonitorLocations: 1 },
      business: { minStatusMonitorIntervalSeconds: 30, maxStatusMonitorLocations: 1 },
      enterprise: { minStatusMonitorIntervalSeconds: 30, maxStatusMonitorLocations: 1 },
    })
  })
})

describe('downgrading with checked monitors', () => {
  it('never blocks a switch to Free: monitors over the cap pause instead', () => {
    expect(planDowngradeIssues({ maxStatusMonitors: 12 }, 'free')).toEqual([])
    expect(planDowngradeIssues({ maxStatusMonitors: 60 }, 'pro')).toEqual([])
  })

  it('shows monitors over the lower cap as information', () => {
    expect(planDowngradeInfo({ maxStatusMonitors: 12 }, 'pro')).toEqual([
      {
        key: 'maxStatusMonitors',
        used: 12,
        cap: 10,
        message: 'You have 12 out of 10 checked monitors',
      },
    ])
    expect(planDowngradeInfo({ maxStatusMonitors: 10 }, 'pro')).toEqual([])
  })

  it('names checked monitors among what pauses on Free, from any paid plan', () => {
    for (const plan of ['pro', 'business', 'enterprise']) {
      expect(featuresDisabledOnFree(plan)).toContain(MONITORS_PAUSE)
    }
    expect(featuresDisabledOnDowngrade('business', 'pro')).not.toContain(MONITORS_PAUSE)
  })
})

describe('checked monitor copy', () => {
  it('labels the row', () => {
    expect(PLAN_CAP_LABELS.maxStatusMonitors).toBe('Checked monitors')
  })

  it('says monitors over the cap pause after the date and keep their history', () => {
    expect(capConsequence('maxStatusMonitors', 2, 'grace', 'Dec 9')).toBe(
      'After Dec 9, 2 checked monitors pause. Their history stays.'
    )
    expect(capConsequence('maxStatusMonitors', 1, 'grace', 'Dec 9')).toBe(
      'After Dec 9, 1 checked monitor pauses. Its history stays.'
    )
    expect(capConsequence('maxStatusMonitors', 2, 'enforced', '')).toBe(
      '2 checked monitors are paused. Their history stays.'
    )
  })

  it('notes a downgrade row without asking for a fix', () => {
    expect(infoRowNote({ key: 'maxStatusMonitors', message: '', cap: 0 })).toBe(
      'Checks pause after 7 days. Monitors and their history stay.'
    )
    expect(infoRowNote({ key: 'maxStatusMonitors', message: '', cap: 10 })).toBe(
      'Checks on monitors over 10 pause after 7 days. Monitors and their history stay.'
    )
  })

  it('summarises paused monitors on the banner', () => {
    expect(
      pausedSummary({
        issues: [{ key: 'maxStatusMonitors', used: 13, cap: 10 }],
        featureIssues: [],
      })
    ).toBe('3 checked monitors are paused.')
  })

  it('names what a higher plan keeps', () => {
    const limits = {
      issues: [
        {
          key: 'maxStatusMonitors' as const,
          used: 13,
          cap: 10,
          message: '',
          actionLabel: '',
          href: '',
        },
      ],
      infoRows: [],
      featureIssues: [],
    }
    expect(keepEverythingLines(limits, 'business')).toEqual(['Up to 50 checked monitors'])
  })
})

describe('checked monitor usage line', () => {
  it('counts checked monitors against the plan cap', () => {
    const line = planUsageLines({ maxStatusMonitors: 10 }, { maxStatusMonitors: 4 }).find(
      (row) => row.key === 'maxStatusMonitors'
    )
    expect(line).toEqual({
      key: 'maxStatusMonitors',
      label: 'checked monitors',
      used: 4,
      limit: 10,
    })
  })
})
