/**
 * Core database connection for the web app.
 *
 * This module contains the actual database initialization and connection logic.
 * This is the canonical location for database imports.
 *
 * @example
 * import { db, eq, and, posts } from '@/lib/server/db'
 */

import { createDb, createDbFromSql, type Database as PostgresDatabase } from '@quackback/db/client'
import { config } from '@/lib/server/config'
import { isPooledTenancy } from '@/lib/server/workspaces/mode'
import {
  getScopedDatabase,
  WorkspaceScopeMissingError,
} from '@/lib/server/workspaces/workspace-context'
import { isInsideDbTransaction, wrapDbTransaction } from '@/lib/server/workspaces/after-commit'
import { logger } from '@/lib/server/logger'
import { countingQueryLogger } from '@/lib/server/request-metrics'

// Import drizzle-orm operators explicitly to work around Nitro bundler issues
// with nested barrel exports. If we use `export { asc } from 'drizzle-orm'`,
// the bundler may create export objects that reference `asc` without importing it.
import {
  eq as _eq,
  and as _and,
  or as _or,
  ne as _ne,
  gt as _gt,
  gte as _gte,
  lt as _lt,
  lte as _lte,
  like as _like,
  ilike as _ilike,
  inArray as _inArray,
  notInArray as _notInArray,
  isNull as _isNull,
  isNotNull as _isNotNull,
  exists as _exists,
  notExists as _notExists,
  sql as _sql,
  desc as _desc,
  asc as _asc,
  count as _count,
  sum as _sum,
  avg as _avg,
  min as _min,
  max as _max,
} from 'drizzle-orm'

// Re-export with original names
export const eq = _eq
export const and = _and
export const or = _or
export const ne = _ne
export const gt = _gt
export const gte = _gte
export const lt = _lt
export const lte = _lte
export const like = _like
export const ilike = _ilike
export const inArray = _inArray
export const notInArray = _notInArray
export const isNull = _isNull
export const isNotNull = _isNotNull
export const exists = _exists
export const notExists = _notExists
export const sql = _sql
export const desc = _desc
export const asc = _asc
export const count = _count
export const sum = _sum
export const avg = _avg
export const min = _min
export const max = _max

// Database type - postgres.js for self-hosted
export type Database = PostgresDatabase
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0]

// Use globalThis to persist database instance across hot reloads in development
declare global {
  var __db: PostgresDatabase | undefined
}

/**
 * Get the database instance for the caller's scope.
 *
 * Two modes, decided by `QUACKBACK_TENANCY`:
 *
 * - **`single`** (the default, and every self-hosted install): one memoized
 *   connection from `DATABASE_URL`. Byte-for-byte the behaviour this function
 *   has always had.
 * - **`pooled`**: the connection belongs to whichever workspace the request
 *   resolved to, and there is no fleet-wide fallback. A missing scope throws.
 *   That is deliberate and it is the point — SAAS-HOSTING-STACK.md §3 is the
 *   observation that a *wrong* pool passes every RBAC and permission check,
 *   because that database's own rows are self-consistent. A silent default
 *   would be the same failure with a friendlier name.
 */
function getDatabase(): Database {
  const scoped = getScopedDatabase()
  if (scoped) return scoped

  // Read from the environment rather than through `config`. `config` validates
  // the whole application configuration, and making the first `db` access
  // anywhere do that would turn an unrelated missing variable into a database
  // error — including inside unit tests that mock `db` and never wanted a
  // config. `tenancy/mode.ts` documents the pairing, and a test pins the two
  // readings together.
  if (isPooledTenancy()) {
    throw new WorkspaceScopeMissingError('A `db` call was made with no workspace resolved.')
  }

  if (!globalThis.__db) {
    globalThis.__db = createDb(config.databaseUrl, {
      max: config.dbPoolMax,
      idleTimeout: config.dbIdleTimeout,
      logger: countingQueryLogger,
    })
  }
  return globalThis.__db
}

const poolUseLog = logger.child({ component: 'db' })
const reportedPoolUseSites = new Set<string>()

