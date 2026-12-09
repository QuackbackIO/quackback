/**
 * Whether the AI agent answers visitors right now. One verdict serves both
 * sides: a turn runs only while it is live, and the widget and portal present
 * the AI as the responder only while it is live, so they never promise a reply
 * that will not come.
 */
import { enforceAiTokenBudget } from '@/lib/server/domains/settings/tier-enforce'
import { TierLimitError } from '@/lib/server/errors/tier-limit-error'
import { isFeatureLive } from '@/lib/server/domains/plan-limits/plan-limits.service'
import type { MessengerConfig } from '@/lib/server/domains/settings/settings.types'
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

/**
 * Cheapest gate first: the AI client check is in memory, the deployment is one
 * settings read (skipped when the caller already holds the messenger config),
 * and only then the plan and the AI allowance.
 */
export async function assistantLiveness(
  messenger?: Pick<MessengerConfig, 'assistant'>
): Promise<AssistantLiveness> {
  if (!isAssistantConfigured()) return 'no_ai'

  let deployment = messenger?.assistant
  if (!messenger) {
    const { getMessengerConfig } = await import('@/lib/server/domains/settings/settings.widget')
    deployment = (await getMessengerConfig()).assistant
  }
  // Absent reads as on, the default the stored config is merged over.
  if (deployment?.enabled === false) return 'off'
  if (deployment?.respond !== true) return 'paused'

  // The plan gate, kept live through the plan limits grace.
  if (!(await isFeatureLive('aiAssistant'))) return 'not_on_plan'

  try {
    await enforceAiTokenBudget()
  } catch (err) {
    if (err instanceof TierLimitError) return 'budget_used_up'
    throw err
  }
  return 'live'
}
