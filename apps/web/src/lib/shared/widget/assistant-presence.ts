import { ASSISTANT_PRODUCT_NAME } from '@/lib/shared/assistant/config'

export interface WidgetAssistantIdentity {
  name: string
  avatarUrl: string | null
}

/**
 * The AI identity the widget fronts conversations with, or null when the team
 * does. A deployment that is enabled but paused (`respond` off) never answers
 * visitors, so the widget presents the team instead of promising an AI reply.
 */
export function resolveWidgetAssistant(
  messengerTabEnabled: boolean,
  assistant:
    { enabled?: boolean; respond?: boolean; name?: string; avatarUrl?: string | null } | undefined
): WidgetAssistantIdentity | null {
  if (!messengerTabEnabled || !assistant?.enabled || assistant.respond !== true) return null
  return {
    name: assistant.name?.trim() || ASSISTANT_PRODUCT_NAME,
    avatarUrl: assistant.avatarUrl || null,
  }
}
