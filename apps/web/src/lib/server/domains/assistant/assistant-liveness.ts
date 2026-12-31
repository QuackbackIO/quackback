/**
 * Whether the AI agent answers visitors right now. One verdict serves both
 * sides: a turn runs only while it is live, and the widget and portal present
 * the AI as the responder only while it is live, so they never promise a reply
 * that will not come.
 */
import { enforceAiTokenBudget } from '@/lib/server/domains/settings/tier-enforce'
import { TierLimitError } from '@/lib/server/errors/tier-limit-error'
import { isFeatureLive } from '@/lib/server/domains/plan-limits/plan-limits.service'
import {
  localCacheGeneration,
  localCacheGet,
  localCacheSet,
  settingsLocalTtlMs,
} from '@/lib/server/local-cache'
import type { MessengerConfig } from '@/lib/server/domains/settings/settings.types'
import { assistantDeploymentState } from '@/lib/shared/assistant/deployment'
import { isAssistantConfigured } from '.'

export type AssistantLiveness =
  | 'live'
  /** No AI provider or chat model is set up on this install. */
  | 'no_ai'
  /** The agent is switched off for the widget. */
  | 'off'
  /** Switched on but not replying. */
  | 'paused'
  /** The plan does not include the AI agent. */
  | 'not_on_plan'
  /** The AI allowance for the current window is used up. */
  | 'budget_used_up'

export interface AssistantLivenessOptions {
  /**
   * Reuse an allowance answer this process read in the last few seconds (the
   * settings window). For the visitor-facing reads, which run on every widget
   * open: the allowance sums the month's AI usage, and a verdict a few seconds
   * stale only decides who fronts the thread, since the turn checks afresh.
   */
  reuseRecentAllowance?: boolean
}

const ALLOWANCE_USED_UP_KEY = 'assistant-liveness:allowance-used-up'

async function allowanceUsedUp(reuseRecent: boolean): Promise<boolean> {
  if (reuseRecent) {
    const recent = localCacheGet<boolean>(ALLOWANCE_USED_UP_KEY)
    if (recent !== undefined) return recent
  }
  const readSince = localCacheGeneration(ALLOWANCE_USED_UP_KEY)
  let usedUp = false
  try {
    await enforceAiTokenBudget()
  } catch (err) {
    if (!(err instanceof TierLimitError)) throw err
    usedUp = true
  }
  localCacheSet(ALLOWANCE_USED_UP_KEY, usedUp, settingsLocalTtlMs(), readSince)
  return usedUp
}

/**
 * Cheapest gate first: the AI client check is in memory, the deployment is one
 * settings read (skipped when the caller already holds the messenger config),
 * and only then the plan and the AI allowance.
 */
export async function assistantLiveness(
  messenger?: Pick<MessengerConfig, 'assistant'>,
  opts: AssistantLivenessOptions = {}
): Promise<AssistantLiveness> {
  if (!isAssistantConfigured()) return 'no_ai'

  let deployment = messenger?.assistant
  if (!messenger) {
    const { getMessengerConfig } = await import('@/lib/server/domains/settings/settings.widget')
    deployment = (await getMessengerConfig()).assistant
  }
  const state = assistantDeploymentState(deployment)
  if (state !== 'on') return state

  // The plan gate, kept live through the plan limits grace.
  if (!(await isFeatureLive('aiAssistant'))) return 'not_on_plan'

  if (await allowanceUsedUp(opts.reuseRecentAllowance === true)) return 'budget_used_up'
  return 'live'
}
