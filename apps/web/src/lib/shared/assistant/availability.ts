/**
 * Per-item availability: which assistants may use a knowledge document, web
 * page, snippet or guidance rule.
 *
 * - `agent`: the customer-facing Agent (Messenger, email, workflow steps).
 * - `copilot`: Copilot and every other teammate-facing surface (Slack, the
 *   Home chat). For retrieval this is the 'team' ceiling exactly as
 *   `resolveContentAudience` (server assistant/audience.ts) mints it.
 *
 * Snippets and guidance rules from before the flags carry a legacy column
 * instead (snippet `audience`, guidance `agent`). The mappings below are the
 * single statement of what those legacy values mean, and the SQL owner in
 * assistant/knowledge-availability.ts encodes the same mapping.
 */
import { z } from 'zod'

export interface AssistantAvailability {
  agent: boolean
  copilot: boolean
}

export const assistantAvailabilitySchema = z.object({
  agent: z.boolean(),
  copilot: z.boolean(),
})

export type LegacySnippetAudience = 'public' | 'team' | 'internal'

/**
 * What a legacy snippet `audience` meant: 'public' reached every surface,
 * 'team' only the team ceiling (Copilot, Slack, Home chat), 'internal'
 * nothing (no surface mints the internal ceiling).
 */
export function availabilityFromSnippetAudience(
  audience: LegacySnippetAudience
): AssistantAvailability {
  switch (audience) {
    case 'public':
      return { agent: true, copilot: true }
    case 'team':
      return { agent: false, copilot: true }
    case 'internal':
      return { agent: false, copilot: false }
    default: {
      const exhaustive: never = audience
      throw new Error(`availabilityFromSnippetAudience: unhandled audience "${exhaustive}"`)
    }
  }
}

/**
 * The legacy `audience` written beside the flags, for a replica still
 * running a build that reads only `audience`. Never wider than the flags:
 * Agent-only has no legacy equivalent and reads as 'internal' (nowhere).
 */
export function snippetAudienceFromAvailability(
  availability: AssistantAvailability
): LegacySnippetAudience {
  if (availability.agent && availability.copilot) return 'public'
  if (!availability.agent && availability.copilot) return 'team'
  return 'internal'
}

/** A snippet row's availability: its flags, or what its legacy audience meant. */
export function snippetAvailability(row: {
  audience: LegacySnippetAudience
  availableToAgent: boolean | null
  availableToCopilot: boolean | null
}): AssistantAvailability {
  const legacy = availabilityFromSnippetAudience(row.audience)
  return {
    agent: row.availableToAgent ?? legacy.agent,
    copilot: row.availableToCopilot ?? legacy.copilot,
  }
}

/**
 * A guidance rule's availability: its flags, or its legacy single owner. A
 * legacy 'workspace' rule serves neither (it reaches only the Home chat,
 * through its `agent` column; see guidance.service).
 */
export function guidanceAvailability(row: {
  agent: string
  availableToAgent: boolean | null
  availableToCopilot: boolean | null
}): AssistantAvailability {
  return {
    agent: row.availableToAgent ?? row.agent === 'agent',
    copilot: row.availableToCopilot ?? row.agent === 'copilot',
  }
}

/**
 * The sides whose permission it takes to change a stored guidance rule: its
 * availability, plus Copilot's for a legacy Home chat ('workspace') rule,
 * which teammate AI managers have always owned. The server's check and the
 * settings page's read-only state both use this.
 */
export function guidanceManagedSides(row: {
  agent: string
  availableToAgent: boolean | null
  availableToCopilot: boolean | null
}): AssistantAvailability {
  const availability = guidanceAvailability(row)
  return { ...availability, copilot: availability.copilot || row.agent === 'workspace' }
}

/**
 * The legacy owner written beside a guidance rule's flags, for a replica
 * still on a build that reads only `agent`: the Agent when the rule is on for
 * it, else Copilot. Never 'workspace', so a new rule never reaches the Home
 * chat.
 */
export function guidanceAgentFromAvailability(
  availability: AssistantAvailability
): 'agent' | 'copilot' {
  return availability.agent ? 'agent' : 'copilot'
}