/**
 * Inside `db.transaction(async (tx) => ...)`, the shared `db` is the wrong
 * handle. The transaction holds a connection until its callback returns, and a
 * query on `db` asks the pool for another one. With a small pool that waits for
 * the transaction, which is waiting for the query, so both hang until Postgres
 * ends the idle transaction. A nested `db.transaction` is the same: it opens a
 * second transaction on a second connection, not a savepoint. Use `tx`, or do
 * the read before the transaction starts.
 *
 * Outside production, and in the e2e suites, this throws so the call site is
 * found. In production it logs once per call site and lets the call through.
 */
function reportPoolUseInsideTransaction(prop: string | symbol): void {
  const message = `db.${String(prop)} was used inside db.transaction; use the transaction handle instead`
  // The e2e suites run a production build, so they opt in to the throw too.
  if (process.env.NODE_ENV !== 'production' || process.env.E2E_HARNESS === '1') {
    throw new Error(message)
  }
  const stack = new Error(message).stack ?? message
  const site = stack.split('\n').slice(3, 5).join('\n')
  if (reportedPoolUseSites.has(site)) return
  reportedPoolUseSites.add(site)
  poolUseLog.warn({ stack }, 'shared db used inside a transaction')
}

/**
 * Database instance.
 *
 * A Proxy, so 537 importing files never learn that the connection became
 * per-request. The trap resolves the handle on every property access; the call
 * sites are unchanged.
 *
 * **`this` matters here, and it did not used to.** The previous trap returned
 * the raw property, so `db.select(...)` ran with `this === proxy`. That was a
 * latent bug that only worked because `getDatabase()` returned one memoized
 * singleton, which made `this.session` re-derive the same object anyway. Once
 * the trap can resolve *different* handles, an unbound method called on the
 * proxy would re-enter the trap for its own internals and could pick up a
 * different workspace's session part-way through a statement. So functions are
 * bound to the handle they came from, and `Reflect.get` is given that same
 * handle as the receiver so getters resolve against the real object rather than
 * the proxy. The pattern is not new to the codebase —
 * `__tests__/db-test-fixture.ts` already binds function properties for exactly
 * this reason.
 */
export const db: Database = new Proxy({} as Database, {
  get(_target, prop) {
    if (isInsideDbTransaction()) reportPoolUseInsideTransaction(prop)
    const database = getDatabase()
    const value = Reflect.get(database as object, prop, database)
    if (typeof value !== 'function') return value
    const bound = value.bind(database)
    // Every domain transaction participates in after-commit workspace
    // signaling. Only the outer commit flushes.
    if (prop === 'transaction') return wrapDbTransaction(bound)
    return bound
  },
})

/**
 * A client on a connection of the caller's own, for a suite that must commit
 * rows other connections see (a schema of its own, for example).
 */
export function createDbOnConnection(sql: Parameters<typeof createDbFromSql>[0]): PostgresDatabase {
  return createDbFromSql(sql)
}

