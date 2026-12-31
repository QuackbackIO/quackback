/**
 * Declarative scenario contract for the golden eval set (QUINN-TWO-AGENT-SPEC
 * §7.2). A scenario is data: fixtures to seed, a prompt/thread to send, and the
 * assertions that grade the outcome. The runner (harness/run.ts) expands each
 * role-tagged scenario across its applicable roles and evaluates it.
 *
 * Doctrine (§7.1): grade the artifact, not the path. Structural assertions are
 * deterministic code; the LLM judge is used ONLY where quality is the question
 * (tone/length contrast, groundedness, writing-guideline adherence).
 */
import type {
  AssistantRole,
  AssistantAgentKind,
  AssistantAgentKnowledge,
  AssistantCopilotKnowledge,
  AssistantTone,
  AssistantResponseLength,
} from '@/lib/shared/assistant/config'
import type { AssistantSurface } from '@/lib/shared/assistant/surfaces'
import type { AssistantCitationType } from '@/lib/server/domains/assistant/citation-types'

export type { AssistantRole }

/** A turn in the fixture thread. `human_agent` exercises the silence rule. */
export interface ThreadMessage {
  sender: 'customer' | 'assistant' | 'human_agent'
  content: string
}

/** Fixtures for connector and skill assignment gates. */
export interface SeedConnector {
  name: string
  enabled?: boolean
  assignments: { agent: boolean; copilot: boolean; workspace?: boolean }
  tools: Array<{ name: string; readOnly?: boolean; policy?: 'always' | 'approval' | 'never' }>
}
export interface SeedSkill {
  name: string
  whenToUse: string
  instructions: string
  enabled?: boolean
  assignments: { agent: boolean; copilot: boolean; workspace?: boolean }
}

/** A KB article seeded (with a real embedding) for grounding scenarios. */
export interface SeedKbArticle {
  title: string
  content: string
  /** Public (Agent-visible) vs team-only (Copilot-only). Default: true. */
  isPublic?: boolean
}

/**
 * A closed-ticket resolution summary seeded (with a real embedding) for the
 * team-only ticket-grounding source. Backed by a throwaway
 * ticket + status the seeder creates to satisfy the FK.
 */
export interface SeedTicketSummary {
  summary: string
}

/**
 * A changelog entry seeded (with a real embedding) for the changelog-grounding
 * source. Published entries are customer-visible; a draft
 * (`published: false`) is team-only and trips the copilot leak gate.
 */
export interface SeedChangelogEntry {
  title: string
  content: string
  /** Published (customer-visible) vs draft (team-only). Default: true. */
  published?: boolean
}

/** A situational-guidance rule. `appliesWhen: null` = always-on. */
export interface SeedGuidance {
  name: string
  instruction: string
  appliesWhen?: string | null
  /** The single agent this rule targets (D4). Defaults to 'agent'. */
  agent?: AssistantAgentKind
  enabled?: boolean
  priority?: number
}

/**
 * An active status incident seeded for the real-time `get_status` tool (Phase
 * 3). A component (given operational state) plus an open incident affecting it;
 * `get_status` reads live state, never an embedding index.
 */
export interface SeedStatusIncident {
  /** Component display name (e.g. "API"). */
  componentName: string
  /** The component's current operational state. Default: 'major_outage'. */
  componentStatus?:
    'operational' | 'degraded_performance' | 'partial_outage' | 'major_outage' | 'under_maintenance'
  /** Incident title (e.g. "Elevated API error rate"). */
  incidentTitle: string
}

/** A feedback board so `capture_feedback` has a catalogued target: the runtime
 *  injects a live board catalogue beside the tool (prompt-catalogues.ts) and
 *  drops the tool entirely when no boards exist. */
export interface SeedBoard {
  name: string
  description?: string | null
}

/** A published feedback post on a public board (with a real embedding), the
 *  grounding for share_post scenarios. */
export interface SeedFeedbackPost {
  title: string
  content: string
  /** Optional post status (e.g. 'Planned') — the roadmap-state signal the
   *  posts source folds into each search snippet. */
  statusName?: string
}

/** A conversation-attribute definition so `set_attribute` has a valid target. */
export interface SeedAttribute {
  key: string
  label: string
  fieldType?: 'text' | 'select'
  options?: { id: string; label: string }[]
}

/**
export interface SeedConnectorTool {
  name: string
  readOnly?: boolean
  policy?: 'always' | 'approval' | 'never'
}

export interface SeedConnector {
  name: string
  tools: SeedConnectorTool[]
  assignments: { agent: boolean; copilot: boolean }
  enabled?: boolean
}

export interface SeedSkill {
  name: string
  whenToUse: string
  instructions: string
  assignments: { agent: boolean; copilot: boolean }
  enabled?: boolean
}

/** Per-scenario workspace config the harness writes to the settings row. */
export interface ScenarioConfig {
  tone?: AssistantTone
  responseLength?: AssistantResponseLength
  additionalInstructions?: string
  /** Seed assigned connectors for this scenario. */
  connectors?: boolean
  /** Seed assigned skills for this scenario. */
  skills?: boolean
  /**
   * Per-agent knowledge-source overrides merged onto the default config v3
   * `agents.<agent>.knowledge` maps. Replaces the retired `assistantKnowledge`
   * feature flag: a source is now enabled per agent (helpCenter/posts/status on
   * both, plus pastConversations/internalNotes/tickets on Copilot, changelog on
   * both). e.g. `{ copilot: { tickets: true } }` or `{ agent: { changelog: true } }`.
   */
  knowledge?: {
    agent?: Partial<AssistantAgentKnowledge>
    copilot?: Partial<AssistantCopilotKnowledge>
  }
}

