// A literal rather than ASSISTANT_PRODUCT_NAME: the assistant config module
// carries zod, which would ride into every chunk that renders the widget.
const DEFAULT_ASSISTANT_NAME = 'Quackback AI'

export interface WidgetAssistantIdentity {
  name: string
  avatarUrl: string | null
}

/**
 * The AI identity the widget fronts conversations with, or null when the team
 * does. `live` is the server's verdict that the agent answers visitors right
 * now (set up, switched on and replying, on the plan, allowance left); without
 * it the widget presents the team instead of promising an AI reply.
 */
export function resolveWidgetAssistant(
  live: boolean,
  identity: { name?: string; avatarUrl?: string | null } | undefined
): WidgetAssistantIdentity | null {
  if (!live) return null
  return {
    name: identity?.name?.trim() || DEFAULT_ASSISTANT_NAME,
    avatarUrl: identity?.avatarUrl || null,
  }
}
