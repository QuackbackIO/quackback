import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TierLimitError } from '@/lib/server/errors/tier-limit-error'

const isAssistantConfigured = vi.hoisted(() => vi.fn(() => true))
vi.mock('@/lib/server/domains/assistant', () => ({ isAssistantConfigured }))

const getMessengerConfig = vi.hoisted(() => vi.fn())
vi.mock('@/lib/server/domains/settings/settings.widget', () => ({ getMessengerConfig }))

const isFeatureLive = vi.hoisted(() => vi.fn(async () => true))
vi.mock('@/lib/server/domains/plan-limits/plan-limits.service', () => ({ isFeatureLive }))

const enforceAiTokenBudget = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('@/lib/server/domains/settings/tier-enforce', () => ({ enforceAiTokenBudget }))

import { assistantLiveness } from '../assistant-liveness'
import { forgetCachedKeys } from '@/lib/server/local-cache'

const ALLOWANCE_KEY = 'assistant-liveness:allowance-used-up'

const responding = { assistant: { enabled: true, respond: true } }

beforeEach(() => {
  vi.clearAllMocks()
  isAssistantConfigured.mockReturnValue(true)
  isFeatureLive.mockResolvedValue(true)
  enforceAiTokenBudget.mockResolvedValue(undefined)
  getMessengerConfig.mockResolvedValue(responding)
})

describe('assistantLiveness', () => {
  it('is live with an AI client, the agent responding, the plan and allowance in place', async () => {
    expect(await assistantLiveness(responding)).toBe('live')
  })

  it('is not live without an AI client, whatever the deployment says', async () => {
    isAssistantConfigured.mockReturnValue(false)
    expect(await assistantLiveness(responding)).toBe('no_ai')
    expect(isFeatureLive).not.toHaveBeenCalled()
    expect(enforceAiTokenBudget).not.toHaveBeenCalled()
  })

  it('is not live while the agent is off or paused', async () => {
    expect(await assistantLiveness({ assistant: { enabled: false, respond: true } })).toBe('off')
    expect(await assistantLiveness({ assistant: { enabled: true, respond: false } })).toBe('paused')
    expect(await assistantLiveness({ assistant: { enabled: true } })).toBe('paused')
    expect(await assistantLiveness({})).toBe('paused')
    expect(await assistantLiveness({ assistant: { respond: true } })).toBe('live')
  })

  it('is not live when the plan does not include the agent', async () => {
    isFeatureLive.mockResolvedValue(false)
    expect(await assistantLiveness(responding)).toBe('not_on_plan')
    expect(isFeatureLive).toHaveBeenCalledWith('aiAssistant')
  })

  it('is not live once the AI allowance is used up', async () => {
    enforceAiTokenBudget.mockRejectedValue(
      new TierLimitError({ limit: 'aiTokensPerMonth', current: 10, max: 10, message: 'used up' })
    )
    expect(await assistantLiveness(responding)).toBe('budget_used_up')
  })

  it('passes on a failure that is not a limit', async () => {
    enforceAiTokenBudget.mockRejectedValue(new Error('db down'))
    await expect(assistantLiveness(responding)).rejects.toThrow('db down')
  })

  it('reads the deployment itself when not handed the messenger config', async () => {
    getMessengerConfig.mockResolvedValue({ assistant: { enabled: true, respond: false } })
    expect(await assistantLiveness()).toBe('paused')
    expect(getMessengerConfig).toHaveBeenCalledOnce()
    expect(await assistantLiveness(responding)).toBe('live')
    expect(getMessengerConfig).toHaveBeenCalledOnce()
  })

  describe('the allowance answer for the visitor-facing reads', () => {
    // Copies are kept only in production.
    beforeEach(() => {
      vi.stubEnv('NODE_ENV', 'production')
      forgetCachedKeys(ALLOWANCE_KEY)
    })
    afterEach(() => {
      forgetCachedKeys(ALLOWANCE_KEY)
      vi.unstubAllEnvs()
    })

    it('reuses a recent answer instead of summing the usage again', async () => {
      expect(await assistantLiveness(responding, { reuseRecentAllowance: true })).toBe('live')
      enforceAiTokenBudget.mockRejectedValue(
        new TierLimitError({ limit: 'aiTokensPerMonth', current: 10, max: 10, message: 'used up' })
      )
      expect(await assistantLiveness(responding, { reuseRecentAllowance: true })).toBe('live')
      expect(enforceAiTokenBudget).toHaveBeenCalledOnce()
    })

    it('never lets the turn reuse one: it reads the allowance afresh', async () => {
      expect(await assistantLiveness(responding, { reuseRecentAllowance: true })).toBe('live')
      enforceAiTokenBudget.mockRejectedValue(
        new TierLimitError({ limit: 'aiTokensPerMonth', current: 10, max: 10, message: 'used up' })
      )
      expect(await assistantLiveness(responding)).toBe('budget_used_up')
      expect(enforceAiTokenBudget).toHaveBeenCalledTimes(2)
      // The fresh read refreshes the answer the visitor-facing reads reuse.
      expect(await assistantLiveness(responding, { reuseRecentAllowance: true })).toBe(
        'budget_used_up'
      )
      expect(enforceAiTokenBudget).toHaveBeenCalledTimes(2)
    })
  })
})
