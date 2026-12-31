/**
 * THE availability predicates for retrieval and guidance: which rows an
 * assistant may use. Every retrieval query over documents, web pages and
 * snippets, and the guidance candidate query, builds its filter from here, in
 * SQL, so a row a surface may not use is never read for it.
 *
 * Retrieval keys on the turn's ceiling, never on the agent kind:
 *
 * | surface                         | ceiling (`resolveContentAudience`) | flag    |
 * | ------------------------------- | ---------------------------------- | ------- |
 * | widget, email, workflow_step    | public                             | Agent   |
 * | copilot, slack, workspace       | team                               | Copilot |
 * | (nothing mints internal today)  | internal                           | Copilot |
 *
 * So "Copilot" covers every teammate-facing surface exactly as a 'team'
 * snippet did. 'internal' maps to Copilot because it is a strictly wider
 * ceiling than 'team' and nothing can reach it; it is spelled out so the
 * switch stays exhaustive.
 *
 * Snippets and guidance rules from before the flags fall back to their
 * legacy column while a flag is NULL (`COALESCE`), with the same meaning as
 * lib/shared/assistant/availability.ts:
 * - snippet audience 'public' => Agent + Copilot, 'team' => Copilot,
 *   'internal' => neither;
 * - guidance agent 'agent' => Agent, 'copilot' => Copilot, 'workspace' =>
 *   neither (it reaches only the Home chat, see guidance.service).
 */
import { sql, type SQL } from 'drizzle-orm'
import {
  assistantDocuments,
  assistantGuidanceRules,
  assistantSnippets,
  assistantWebSources,
} from '@/lib/server/db'
import type { ContentAudience } from './audience'

export type AssistantSide = 'agent' | 'copilot'

/** Which availability flag a retrieval ceiling reads. See the table above. */
export function sideForCeiling(ceiling: ContentAudience): AssistantSide {
  switch (ceiling) {
    case 'public':
      return 'agent'
    case 'team':
    case 'internal':
      return 'copilot'
    default: {
      const exhaustive: never = ceiling
      throw new Error(`sideForCeiling: unhandled ceiling "${exhaustive}"`)
    }
  }
}

/** Snippets available to `side`: the flag, else the legacy audience. */
export function snippetAvailableTo(side: AssistantSide): SQL {
  const s = assistantSnippets
  return side === 'agent'
    ? sql`COALESCE(${s.availableToAgent}, ${s.audience} = 'public')`
    : sql`COALESCE(${s.availableToCopilot}, ${s.audience} IN ('public', 'team'))`
}

/** Knowledge documents available to `side`. */
export function documentAvailableTo(side: AssistantSide): SQL {
  const d = assistantDocuments
  return side === 'agent' ? sql`${d.availableToAgent} = true` : sql`${d.availableToCopilot} = true`
}

/** Web pages available to `side`. */
export function webSourceAvailableTo(side: AssistantSide): SQL {
  const w = assistantWebSources
  return side === 'agent' ? sql`${w.availableToAgent} = true` : sql`${w.availableToCopilot} = true`
}

/** Guidance rules for `side`: the flag, else the legacy single owner. */
export function guidanceAvailableTo(side: AssistantSide): SQL {
  const g = assistantGuidanceRules
  return side === 'agent'
    ? sql`COALESCE(${g.availableToAgent}, ${g.agent} = 'agent')`
    : sql`COALESCE(${g.availableToCopilot}, ${g.agent} = 'copilot')`
}
