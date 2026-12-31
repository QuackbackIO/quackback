/**
 * Assistant domain: shared retrieval, one-shot answer synthesis, and the
 * in-product AI agent (Quackback AI) — its workspace identity, involvement record, tool
 * layer, and the TanStack AI runtime seam.
 *
 * Retrieval was built for help-center Ask AI first; the same module backs
 * Quackback AI's search tool. The runtime seam is what the next wave's
 * messenger wiring and the admin sandbox both call.
 */
export {
  retrieveKbArticles,
  KB_ASK_TOP_K,
  KB_ASK_CONTEXT_CHARS,
  RELATED_SIMILARITY_FLOOR,
  type RetrievedKbArticle,
  type RetrieveKbArticlesOptions,
} from './retrieval'

// Source-adapter seam: the composed knowledge-base + (flagged) feedback-posts
// grounding retrieval behind Quackback AI's search tool.
export {
  retrieveKnowledge,
  resolveKnowledgeSources,
  kbKnowledgeSource,
  KNOWLEDGE_TOP_K,
  KNOWLEDGE_SNIPPET_CHARS,
  type RetrievedItem,
  type KnowledgeSource,
} from './retrieval-sources'
export {
  synthesizeAnswer,
  isAskAiConfigured,
  buildAskAiSystemPrompts,
  AskAiNotConfiguredError,
  ASK_AI_MISS_FALLBACK,
  type AskAiAnswer,
  type AskAiAnswerKind,
  type AskAiSource,
  type SynthesizeAnswerParams,
} from './synthesis'

// Quackback AI — identity
export {
  ensureAssistantPrincipal,
  getAssistantPrincipal,
  ASSISTANT_DEFAULT_NAME,
} from './assistant.principal'

// Quackback AI — bounded actor
export { quinnActor, ASSISTANT_PERMISSIONS } from './assistant.actor'

// Quackback AI — involvement record + outcome semantics
export {
  openInvolvement,
  getActiveInvolvement,
  getLatestInvolvement,
  recordAssistantAnswer,
  recordHandoff,
  recordOutcome,
  voidAssumedResolutionForConversation,
  finalizeStaleAssistantInvolvements,
  hasUnansweredAssistantReply,
  setInvolvementRating,
  assumedResolutionEligible,
  confirmedResolutionEligible,
  outcomeStatus,
  ASSUMED_RESOLUTION_INACTIVITY_MINUTES,
  type AssistantInvolvement,
  type OutcomeContext,
} from './assistant.involvement'

// Quackback AI — messenger thread mapping
export {
  mapRowsToThreadMessages,
  loadConversationThread,
  loadThreadFileExcerpts,
  loadAssistantItemState,
  ASSISTANT_THREAD_WINDOW,
  type AssistantItemState,
} from './assistant.thread'
// Quackback AI — tool catalogue
export {
  ASSISTANT_TOOL_SPECS,
  resolveToolSpecs,
  getToolSpecByName,
  searchKnowledgeTool,
  makeAssistantToolContext,
  assistantGateEnvelopeSchema,
  withGateEnvelope,
  SEARCH_BUDGET_PER_TURN,
  type ToolRiskClass,
  type AssistantToolSpec,
  type AssistantCitation,
  type AssistantProposedAction,
  type AssistantToolContext,
} from './assistant.toolspec'

// Quackback AI — customization + action plumbing (guidance rules, pending actions,
// tool-call audit); the execution pipeline wires these into the tool assembler.
export {
  createGuidanceRule,
  listGuidanceRules,
  listEnabledGuidanceCandidates,
  updateGuidanceRule,
  reorderGuidanceRules,
  deleteGuidanceRule,
  GUIDANCE_MAX_ENABLED_PER_ROLE_CHANNEL,
  GUIDANCE_CHAR_BUDGET,
  type AssistantGuidanceRule,
  type GuidanceRuleInput,
} from './guidance.service'
export {
  selectApplicableGuidance,
  splitGuidanceCandidates,
  GUIDANCE_SELECTOR_RECENT_MESSAGE_LIMIT,
  GUIDANCE_SELECTOR_MESSAGE_CHAR_LIMIT,
  GUIDANCE_SELECTOR_TIMEOUT_MS,
  type GuidanceSelectorMessage,
  type GuidanceSelectorCandidate,
  type SelectApplicableGuidanceInput,
} from './guidance-selector'
export {
  proposePendingAction,
  decidePendingAction,
  markPendingActionExecuted,
  markPendingActionFailed,
  expireStalePendingActions,
  type AssistantPendingAction,
} from './pending-actions.service'
export {
  claimToolCall,
  finalizeToolCall,
  recordDeniedToolCall,
  type AssistantToolCall,
} from './tool-audit'

// Copilot transforms (P2-C.1): tone/format rewrites over
// already-composed text, run directly through the synthesis core.
export {
  fetchTeammateStyleProfile,
  buildTransformSystemPrompts,
  runCopilotTransform,
  type RunCopilotTransformParams,
  type CopilotTransformResult,
  type TeammateStyleProfile,
} from './copilot-transform'

// Quackback AI — tools + runtime
export { assembleAssistantToolset } from './assistant.tools'
export {
  ASSISTANT_PROMPT_VERSION,
  ASSISTANT_ROLE_POLICIES,
  buildAssistantPrompt,
  buildAssistantSystemMessages,
  buildAssistantRoleProfile,
  resolveAssistantRolePolicy,
  type AssistantPromptRole,
  type AssistantPromptTone,
  type AssistantPromptResponseLength,
  type AssistantPromptConfig,
  type AssistantPromptTool,
  type AssistantPromptGuidance,
  type AssistantAttributeOption,
  type AssistantAttributeCatalogueEntry,
  type BuildAssistantPromptInput,
  type AssistantRolePolicy,
  type AssistantPromptBuildResult,
} from './assistant.system-prompt'
export {
  runAssistantTurn,
  streamAssistantTurn,
  isAssistantConfigured,
  respondEligible,
  assembleCitations,
  isSubstantiveAnswer,
  activityToStatus,
  AssistantNotConfiguredError,
  ASSISTANT_MAX_ITERATIONS,
  type AssistantTurnInput,
  type AssistantTurnResult,
  type AssistantThreadMessage,
  type AssistantThreadSender,
  type AssistantActivity,
  type AssistantTurnTrace,
  type AssistantRuntimeConfig,
  type AssistantAnswerType,
  type AssistantCannotAnswerReason,
  type EscalationOutcome,
  type EscalationReason,
} from './assistant.runtime'
