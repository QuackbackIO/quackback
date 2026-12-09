// A literal rather than ASSISTANT_PRODUCT_NAME: the assistant config module
// carries zod, which would ride into every chunk that renders the widget.
const DEFAULT_ASSISTANT_NAME = 'Quackback AI'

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
    name: assistant.name?.trim() || DEFAULT_ASSISTANT_NAME,
    avatarUrl: assistant.avatarUrl || null,
  }
}

/**
 * Whether the thread header shows teammate faces: team avatars are on and the
 * AI does not front the thread. Shares the AI rule above so the portal and the
 * widget cannot disagree about who answers.
 */
export function showsTeamFaces(
  widget:
    | {
        home?: { showTeamAvatars?: boolean }
        messenger?: { assistant?: Parameters<typeof resolveWidgetAssistant>[1] }
      }
    | null
    | undefined
): boolean {
  return (
    (widget?.home?.showTeamAvatars ?? true) &&
    resolveWidgetAssistant(true, widget?.messenger?.assistant) === null
  )
}
