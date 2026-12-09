/**
 * The widget deployment's half of whether the AI agent answers visitors: the
 * agent is switched on and replying. The turn's liveness check and the plan
 * limits' count of the agent in use both read it, so they cannot disagree.
 */
export type AssistantDeploymentState = 'on' | 'off' | 'paused'

export function assistantDeploymentState(
  deployment: { enabled?: boolean; respond?: boolean } | undefined
): AssistantDeploymentState {
  // Absent reads as on, the default the stored config is merged over.
  if (deployment?.enabled === false) return 'off'
  if (deployment?.respond !== true) return 'paused'
  return 'on'
}