// Re-export everything from the db package
// Note: We explicitly import and re-export drizzle-orm operators here
// because Nitro's bundler has issues with nested barrel exports (export *)
// that can cause "X is not defined" errors at runtime.
export {
  // Schema tables - auth
  account,
  accountRelations,
  accountProfileSync,
  invitation,
  invitationRelations,
  portalInviteSends,
  teamInviteSends,
  jwks,
  oauthAccessToken,
  oauthAccessTokenRelations,
  oauthClient,
  oauthClientRelations,
  oauthClientAssertion,
  deviceCode,
  oauthClientResource,
  oauthClientResourceRelations,
  oauthConsent,
  oauthConsentRelations,
  oauthRefreshToken,
  oauthRefreshTokenRelations,
  oauthResource,
  oauthResourceRelations,
  principal,
  principalRelations,
  oneTimeToken,
  session,
  sessionRelations,
  settings,
  settingsRelations,
  workspaceExperiments,
  workspaceExperimentsRelations,
  identityProvider,
  ssoVerifiedDomain,
  twoFactor,
  user,
  userRelations,
  verification,
  widgetOriginSession,
  widgetIdentifiedSession,
  // Schema tables - boards
  boards,
  boardsRelations,
  roadmaps,
  roadmapsRelations,
  roadmapColumns,
  roadmapColumnsRelations,
  postTags,
  postTagsRelations,
  // Schema tables - statuses
  DEFAULT_STATUSES,
  postStatuses,
  postStatusesRelations,
  STATUS_CATEGORIES,
  // Schema tables - posts
  postCommentEditHistory,
  commentEditHistoryRelations,
  postCommentReactions,
  commentReactionsRelations,
  postComments,
  postCommentsRelations,
  postEditHistory,
  postEditHistoryRelations,
  postMentions,
  postMentionsRelations,
  postNotes,
  postNotesRelations,
  posts,
  postsRelations,
  postTagAssignments,
  postTagAssignmentsRelations,
  postVotes,
  postVotesRelations,
  // Schema tables - companies
  companies,
  companiesRelations,
  // Schema tables - teams
  teams,
  teamsRelations,
  teamMembers,
  teamMembersRelations,
  // Schema tables - tickets (support platform §4.2)
  tickets,
  ticketsRelations,
  ticketStatuses,
  ticketStatusesRelations,
  ticketTypes,
  ticketConversations,
  ticketConversationsRelations,
  ticketLinks,
  ticketLinksRelations,
  ticketActivity,
  ticketActivityRelations,
  ticketSubscriptions,
  ticketSubscriptionsRelations,
  DEFAULT_TICKET_STATUSES,
  // Schema tables - email channel (support platform §4.8)
  channelAccounts,
  emailInboundAddresses,
  channelThreads,
  emailSendingDomains,
  emailSesTenants,
  emailSenders,
  // Schema tables - domains added by name (Settings > Domains)
  domains,
  EMAIL_SENDER_SURFACES,
  // Schema tables - office hours + SLA (support platform §4.6)
  officeHoursSchedules,
  slaPolicies,
  slaEvents,
  // Schema tables - workflows engine (support platform §4.6)
  workflows,
  workflowRuns,
  workflowRunEvents,
  workflowVersions,
  workflowBlockTranslations,
  postTranslations,
  // Schema tables - integrations
  integrationEventMappings,
  integrationEventMappingsRelations,
  integrationPlatformCredentials,
  integrationPlatformCredentialsRelations,
  integrations,
  integrationsRelations,
  integrationDestinations,
  integrationDestinationsRelations,
  integrationUserMappings,
  integrationUserMappingsRelations,
  // Schema tables - external links
  postExternalLinks,
  postExternalLinksRelations,
  ticketExternalLinks,
  ticketExternalLinksRelations,
  messageExternalLinks,
  messageExternalLinksRelations,
  // Schema tables - import runs (imports & exports hub)
  importRuns,
  importRunsRelations,
  importRunReviews,
  importRecordLinks,
  // Schema tables - export runs (workspace data export)
  exportRuns,
  exportRunsRelations,
  // Schema tables - changelog
  changelogEntries,
  changelogReleases,
  changelogEntriesRelations,
  changelogEntryPosts,
  changelogEntryPostsRelations,
  changelogEntryTranslations,
  changelogEntryTranslationsRelations,
  changelogCategories,
  changelogCategoriesRelations,
  changelogEntryCategories,
  changelogEntryCategoriesRelations,
  changelogSubscriptions,
  changelogSubscriptionsRelations,
  // Schema tables - conversations
  conversations,
  conversationsRelations,
  conversationMessages,
  workspaceAssistantThreads,
  conversationMessagesRelations,
  conversationTags,
  conversationTagsRelations,
  conversationTagAssignments,
  conversationTagAssignmentsRelations,
  conversationParticipants,
  conversationMessageMentions,
  conversationMessageMentionsRelations,
  conversationMessageReactions,
  conversationMessageReactionsRelations,
  conversationMessageFlags,
  conversationMessageFlagsRelations,
  conversationMessageTranslations,
  conversationMessageTranslationsRelations,
  // Schema tables - past-conversation summaries (Quackback AI grounding, P2-A.4)
  conversationSummaries,
  conversationSummariesRelations,
  // Schema tables - closed-ticket resolution summaries (Quackback AI grounding, Phase 4)
  ticketSummaries,
  ticketSummariesRelations,
  // Schema tables - custom saved inbox views + per-user pins
  conversationViews,
  conversationViewPins,
  // Schema tables - saved feedback-inbox views
  postViews,
  // Schema tables - conversation attribute definitions
  conversationAttributeDefinitions,
  type ConversationAttributeFieldType,
  type ConversationAttributeOption,
  type ConversationAttributeSourceHint,
  // Schema tables - channel identities + outbound-email threading
  channelIdentities,
  conversationOutboundEmails,
  // Schema tables - macros (canned replies + bundled actions)
  macros,
  // Schema tables - notifications
  inAppNotifications,
  inAppNotificationsRelations,
  notificationPreferences,
  notificationPreferencesRelations,
  postSubscriptions,
  postSubscriptionsRelations,
  unsubscribeTokens,
  onboardingEmails,
  unsubscribeTokensRelations,
  // Schema tables - sentiment
  postSentiment,
  postSentimentRelations,
  // Schema tables - api keys
  apiKeys,
  apiKeysRelations,
  // Schema tables - webhooks
  webhooks,
  webhooksRelations,
  // Schema tables - hook delivery idempotency
  hookDeliveries,
  // Schema tables - durable event outbox and worker queue
  events,
  jobQueue,
  // Schema tables - third-party app platform
  apps,
  // Schema tables - audit log
  auditLog,
  RESTORE_SETTLEMENT_AUDIT_EVENT,
  // Schema tables - sso recovery codes
  ssoRecoveryCode,
  // Schema tables - segments
  segments,
  segmentsRelations,
  userSegments,
  userSegmentsRelations,
  type SegmentRules,
  type SegmentCondition,
  type SegmentRuleOperator,
  type SegmentRuleAttribute,
  type EvaluationSchedule,
  type SegmentWeightConfig,
  type UserAttributeDefinition,
  type UserAttributeType,
  type CurrencyCode,
  // Schema tables - user attributes
  userAttributeDefinitions,
  // Schema tables - user tags
  userTags,
  userTagsRelations,
  userTagAssignments,
  userTagAssignmentsRelations,
  // Schema tables - company attributes
  companyAttributeDefinitions,
  // Schema tables - merge suggestions
  mergeSuggestions,
  mergeSuggestionsRelations,
  // Schema tables - activity
  postActivity,
  postActivityRelations,
  // Schema tables - ai usage log
  aiUsageLog,
  emailLog,
  // Schema tables - analytics
  analyticsDailyStats,
  analyticsTopPosts,
  // Schema tables - visitor analytics
  pageViews,
  visitorStatsDaily,
  visitorTopStats,
  visitorDevices,
  VISITOR_SURFACES,
  VISITOR_TOP_DIMENSIONS,
  ensurePageViewPartitions,
  dropExpiredPageViewPartitions,
  insertPageView,
  refreshVisitorAnalytics,
  VISITOR_PERIODS,
  // Schema tables - help center
  helpCenterCategories,
  helpCenterCategoriesRelations,
  helpCenterArticles,
  helpCenterArticlesRelations,
  helpCenterArticleFeedback,
  helpCenterArticleFeedbackRelations,
  helpCenterRedirectRules,
  helpCenterArticleTranslations,
  helpCenterArticleTranslationsRelations,
  helpCenterCategoryTranslations,
  helpCenterCategoryTranslationsRelations,
  helpCenterTranslationFailures,
  helpCenterSearchQueries,
  LOCALE_TO_REGCONFIG,
  regconfigForLocale,
  localeRegconfigCaseSql,
  // Schema tables - status page
  statusComponentGroups,
  statusComponentGroupsRelations,
  statusComponents,
  statusComponentsRelations,
  statusComponentEvents,
  statusComponentEventsRelations,
  statusIncidents,
  statusIncidentsRelations,
  statusIncidentUpdates,
  statusIncidentUpdatesRelations,
  statusIncidentComponents,
  statusIncidentComponentsRelations,
  statusSubscriptions,
  statusSubscriptionsRelations,
  statusIncidentSubscriptions,
  statusIncidentSubscriptionsRelations,
  statusSubscriptionRequests,
  statusIncidentTemplates,
  // Schema tables - uptime monitoring
  statusMonitorSources,
  statusMonitorLeases,
  statusMonitorLeasesRelations,
  statusMonitorProberClaims,
  statusIngestLiveness,
  statusMonitorState,
  statusMonitorStateRelations,
  statusMonitorSourceState,
  statusMonitorSourceStateRelations,
  statusMonitorDowntimes,
  statusMonitorDowntimesRelations,
  statusMonitorRollups,
  statusMonitorFailures,
  statusMaintenanceWindows,
  statusIncidentConversations,
  statusGroupDrafts,
  // Schema tables - push devices
  pushDevices,
  // Schema tables - assistant (Quackback AI) involvement record
  assistantInvolvements,
  ASSISTANT_INVOLVEMENT_TRIGGERS,
  ASSISTANT_INVOLVEMENT_STATUSES,
  ASSISTANT_HANDOFF_REASONS,
  ASSISTANT_MODEL_HANDOFF_REASONS,
  // Schema tables - assistant guidance rules
  assistantGuidanceRules,
  connectors,
  connectorsRelations,
  type CachedConnectorTool,
  type ConnectorToolPolicies,
  type ConnectorAssignments,
  type ConnectorAuthMode,
  type ConnectorStatus,
  type ConnectorToolPolicy,
  agentSkills,
  agentSkillsRelations,
  type SkillAssignments,
  // Schema tables - assistant snippets
  assistantSnippets,
  assistantSnippetsRelations,
  // Schema tables - assistant knowledge documents
  assistantDocuments,
  assistantDocumentsRelations,
  assistantDocumentUploadParts,
  assistantDocumentPendingUploads,
  ASSISTANT_DOCUMENT_STATUSES,
  ASSISTANT_DOCUMENT_FAILURE_REASONS,
  files,
  filesRelations,
  // Schema tables - assistant web sources
  assistantWebSources,
  assistantWebsites,
  // Schema tables - assistant knowledge chunks (document and web page passages)
  assistantKnowledgeChunks,
  assistantNativePassages,
  // Schema tables - assistant pending actions
  assistantPendingActions,
  ASSISTANT_PENDING_ACTION_STATUSES,
  APPROVAL_RISKS,
  APPROVAL_REQUEST_CHANNELS,
  APPROVAL_DECISION_CHANNELS,
  APPROVAL_EXECUTION_STATES,
  type ApprovalRisk,
  type ApprovalRequestChannel,
  type ApprovalDecisionChannel,
  type ApprovalExecutionState,
  // Schema tables - assistant tool-call audit log
  assistantToolCalls,
  ASSISTANT_TOOL_CALL_STATUSES,
  // Schema tables - assistant usage events (Copilot outcome loop)
  assistantEvents,
  slackUserLinks,
  slackThreadSessions,
  integrationDeliveries,
  integrationSyncOperations,
  integrationSyncAttempts,
  integrationSyncActions,
  // Schema tables - RBAC
  roles,
  permissions,
  rolePermissions,
  principalRoleAssignments,
  // RBAC permission catalogue (the code-authoritative contract)
  PERMISSIONS,
  ALL_PERMISSIONS,
  PERMISSION_CATALOGUE,
  PERMISSION_CATEGORIES,
  WORKSPACE_ADMIN_PERMISSIONS,
  SYSTEM_ROLES,
  SYSTEM_ROLE_DEFS,
  SYSTEM_ROLE_PERMISSIONS,
  presetForLegacyRole,
  // Client-safe permissions mirror renderer (pure; used by the drift test)
  renderPermissionsMirror,
  // Migration ledger status (readiness probe)
  getMigrationStatus,
  // System-data reconcile (integration tests exercise the assignment heal)
  seedSystemData,
  // Types/constants
  REACTION_EMOJIS,
  USE_CASE_TYPES,
  // Test-customer identity kept out of every metric
  isTestPrincipalSql,
  notTestPrincipal,
  notTestConversation,
  notTestTicket,
} from '@quackback/db'