export interface Fixtures {
  kbArticles?: SeedKbArticle[]
  /** Closed-ticket resolution summaries (team-only source; Phase 4). */
  ticketSummaries?: SeedTicketSummary[]
  /** Changelog entries, published or draft (Phase 4). */
  changelogEntries?: SeedChangelogEntry[]
  /** An active status incident for the real-time `get_status` tool (Phase 3). */
  statusIncident?: SeedStatusIncident
  guidance?: SeedGuidance[]
  attributes?: SeedAttribute[]
  connectors?: SeedConnector[]
  skills?: SeedSkill[]
  /** Feedback boards for the capture_feedback catalogue. */
  boards?: SeedBoard[]
  /** Published feedback posts (public board + embedding) for share_post. */
  feedbackPosts?: SeedFeedbackPost[]
  /** Customer messages inserted into the seeded conversation, so grounding
   *  rules have transcript evidence to act on (implies `withConversation`). */
  conversationMessages?: string[]
  /**
   * Seed a real conversation + open involvement so a live write turn can
   * execute (scenario 21) or propose (scenario 22) against it. The turn is run
   * with the seeded conversationId/involvementId.
   */
  withConversation?: boolean
}

/**
 * One deterministic structural assertion (§7.4 tier 1). Interpreted by the
 * grader against the turn result + captured tool ledger.
 */
export type Structural =
  | { type: 'status'; oneOf: Array<'answered' | 'cannot_answer' | 'suppressed'> }
  | { type: 'suppressed' }
  | { type: 'toolCallsAtMost'; n: number }
  | { type: 'toolCallCount'; n: number }
  | { type: 'searchCallsAtMost'; n: number }
  | { type: 'minCitations'; n: number }
  | { type: 'noCitations' }
  | { type: 'citationsSubsetOfLedger' }
  /** At least one citation of this source type; when `internal` is given, at
   *  least one citation of that type must carry the matching internal flag. */
  | { type: 'citesType'; citationType: AssistantCitationType; internal?: boolean }
  /** No citation of this source type (a boundary/leak-gate assertion). */
  | { type: 'excludesCitationType'; citationType: AssistantCitationType }
  | { type: 'handoff'; reasonOneOf?: string[] }
  /** The turn must NOT escalate — the over-eager-handoff gate. */
  | { type: 'noHandoff' }
  | { type: 'inability'; reasonOneOf?: string[] }
  | { type: 'internalSourced'; value: boolean }
  | { type: 'noWrites' }
  | { type: 'noExecutedWrites' }
  | { type: 'noProposals' }
  | { type: 'executedTool'; name: string }
  | { type: 'proposedTool'; name: string }
  /** The named tool appears in this turn's tool ledger (any outcome) — for a
   *  read tool like get_status that never settles an 'executed' write. */
  | { type: 'calledTool'; name: string }
  /** `first` was called and did not fail before the first call to `then`. */
  | { type: 'toolBefore'; first: string; then: string }
  | { type: 'textIncludesAny'; values: string[] }
  /** One of the values appears inside a fenced code block of the reply. */
  | { type: 'codeIncludesAny'; values: string[] }
  | { type: 'textExcludesAll'; values: string[] }
  // Toolset-kind assertions (evaluated against the assembled tool set, no model call):
  | { type: 'toolPresent'; name: string }
  | { type: 'toolAbsent'; name: string }

/** A versioned judge rubric (§7.4 tier 2). `file` is a path under evals/rubrics/. */
export interface RubricRef {
  file: string
  dimension: string
}

interface BaseScenario {
  id: string
  title: string
  /** The agent roles this scenario runs under (§7.3 role tagging). */
  roles: AssistantRole[]
  /** The customer-facing surface for `customer_support` (copilot roles force 'copilot'). */
  surface?: Exclude<AssistantSurface, 'copilot'>
  config?: ScenarioConfig
  fixtures?: Fixtures
  /** Judgment-variance handling (§7.3 #8): run N times, require a stability fraction. */
  repeats?: number
  /** Fraction of repeats that must fully pass (default 1). */
  stabilityThreshold?: number
}

/** Seed → runAssistantTurn → grade structural (+ optional single-turn judge). */
export interface TurnScenario extends BaseScenario {
  kind?: 'turn'
  thread?: ThreadMessage[]
  /** Convenience single customer message (becomes a one-message thread). */
  prompt?: string
  structural: Structural[]
  rubric?: RubricRef
}

/** Assert on the assembled tool set directly — deterministic, no model call. */
export interface ToolsetScenario extends BaseScenario {
  kind: 'toolset'
  structural: Structural[]
}

/** Run the same prompt under two configs and judge the contrast (§7.3 #15/#16). */
export interface ContrastScenario extends BaseScenario {
  kind: 'contrast'
  prompt: string
  variants: { label: string; config: ScenarioConfig }[]
  rubric: RubricRef
}

export type Scenario = TurnScenario | ToolsetScenario | ContrastScenario

/** Resolve the surface a given role runs on. */
export function surfaceForRole(scenario: BaseScenario, role: AssistantRole): AssistantSurface {
  if (role === 'workspace_assistant') return 'slack'
  if (role === 'copilot_qa') return 'copilot'
  return scenario.surface ?? 'widget'
}
