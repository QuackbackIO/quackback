/**
 * Database types and constants for client components.
 *
 * Use this file when you need to import types or constants in client components
 * without triggering the server-side database initialization.
 *
 * @example
 * // In a client component:
 * import type { Board, PostTag } from '@/lib/shared/db-types'
 * import { REACTION_EMOJIS } from '@/lib/shared/db-types'
 */

import {
  getSetupState as getSetupStateFromDb,
  isOnboardingComplete as isOnboardingCompleteFromDb,
  needsActivationHandoff as needsActivationHandoffFromDb,
  needsCloudOnboardingWizard as needsCloudOnboardingWizardFromDb,
  normalizeOnboardingOutcome as normalizeOnboardingOutcomeFromDb,
  type SetupState,
  type UseCaseType,
  type OnboardingOutcome,
} from '@quackback/db/types'

// Re-export types only to keep this module client-safe.
export type * from '@quackback/db/types'

// Plain-data constants (and the pure resolvers beside them) from
// @quackback/db/types are also safe (no runtime side effects) and let client
// code stay aligned with the schema defaults.
export {
  ACCESS_TIERS,
  ACCESS_TIER_RANK,
  DEFAULT_BOARD_ACCESS,
  MODERATION_RULE_VALUES,
  REPLY_POLICIES,
  resolveReplyPolicy,
  CONVERSATION_STATUSES,
  CONVERSATION_END_REASONS,
  CONVERSATION_SPAM_FILED_BY,
  CONVERSATION_PRIORITIES,
  CHANNELS,
  TEAM_ASSIGNMENT_METHODS,
  TICKET_TYPES,
  TICKET_STATUS_CATEGORIES,
  TICKET_STAGES,
  USE_CASE_TYPES,
  ONBOARDING_OUTCOMES,
  INTERACTIVE_BLOCK_KINDS,
  CSAT_FACES,
  DEFAULT_SETUP_STATE,
  APPROVAL_RISKS,
  APPROVAL_REQUEST_CHANNELS,
  APPROVAL_DECISION_CHANNELS,
  APPROVAL_EXECUTION_STATES,
} from '@quackback/db/types'
// The rating words sit beside CSAT_FACES in this module the entry already
// loads, so the Messenger, the rating page and the inbox share them without a
// chunk of their own (an extra request on every widget load).
export { CSAT_RATING_MESSAGES, CSAT_WORDS } from './csat-words'
export type {
  AccessTier,
  Channel,
  BoardAccess,
  ModerationRuleValue,
  ReplyPolicy,
  ConversationEndReason,
  ConversationSpamFiledBy,
  TeamAssignmentMethod,
  TicketType,
  TicketStatusCategory,
  TicketStage,
  UseCaseType,
  OnboardingOutcome,
  SetupState,
  IdentitySource,
  ProfileField,
  ClaimRoleMapping,
  ClaimRoleRule,
  IdentityProviderClaimMapping,
  SourceSnapshot,
  SourceUnavailableReason,
  CapturedIdentity,
  IdentityProviderTestCapture,
  IdentityProviderTestCaptureV1,
  IdentityProviderTestCaptureV2,
} from '@quackback/db/types'

// Schema types needed by client components (type-only = no side effects)
export type {
  SegmentRules,
  SegmentCondition,
  SegmentRuleOperator,
  SegmentRuleAttribute,
  EvaluationSchedule,
  SegmentWeightConfig,
  UserAttributeDefinition,
  UserAttributeType,
  CurrencyCode,
  MacroScope,
  MacroPriority,
  MacroSnoozePreset,
  MacroAction,
  // Structural twin of the assistant config schema; a drift tripwire in
  // lib/shared/assistant/__tests__/config.test.ts asserts the two agree.
  StoredAssistantConfig,
  // Structural twin of CloudConfig; a drift tripwire in
  // lib/server/domains/settings/cloud/__tests__/cloud-stored-shape.test.ts
  // asserts the two agree.
  StoredCloudConfig,
  StoredBillingProjection,
  StoredProjectedLimits,
  StoredCloudIdentityProjection,
  StoredCloudCustomDomain,
  StoredPlanLimitsState,
} from '@quackback/db/schema'

// Runtime exports used in client components.
export const REACTION_EMOJIS = ['👍', '❤️', '🎉', '😄', '🤔', '👀'] as const
export type ReactionEmoji = (typeof REACTION_EMOJIS)[number]

export function getSetupState(setupStateJson: string | null): SetupState | null {
  return getSetupStateFromDb(setupStateJson)
}

export function isOnboardingComplete(setupState: SetupState | null): boolean {
  return isOnboardingCompleteFromDb(setupState)
}

export function needsActivationHandoff(setupState: SetupState | null): boolean {
  return needsActivationHandoffFromDb(setupState)
}

export function needsCloudOnboardingWizard(setupState: SetupState | null): boolean {
  return needsCloudOnboardingWizardFromDb(setupState)
}

/**
 * Single source of truth for collapsing a stored `useCase` (including the
 * legacy saas/consumer/marketplace values) onto the outcome it should
 * display/behave as. Used by the onboarding picker, board templates, and the
 * launch checklist — previously each had its own copy of this mapping.
 * Returns undefined when unset or unrecognized; callers decide their own default.
 */
export function normalizeOnboardingOutcome(
  useCase?: UseCaseType | null
): OnboardingOutcome | undefined {
  return normalizeOnboardingOutcomeFromDb(useCase)
}