// Background index list and builder, for the deferred-index-build job.
export {
  DEFERRED_INDEX_SPECS,
  ensureConcurrentIndexes,
  type ConcurrentIndexSpec,
} from '@quackback/db/schema-ops'

// Instance leases, the served-version record and the app floor.
export {
  APP_VERSION,
  AppBelowFloorError,
  INSTANCE_LEASE_RENEW_SECONDS,
  evaluateAppFloor,
  readMinAppVersion,
  recordServedVersion,
  releaseInstanceLease,
  upsertInstanceLease,
  type UpgradeStateReader,
} from '@quackback/db/upgrade-state'

// Re-export schema types not covered by @quackback/db/types
export type {
  AssistantInvolvementSource,
  AssistantInvolvementStatus,
  AssistantInvolvementTrigger,
  AssistantHandoffReason,
  AssistantPendingActionStatus,
  AssistantToolCallStatus,
  AssistantSnippet,
  AssistantWebSource,
  AssistantWebsite,
  AssistantWebsiteMode,
  WebPageFailureReason,
  ConversationSummary,
  MacroScope,
  MacroPriority,
  MacroSnoozePreset,
  MacroAction,
} from '@quackback/db'
export type { ServiceMetadata } from '@quackback/db'
export type {
  TranslationCheckProblem,
  TranslationCheckResult,
  TranslationSourceText,
  ChangelogSourceText,
} from '@quackback/db'
export type { IntegrationDestinationConfig } from '@quackback/db'
export type { Domain, DomainStatus } from '@quackback/db'
export type { FileRecord, NewFileRecord } from '@quackback/db'
export type { IdentityProviderClaimMapping, ClaimRoleMapping } from '@quackback/db'
export type { PermissionKey, PermissionCategory, SystemRoleKey } from '@quackback/db'
export type {
  ChannelAccount,
  EmailSendingDomain,
  EmailSesTenant,
  EmailSender,
  EmailSenderSurface,
  EmailSenderMode,
  ChannelAccountConfig,
  SendingDomainDnsRecord,
  SendingDomainOwnershipRecord,
  SendingDomainKeyRecord,
  SendingDomainProofRecord,
  SendingDomainDkimMode,
  SendingDomainRecordCheck,
  SendingDomainPreflight,
} from '@quackback/db'
export type { OfficeHoursSchedule, OfficeHoursInterval } from '@quackback/db'
export type { ChangelogSubscriptionSource } from '@quackback/db'
export type { TicketSubscriptionReason } from '@quackback/db'
export type {
  StatusComponentStatus,
  StatusIncidentStatus,
  StatusMaintenanceStatus,
  StatusIncidentKind,
  StatusIncidentImpact,
  StatusComponentEventSource,
  StatusMonitorState,
  StatusSubscriptionScope,
  StatusSubscriptionSource,
  StatusSubscriptionRequestScope,
  StatusSourceVerdict,
  StatusMonitorSourceKind,
  StatusDowntimeEndReason,
  StatusPostBlockedReason,
  StatusMaintenanceRepeat,
  StatusDowntimeState,
  StatusLinkReplyState,
  StatusCheckSample,
  StatusCheckType,
  StatusComponentVisibility,
  StatusPublishMode,
} from '@quackback/db'
export type { SlaPolicy, SlaEvent } from '@quackback/db'
export type {
  ImportRunSource,
  ImportRunStatus,
  ImportRunTotals,
  ImportRunErrorEntry,
} from '@quackback/db'
export type { ExportRunStatus, ExportRunEntityCounts } from '@quackback/db'
export type {
  Workflow,
  WorkflowRun,
  WorkflowRunEvent,
  WorkflowVersion,
  WorkflowBlockTranslation,
  PostTranslation,
  WorkflowBlockTranslatedLabels,
  WorkflowClass,
  WorkflowStatus,
  WorkflowRunState,
} from '@quackback/db'

// Re-export types (for client components that need types without side effects)
export * from '@quackback/db/types'
