import { beforeEach, describe, expect, it, vi } from 'vitest'
import { OSS_TIER_LIMITS, type TierLimits } from '../tier-limits.types'

let limits: TierLimits = OSS_TIER_LIMITS

vi.mock('../tier-limits.service', () => ({
  getTierLimits: async () => limits,
}))

const { canUseCheckedMonitors, clampMonitorInterval, enforceStatusMonitorLimit } =
  await import('../tier-enforce')
const { TierLimitError } = await import('@/lib/server/errors/tier-limit-error')

const plan = (
  maxStatusMonitors: number | null,
  minStatusMonitorIntervalSeconds: number | null
): TierLimits => ({ ...OSS_TIER_LIMITS, maxStatusMonitors, minStatusMonitorIntervalSeconds })

describe('status monitor enforcement on the active workspace', () => {
  beforeEach(() => {
    limits = OSS_TIER_LIMITS
  })

  it('allows any number of checked monitors on a self-host, at a 30 second floor', async () => {
    await expect(enforceStatusMonitorLimit(5_000)).resolves.toBeUndefined()
    expect(await canUseCheckedMonitors()).toBe(true)
    expect(await clampMonitorInterval(5)).toBe(30)
  })

  it('refuses checked monitors on Free', async () => {
    limits = plan(0, null)
    expect(await canUseCheckedMonitors()).toBe(false)
    await expect(enforceStatusMonitorLimit(0)).rejects.toBeInstanceOf(TierLimitError)
  })

  it('caps Pro at 10 checked monitors and a 60 second interval', async () => {
    limits = plan(10, 60)
    expect(await canUseCheckedMonitors()).toBe(true)
    await expect(enforceStatusMonitorLimit(9)).resolves.toBeUndefined()
    await expect(enforceStatusMonitorLimit(10)).rejects.toMatchObject({
      limit: 'maxStatusMonitors',
      max: 10,
    })
    expect(await clampMonitorInterval(30)).toBe(60)
    expect(await clampMonitorInterval(120)).toBe(120)
  })
})
