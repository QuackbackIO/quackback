/**
 * Hand-declared intent for every authorization site the scanner finds that is
 * NOT a self-describing catalogue-permission gate.
 *
 * A `requireAuth({ permission: PERMISSIONS.X })` gate carries its own
 * expectation — the permission IS the contract. Everything else needs a human
 * to state intent so the matrix (and its reviewers) can tell an END_USER action
 * apart from an accidental hole:
 *   - bare `requireAuth()`      — an end-user action, or a team-any read
 *   - bare `withApiKeyAuth(req)` — a REST read that asserts its read scope
 *     (and, for some, one of a few permissions) right after the gate
 *   - `requireTeamAuth()`        — a local wrapper that resolves to a permission
 *   - inline `isAdmin` / `isTeamMember` — either the real access decision
 *     (SECONDARY_GATE) or a behavior refinement behind an existing gate
 *     (NOT_A_GATE)
 *
 * The reconciliation test asserts this list and the live scan stay in lockstep:
 * a new bare/alias/inline site with no entry fails CI, and a stale entry with no
 * matching site fails too. That is the "every surface has an explicit auth
 * expectation" gate from the feature request.
 */
import { WORKSPACE_EXPORT_PERMISSIONS } from '@/lib/shared/workspace-export-access'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import type { ApiKeyScope } from '@/lib/shared/api-key-scopes'
import {
  GITHUB_CHANNEL_STATUS_READ_PERMISSIONS,
  PORTAL_DESIGN_READ_PERMISSIONS,
  PORTAL_PAGE_CONFIG_READ_PERMISSIONS,
} from '@/lib/shared/settings-read-permissions'
import { EMAIL_SWITCH_READ_PERMISSIONS } from '@/lib/shared/email-switch-permissions'
import { AI_ANY_PERMISSIONS } from '@/lib/shared/ai-permissions'

// Service conditions supplement the scanned route gates. These notes do not
// grant permission or replace the runtime checks for the selected provider.
export const SERVICE_CONDITIONS: Readonly<Record<string, string>> = {
  'routes/api/v1/integrations/authorize.ts::POST':
    'personal key with write:feedback, plus access to existing events and status sync',
  'routes/api/v1/integrations/connect.ts::POST':
    'personal key with write:feedback, plus access to existing events and status sync. Segment also needs people.manage and segment.manage',
}

export type SurfaceIntent =
  /** Bare `requireAuth()`: any authenticated principal (team, portal, or widget). */
  | 'END_USER'
  /** Bare `withApiKeyAuth(req)`: any valid API key, no permission; public-tier data. */
  | 'PUBLIC_DATA'
  /** A key may inspect its own general grant or revoke itself. */
  | 'KEY_IDENTITY'
  /** The MCP handler's bare `withApiKeyAuth(req)`: a valid key enters; per-tool scopes authorize. */
  | 'MCP_ENTRY'
  /** Bare `withApiKeyAuth(req)` followed by `assertApiScope` / `assertApiReadAccess`: the key must hold a read scope and, when listed, its creator one of `resolvesToAny`. Used where the matching permission's verb is not a read, so a permission gate would demand the write scope. */
  | 'SCOPED_READ'
  /** A write scope followed by the service's resource visibility check. */
  | 'SCOPED_WRITE'
  /** One explicit scope and all listed permissions on the same principal. */
  | 'SCOPED_ALL'
  /** Bare gate whose required permission is computed from the request (a field-scoped PATCH): a valid key authenticates, then `assertApiPermissions` enforces the permission for each field touched. No single static permission covers it. */
  | 'DYNAMIC_PERMISSION'
  /** An inline role check that IS the access decision for a surface without a requireAuth/key gate. */
  | 'SECONDARY_GATE'
  /** An inline role check that refines behavior behind an already-present gate — not an entry point. */
  | 'NOT_A_GATE'

export interface Classification {
  intent: SurfaceIntent
  /** For SECONDARY_GATE: the role bar the inline check enforces (`admin` throws for members too). */
  roleBar?: 'admin' | 'team'
  /** For SECONDARY_GATE: the catalogue permission the check mirrors, when it maps to one. */
  resolvesTo?: PermissionKey
  /** For DYNAMIC_PERMISSION: the closed set of permissions the runtime check may require (one per patchable field). For SCOPED_READ: the permissions of which the key's creator must hold one (empty = any teammate). */
  resolvesToAny?: readonly PermissionKey[]
  requiredPermissions?: readonly PermissionKey[]
  /** For scoped reads and writes: the scope the key must hold. */
  scope?: ApiKeyScope
  /** Extra requirements for an optional view, in addition to the scoped read. */
  conditionalRead?: string
  why: string
}

/** Stable key for a gate surface: file + enclosing declaration / HTTP method. */
export function gateKey(file: string, surface: string): string {
  return `${file}::${surface}`
}

/** Stable key for an inline role check: gate surface + the predicate called. */
export function inlineKey(file: string, surface: string, callee: string): string {
  return `${file}::${surface}::${callee}`
}

/**
 * Reach a permission has beyond the surfaces it gates: settings that decide
 * where sign-in may go. Rendered into MATRIX.md, so a change is reviewed as
 * an access-control change.
 */
export const SESSION_REACH: Partial<Record<PermissionKey, string>> = {
  [PERMISSIONS.SETTINGS_CUSTOM_DOMAIN]:
    'Maps section hostnames. Each verified section host (on Cloud a ready custom domain; self-hosted, one whose lookups still answer) becomes a trusted sign-in origin and a host a signed-in session can be carried to through the section handoff. A carried session is a new portal-scope session for the same person: it never holds team permissions, so it cannot open /admin or pass a permission gate.',
}

/** `requireTeamAuth()` wraps `requireAuth({ permission: POST_APPROVE })`. */
export const ALIAS_RESOLUTIONS: Record<string, PermissionKey> = {
  requireTeamAuth: PERMISSIONS.POST_APPROVE,
}

// ---------------------------------------------------------------------------
// Bare gates — keyed by gateKey(file, surface)
// ---------------------------------------------------------------------------

const END_USER = (why: string): Classification => ({ intent: 'END_USER', why })
const DYNAMIC_PERMISSION = (
  resolvesToAny: readonly PermissionKey[],
  why: string,
  requiredPermissions?: readonly PermissionKey[]
): Classification => ({ intent: 'DYNAMIC_PERMISSION', resolvesToAny, requiredPermissions, why })
const SCOPED_READ = (
  scope: ApiKeyScope,
  resolvesToAny: readonly PermissionKey[],
  why: string
): Classification => ({ intent: 'SCOPED_READ', scope, resolvesToAny, why })

/** The AI knowledge item rule, for the REST knowledge routes. */
const AI_ITEM_RULE =
  'the key needs the write:feedback scope and the AI permission of every assistant the item is on now and every one it is put on (ai.customer.manage for the Agent, ai.teammate.manage for Copilot)'

/** Who reads the admin status shapes over REST (`status/-serialize.ts`). */
const STATUS_PAGE_READ = [PERMISSIONS.STATUS_PAGE_PUBLISH, PERMISSIONS.STATUS_PAGE_MANAGE]

/** The permission each settings registry area needs, to read and to write. */
const SETTINGS_REGISTRY_PERMISSIONS = [
  PERMISSIONS.SETTINGS_MANAGE,
  PERMISSIONS.SETTINGS_BRANDING,
  PERMISSIONS.OFFICE_HOURS_MANAGE,
  PERMISSIONS.CHANGELOG_MANAGE,
  PERMISSIONS.STATUS_PAGE_MANAGE,
  PERMISSIONS.ROUTING_MANAGE,
  PERMISSIONS.CHANNEL_ACCOUNT_MANAGE,
  PERMISSIONS.WORKFLOW_MANAGE,
  PERMISSIONS.SLA_MANAGE,
  PERMISSIONS.HELP_CENTER_MANAGE,
]

export const BARE_GATE_CLASSIFICATIONS: Record<string, Classification> = {
  'routes/api/v1/roles/index.ts::GET': SCOPED_READ(
    'read:access',
    [PERMISSIONS.MEMBER_VIEW],
    'Requires read:access and a live permission for roles list'
  ),
  'routes/api/v1/roles/$roleId.ts::GET': SCOPED_READ(
    'read:access',
    [PERMISSIONS.MEMBER_VIEW],
    'Requires read:access and a live permission for roles get'
  ),
  'routes/api/v1/teams/index.ts::GET': SCOPED_READ(
    'read:access',
    [PERMISSIONS.TEAM_MANAGE],
    'Requires read:access and a live permission for teams list'
  ),
  'routes/api/v1/teams/$teamId.ts::GET': SCOPED_READ(
    'read:access',
    [PERMISSIONS.TEAM_MANAGE],
    'Requires read:access and a live permission for teams get'
  ),
  'routes/api/v1/teams/$teamId.members.ts::GET': SCOPED_READ(
    'read:access',
    [PERMISSIONS.TEAM_MANAGE],
    'Requires read:access and a live permission for teams members'
  ),
  'routes/api/v1/invitations/index.ts::GET': SCOPED_READ(
    'read:access',
    [PERMISSIONS.MEMBER_MANAGE],
    'Requires read:access and a live permission for invitations list'
  ),
  'routes/api/v1/keys/index.ts::GET': SCOPED_READ(
    'read:access',
    [PERMISSIONS.API_KEY_MANAGE],
    'Requires read:access and a live permission for keys list'
  ),
  'routes/api/v1/keys/roles.ts::GET': SCOPED_READ(
    'read:access',
    [PERMISSIONS.API_KEY_MANAGE],
    'Requires read:access and a live permission for keys roles'
  ),
  'routes/api/v1/keys/$keyId.ts::GET': SCOPED_READ(
    'read:access',
    [PERMISSIONS.API_KEY_MANAGE],
    'Requires read:access and a live permission for keys get'
  ),
  'routes/api/v1/conversation-tags/usage.ts::GET': SCOPED_READ(
    'read:chat',
    [PERMISSIONS.CONVERSATION_MANAGE_TAGS],
    'Requires read:chat and a live permission for labels usage'
  ),
  'routes/api/v1/ticket-types/usage.ts::GET': SCOPED_READ(
    'read:chat',
    [PERMISSIONS.TICKET_MANAGE_TYPES],
    'Requires read:chat and a live permission for ticket-types usage'
  ),
  'routes/api/v1/macros/index.ts::GET': SCOPED_READ(
    'read:chat',
    [PERMISSIONS.CONVERSATION_REPLY],
    'Requires read:chat and a live permission for macros list'
  ),
  'routes/api/v1/macros/$macroId.ts::GET': SCOPED_READ(
    'read:chat',
    [PERMISSIONS.CONVERSATION_REPLY],
    'Requires read:chat and a live permission for macros get'
  ),
  'routes/api/v1/macros/$macroId.preview.ts::GET': SCOPED_READ(
    'read:chat',
    [PERMISSIONS.CONVERSATION_REPLY],
    'Requires read:chat and a live permission for macros preview'
  ),
  'routes/api/v1/sla-policies/index.ts::GET': SCOPED_READ(
    'read:chat',
    [PERMISSIONS.SLA_MANAGE],
    'Requires read:chat and a live permission for sla list'
  ),
  'routes/api/v1/sla-policies/office-hours.ts::GET': SCOPED_READ(
    'read:chat',
    [PERMISSIONS.SLA_MANAGE],
    'Requires read:chat and a live permission for sla office-hours'
  ),
  'routes/api/v1/sla-policies/$policyId.ts::GET': SCOPED_READ(
    'read:chat',
    [PERMISSIONS.SLA_MANAGE],
    'Requires read:chat and a live permission for sla get'
  ),
  'routes/api/v1/workflows/index.ts::GET': SCOPED_READ(
    'read:chat',
    [PERMISSIONS.ROUTING_MANAGE],
    'Requires read:chat and a live permission for workflows list'
  ),
  'routes/api/v1/workflows/$workflowId.ts::GET': SCOPED_READ(
    'read:chat',
    [PERMISSIONS.ROUTING_MANAGE],
    'Requires read:chat + read:settings and a live permission for workflows get'
  ),
  'routes/api/v1/workflows/$workflowId.versions.ts::GET': SCOPED_READ(
    'read:chat',
    [PERMISSIONS.ROUTING_MANAGE],
    'Requires read:chat and a live permission for workflows versions'
  ),
  'routes/api/v1/workflows/$workflowId.preview.$conversationId.ts::GET': SCOPED_READ(
    'read:chat',
    [PERMISSIONS.ROUTING_MANAGE],
    'Requires read:chat and a live permission for workflows preview'
  ),
  'routes/api/v1/workflows/runnable.ts::GET': SCOPED_READ(
    'read:chat',
    [PERMISSIONS.CONVERSATION_REPLY],
    'Requires read:chat and a live permission for workflows runnable'
  ),
  'routes/api/v1/comments/$commentId.reactions.ts::POST': {
    intent: 'SCOPED_WRITE',
    scope: 'write:feedback',
    why: 'Only on comments the service actor can see. The domain checks post visibility, private notes and blocked access.',
  },
  'routes/api/v1/widget/install.ts::GET': SCOPED_READ(
    'read:feedback',
    [],
    'Scope required for widget install-status before checking visibility of individual results'
  ),
  'routes/api/v1/boards/$boardId.access.ts::GET': SCOPED_READ(
    'read:access',
    [PERMISSIONS.BOARD_MANAGE],
    'Requires read:access and a live permission for boards access'
  ),
  'routes/api/v1/exports/index.ts::GET': {
    intent: 'SCOPED_ALL',
    scope: 'read:exports',
    requiredPermissions: WORKSPACE_EXPORT_PERMISSIONS,
    why: 'The export is unfiltered and requires explicit personal access to every included record type.',
  },
  'routes/api/v1/exports/index.ts::POST': {
    intent: 'SCOPED_ALL',
    scope: 'write:exports',
    requiredPermissions: WORKSPACE_EXPORT_PERMISSIONS,
    why: 'The export is unfiltered and requires explicit personal access to every included record type.',
  },
  'routes/api/v1/exports/$exportId.ts::GET': {
    intent: 'SCOPED_ALL',
    scope: 'read:exports',
    requiredPermissions: WORKSPACE_EXPORT_PERMISSIONS,
    why: 'The export is unfiltered and requires explicit personal access to every included record type.',
  },
  'routes/api/v1/exports/$exportId.download.ts::GET': {
    intent: 'SCOPED_ALL',
    scope: 'read:exports',
    requiredPermissions: WORKSPACE_EXPORT_PERMISSIONS,
    why: 'The export is unfiltered and requires explicit personal access to every included record type.',
  },
  'routes/api/v1/domains/index.ts::GET': SCOPED_READ(
    'read:settings',
    [PERMISSIONS.SETTINGS_CUSTOM_DOMAIN, PERMISSIONS.SETTINGS_MANAGE, PERMISSIONS.AUTH_MANAGE],
    'Requires read:settings and a live permission for domains list'
  ),
  'routes/api/v1/domains/detail.ts::GET': SCOPED_READ(
    'read:settings',
    [PERMISSIONS.SETTINGS_CUSTOM_DOMAIN, PERMISSIONS.SETTINGS_MANAGE, PERMISSIONS.AUTH_MANAGE],
    'Requires read:settings and a live permission for domains get'
  ),
  'routes/api/v1/domains/sending.ts::GET': SCOPED_READ(
    'read:settings',
    [PERMISSIONS.SETTINGS_MANAGE],
    'Requires read:settings and a live permission for domains sending'
  ),
  'routes/api/v1/domains/sign-in.ts::GET': SCOPED_READ(
    'read:access',
    [PERMISSIONS.AUTH_MANAGE],
    'Requires read:access + read:settings and a live permission for domains sign-in'
  ),
  'routes/api/v1/domains/sections.ts::GET': SCOPED_READ(
    'read:settings',
    [PERMISSIONS.SETTINGS_CUSTOM_DOMAIN],
    'Requires read:settings and a live permission for domains sections'
  ),
  'routes/api/v1/identity/methods.ts::GET': SCOPED_READ(
    'read:access',
    [PERMISSIONS.AUTH_MANAGE],
    'Requires read:access + read:settings and a live permission for identity methods'
  ),
  'routes/api/v1/identity/providers/index.ts::GET': SCOPED_READ(
    'read:access',
    [PERMISSIONS.AUTH_MANAGE],
    'Requires read:access + read:settings and a live permission for identity providers'
  ),
  'routes/api/v1/identity/providers/$identityProviderId.ts::GET': SCOPED_READ(
    'read:access',
    [PERMISSIONS.AUTH_MANAGE],
    'Requires read:access + read:settings and a live permission for identity get-provider'
  ),
  'routes/api/v1/identity/domains/index.ts::GET': SCOPED_READ(
    'read:access',
    [PERMISSIONS.AUTH_MANAGE],
    'Requires read:access + read:settings and a live permission for identity domains'
  ),
  'routes/api/v1/developers/index.ts::GET': SCOPED_READ(
    'read:settings',
    [PERMISSIONS.SETTINGS_MANAGE],
    'Requires read:settings and a live permission for developers get'
  ),
  'routes/api/v1/keys/policy.ts::GET': SCOPED_READ(
    'read:access',
    [PERMISSIONS.API_KEY_MANAGE],
    'Requires read:access and a live permission for keys policy'
  ),
  'routes/api/v1/identity/oauth.ts::GET': SCOPED_READ(
    'read:access',
    [PERMISSIONS.AUTH_MANAGE],
    'Requires read:access + read:settings and a live permission for identity oauth'
  ),
  'routes/api/v1/inbox/index.ts::GET': SCOPED_READ(
    'read:chat',
    [PERMISSIONS.CONVERSATION_VIEW, PERMISSIONS.TICKET_VIEW],
    'Requires read:chat and a live permission for inbox list'
  ),
  'routes/api/v1/inbox/counts.ts::GET': SCOPED_READ(
    'read:chat',
    [PERMISSIONS.CONVERSATION_VIEW, PERMISSIONS.TICKET_VIEW],
    'Requires read:chat and a live permission for inbox counts'
  ),
  'routes/api/v1/ai/tools/index.ts::GET': SCOPED_READ(
    'read:feedback',
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'Requires read:feedback and a live permission for ai tools'
  ),
  'routes/api/v1/ai/skills/index.ts::GET': SCOPED_READ(
    'read:feedback',
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'Requires read:feedback and a live permission for skills list'
  ),
  'routes/api/v1/ai/skills/index.ts::POST': DYNAMIC_PERMISSION(AI_ANY_PERMISSIONS, AI_ITEM_RULE),
  'routes/api/v1/ai/skills/$skillId.ts::GET': SCOPED_READ(
    'read:feedback',
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'Requires read:feedback and a live permission for skills get'
  ),
  'routes/api/v1/ai/skills/$skillId.ts::PATCH': DYNAMIC_PERMISSION(
    AI_ANY_PERMISSIONS,
    AI_ITEM_RULE
  ),
  'routes/api/v1/ai/skills/$skillId.ts::DELETE': DYNAMIC_PERMISSION(
    AI_ANY_PERMISSIONS,
    AI_ITEM_RULE
  ),
  'routes/api/v1/ai/guidance/index.ts::GET': SCOPED_READ(
    'read:feedback',
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'Requires read:feedback and a live permission for guidance list'
  ),
  'routes/api/v1/ai/guidance/index.ts::POST': DYNAMIC_PERMISSION(AI_ANY_PERMISSIONS, AI_ITEM_RULE),
  'routes/api/v1/ai/guidance/stats.ts::GET': SCOPED_READ(
    'read:feedback',
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'Requires read:feedback and a live permission for guidance stats'
  ),
  'routes/api/v1/ai/guidance/order.ts::PUT': DYNAMIC_PERMISSION(AI_ANY_PERMISSIONS, AI_ITEM_RULE),
  'routes/api/v1/ai/guidance/$guidanceId.ts::PATCH': DYNAMIC_PERMISSION(
    AI_ANY_PERMISSIONS,
    AI_ITEM_RULE
  ),
  'routes/api/v1/ai/guidance/$guidanceId.ts::DELETE': DYNAMIC_PERMISSION(
    AI_ANY_PERMISSIONS,
    AI_ITEM_RULE
  ),
  'routes/api/v1/ai/websites/index.ts::GET': SCOPED_READ(
    'read:feedback',
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'Requires read:feedback and a live permission for websites list'
  ),
  'routes/api/v1/ai/websites/index.ts::POST': DYNAMIC_PERMISSION(AI_ANY_PERMISSIONS, AI_ITEM_RULE),
  'routes/api/v1/ai/websites/notices/dismiss.ts::POST': DYNAMIC_PERMISSION(
    AI_ANY_PERMISSIONS,
    'An AI manager can dismiss shared website notices with write:feedback'
  ),
  'routes/api/v1/ai/websites/$websiteId.sync.ts::POST': DYNAMIC_PERMISSION(
    AI_ANY_PERMISSIONS,
    AI_ITEM_RULE
  ),
  'routes/api/v1/ai/websites/$websiteId.availability.ts::PUT': DYNAMIC_PERMISSION(
    AI_ANY_PERMISSIONS,
    AI_ITEM_RULE
  ),
  'routes/api/v1/ai/websites/$websiteId.ts::DELETE': DYNAMIC_PERMISSION(
    AI_ANY_PERMISSIONS,
    AI_ITEM_RULE
  ),
  'routes/api/v1/ai/pages/index.ts::GET': SCOPED_READ(
    'read:feedback',
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'Requires read:feedback and a live permission for web-pages list'
  ),
  'routes/api/v1/ai/pages/$webPageId.enabled.ts::PUT': DYNAMIC_PERMISSION(
    AI_ANY_PERMISSIONS,
    AI_ITEM_RULE
  ),
  'routes/api/v1/ai/pages/$webPageId.availability.ts::PUT': DYNAMIC_PERMISSION(
    AI_ANY_PERMISSIONS,
    AI_ITEM_RULE
  ),
  'routes/api/v1/ai/pages/$webPageId.ts::DELETE': DYNAMIC_PERMISSION(
    AI_ANY_PERMISSIONS,
    AI_ITEM_RULE
  ),
  'routes/api/v1/ai/agent/index.ts::GET': SCOPED_READ(
    'read:settings',
    [PERMISSIONS.AI_CUSTOMER_MANAGE],
    'Requires read:settings + read:feedback and a live permission for agent get'
  ),
  'routes/api/v1/ai/copilot/index.ts::GET': SCOPED_READ(
    'read:settings',
    [PERMISSIONS.AI_TEAMMATE_MANAGE],
    'Requires read:settings + read:feedback and a live permission for copilot get'
  ),
  'routes/api/v1/ai/agent/deployment.ts::GET': SCOPED_READ(
    'read:settings',
    [PERMISSIONS.AI_CUSTOMER_MANAGE],
    'Requires read:settings + read:feedback and a live permission for agent deployment'
  ),
  'routes/api/v1/ai/connectors/index.ts::GET': SCOPED_READ(
    'read:feedback',
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'Requires read:feedback + read:settings and a live permission for connectors list'
  ),
  'routes/api/v1/ai/connectors/index.ts::POST': DYNAMIC_PERMISSION(
    AI_ANY_PERMISSIONS,
    'A personal key with write:access, write:settings and write:feedback and the AI permission of every assistant affected'
  ),
  'routes/api/v1/ai/connectors/$connectorId.ts::GET': SCOPED_READ(
    'read:feedback',
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'Requires read:feedback + read:settings and a live permission for connectors get'
  ),
  'routes/api/v1/ai/connectors/$connectorId.ts::PATCH': DYNAMIC_PERMISSION(
    AI_ANY_PERMISSIONS,
    'A personal key with write:access, write:settings and write:feedback and the AI permission of every assistant affected'
  ),
  'routes/api/v1/ai/connectors/$connectorId.ts::DELETE': DYNAMIC_PERMISSION(
    AI_ANY_PERMISSIONS,
    'A personal key with write:access, write:settings and write:feedback and the AI permission of every assistant affected'
  ),
  'routes/api/v1/ai/connectors/$connectorId.token.ts::PUT': DYNAMIC_PERMISSION(
    AI_ANY_PERMISSIONS,
    'A personal key with write:access, write:settings and write:feedback and the AI permission of every assistant affected'
  ),
  'routes/api/v1/ai/connectors/$connectorId.authorize.ts::POST': DYNAMIC_PERMISSION(
    AI_ANY_PERMISSIONS,
    'A personal key with write:access, write:settings and write:feedback and the AI permission of every assistant affected'
  ),
  'routes/api/v1/ai/connectors/$connectorId.refresh.ts::POST': DYNAMIC_PERMISSION(
    AI_ANY_PERMISSIONS,
    'A personal key with write:access, write:settings and write:feedback and the AI permission of every assistant affected'
  ),
  'routes/api/v1/integration-sync/$operationId.ts::GET': SCOPED_READ(
    'read:feedback',
    [PERMISSIONS.INTEGRATION_MANAGE],
    'Requires read:feedback + read:settings + read:access and a live permission for integration-sync inspect'
  ),
  'routes/api/v1/integrations/$integrationId.ts::GET': SCOPED_READ(
    'read:feedback',
    [PERMISSIONS.INTEGRATION_MANAGE],
    'Requires read:feedback + read:settings + read:access and a live permission for integrations get'
  ),
  'routes/api/v1/integrations/$integrationId.destinations.ts::GET': SCOPED_READ(
    'read:feedback',
    [PERMISSIONS.INTEGRATION_MANAGE],
    'Requires read:feedback + read:settings + read:access and a live permission for integrations destinations'
  ),
  'routes/api/v1/integrations/credentials.ts::GET': SCOPED_READ(
    'read:feedback',
    [PERMISSIONS.INTEGRATION_MANAGE],
    'Requires read:feedback + read:settings + read:access and a live permission for integrations credentials'
  ),
  'routes/api/v1/settings/email/configuration.ts::GET': SCOPED_READ(
    'read:settings',
    [PERMISSIONS.SETTINGS_MANAGE, PERMISSIONS.CHANNEL_ACCOUNT_MANAGE],
    'Requires read:settings + read:access and a live permission for email configuration'
  ),
  'routes/api/v1/settings/email/log.ts::GET': SCOPED_READ(
    'read:chat',
    [PERMISSIONS.CHANNEL_ACCOUNT_MANAGE],
    'Requires read:chat and a live permission for email log'
  ),
  'routes/api/v1/settings/email/sender.ts::GET': SCOPED_READ(
    'read:settings',
    [
      PERMISSIONS.SETTINGS_MANAGE,
      PERMISSIONS.BOARD_MANAGE,
      PERMISSIONS.CHANGELOG_MANAGE,
      PERMISSIONS.STATUS_PAGE_MANAGE,
    ],
    'Requires read:settings and a live permission for email sender'
  ),
  'routes/api/v1/settings/email/preview.ts::GET': SCOPED_READ(
    'read:settings',
    [
      PERMISSIONS.SETTINGS_MANAGE,
      PERMISSIONS.CHANNEL_ACCOUNT_MANAGE,
      PERMISSIONS.BOARD_MANAGE,
      PERMISSIONS.CHANGELOG_MANAGE,
      PERMISSIONS.STATUS_PAGE_MANAGE,
      PERMISSIONS.SETTINGS_MODERATION,
    ],
    'Requires read:settings + read:account and a live permission for email preview'
  ),
  'routes/api/v1/settings/email/test.ts::POST': DYNAMIC_PERMISSION(
    EMAIL_SWITCH_READ_PERMISSIONS,
    'Write account scope plus permission and scope for the specific purpose. Test messages go only to the approving teammate.'
  ),
  'routes/api/v1/integrations/issue-search.ts::GET': SCOPED_READ(
    'read:feedback',
    [PERMISSIONS.INTEGRATION_MANAGE],
    'Requires read:feedback + read:settings + read:access and a live permission for integrations search-issues'
  ),
  'routes/api/v1/integrations/issue-statuses.ts::GET': SCOPED_READ(
    'read:feedback',
    [PERMISSIONS.INTEGRATION_MANAGE],
    'Requires read:feedback + read:settings + read:access and a live permission for integrations issue-statuses'
  ),
  'routes/api/v1/widget/configuration.ts::GET': SCOPED_READ(
    'read:settings',
    [PERMISSIONS.SETTINGS_MANAGE],
    'Requires read:settings and a live permission for widget get'
  ),
  'routes/api/v1/languages/index.ts::GET': SCOPED_READ(
    'read:settings',
    [PERMISSIONS.SETTINGS_MANAGE],
    'Requires read:settings and a live permission for languages summary'
  ),
  'routes/api/v1/languages/preview.ts::GET': SCOPED_READ(
    'read:settings',
    [PERMISSIONS.SETTINGS_MANAGE],
    'Requires read:settings and a live permission for languages preview'
  ),
  'routes/api/v1/languages/help-center.ts::GET': SCOPED_READ(
    'read:article',
    [PERMISSIONS.HELP_CENTER_MANAGE],
    'Requires read:article and a live permission for languages help-center'
  ),
  'routes/api/v1/languages/messenger.ts::GET': SCOPED_READ(
    'read:settings',
    [PERMISSIONS.SETTINGS_MANAGE],
    'Requires read:settings and a live permission for languages messenger'
  ),
  'routes/api/v1/integrations/$integrationId.status-sync.ts::GET': SCOPED_READ(
    'read:feedback',
    [PERMISSIONS.INTEGRATION_MANAGE],
    'Requires read:feedback + read:chat + read:settings + read:access and a live permission for integrations status-sync'
  ),
  'routes/api/v1/profile/index.ts::GET': SCOPED_READ(
    'read:account',
    [],
    'Scope required for profile get before checking visibility of individual results'
  ),
  'routes/api/v1/profile/index.ts::PATCH': {
    intent: 'SCOPED_WRITE',
    scope: 'write:account',
    why: 'Only the personal key owner can change their account. Bulk notification changes are limited to records this key can see.',
  },
  'routes/api/v1/notifications/preferences.ts::GET': SCOPED_READ(
    'read:account',
    [],
    'Scope required for notifications preferences before checking visibility of individual results'
  ),
  'routes/api/v1/notifications/preferences.ts::PATCH': {
    intent: 'SCOPED_WRITE',
    scope: 'write:account',
    why: 'Only the personal key owner can change their account. Bulk notification changes are limited to records this key can see.',
  },
  'routes/api/v1/notifications/index.ts::GET': SCOPED_READ(
    'read:account',
    [],
    'Scope required for notifications list before checking visibility of individual results'
  ),
  'routes/api/v1/notifications/unread.ts::GET': SCOPED_READ(
    'read:account',
    [],
    'Scope required for notifications unread before checking visibility of individual results'
  ),
  'routes/api/v1/notifications/$notificationId.read.ts::POST': {
    intent: 'SCOPED_WRITE',
    scope: 'write:account',
    why: 'Only the personal key owner can change their account. Bulk notification changes are limited to records this key can see.',
  },
  'routes/api/v1/notifications/read.ts::POST': {
    intent: 'SCOPED_WRITE',
    scope: 'write:account',
    why: 'Only the personal key owner can change their account. Bulk notification changes are limited to records this key can see.',
  },
  'routes/api/v1/notifications/$notificationId.archive.ts::POST': {
    intent: 'SCOPED_WRITE',
    scope: 'write:account',
    why: 'Only the personal key owner can change their account. Bulk notification changes are limited to records this key can see.',
  },
  'routes/api/v1/notifications/archive.ts::POST': {
    intent: 'SCOPED_WRITE',
    scope: 'write:account',
    why: 'Only the personal key owner can change their account. Bulk notification changes are limited to records this key can see.',
  },
  'routes/api/v1/status/subscribers/index.ts::GET': SCOPED_READ(
    'read:feedback',
    [PERMISSIONS.STATUS_PAGE_MANAGE],
    'Requires read:feedback and a live permission for status-subscribers list'
  ),
  'routes/api/v1/status/subscribers/counts.ts::GET': SCOPED_READ(
    'read:feedback',
    [PERMISSIONS.STATUS_PAGE_MANAGE],
    'Requires read:feedback and a live permission for status-subscribers counts'
  ),
  'routes/api/v1/status/subscribers/follows.ts::GET': SCOPED_READ(
    'read:feedback',
    [PERMISSIONS.STATUS_PAGE_MANAGE],
    'Requires read:feedback and a live permission for status-subscribers follows'
  ),
  'routes/api/v1/status/subscribers/pending.ts::GET': SCOPED_READ(
    'read:feedback',
    [PERMISSIONS.STATUS_PAGE_MANAGE],
    'Requires read:feedback and a live permission for status-subscribers pending'
  ),
  'routes/api/v1/profile/changelog.ts::GET': SCOPED_READ(
    'read:account',
    [],
    'Scope required for profile changelog before checking visibility of individual results'
  ),
  'routes/api/v1/profile/changelog.ts::PATCH': {
    intent: 'SCOPED_WRITE',
    scope: 'write:account',
    why: 'A personal key only changes the changelog subscription of its own user.',
  },
  'routes/api/v1/status/overview.ts::GET': SCOPED_READ(
    'read:feedback',
    [PERMISSIONS.STATUS_PAGE_PUBLISH],
    'Requires read:feedback and a live permission for status overview'
  ),
  'routes/api/v1/status/groups/index.ts::GET': SCOPED_READ(
    'read:feedback',
    [PERMISSIONS.STATUS_PAGE_MANAGE],
    'Requires read:feedback and a live permission for monitor-groups list'
  ),
  'routes/api/v1/status/monitors/$monitorId.uptime.ts::GET': SCOPED_READ(
    'read:feedback',
    [PERMISSIONS.STATUS_PAGE_MANAGE],
    'Requires read:feedback and a live permission for monitors uptime'
  ),
  'routes/api/v1/status/templates/index.ts::GET': SCOPED_READ(
    'read:feedback',
    [PERMISSIONS.STATUS_PAGE_PUBLISH],
    'Requires read:feedback and a live permission for incident-templates list'
  ),
  'routes/api/v1/status/incidents/linkable.ts::GET': SCOPED_READ(
    'read:feedback',
    [PERMISSIONS.STATUS_PAGE_PUBLISH],
    'Requires read:feedback and a live permission for incidents linkable'
  ),
  'routes/api/v1/conversations/$conversationId.incident.ts::GET': SCOPED_READ(
    'read:feedback',
    [PERMISSIONS.STATUS_PAGE_PUBLISH],
    'Requires read:feedback + read:chat and a live permission for conversations incident'
  ),
  'routes/api/v1/status/incidents/$incidentId.conversations.ts::GET': SCOPED_READ(
    'read:feedback',
    [PERMISSIONS.STATUS_PAGE_PUBLISH],
    'Requires read:feedback + read:chat and a live permission for incidents conversations'
  ),
  'routes/api/v1/status/downtimes/$downtimeId.conversations.ts::GET': SCOPED_READ(
    'read:feedback',
    [PERMISSIONS.STATUS_PAGE_PUBLISH],
    'Requires read:feedback + read:chat and a live permission for downtimes conversations'
  ),
  'routes/api/v1/portal/access.ts::GET': SCOPED_READ(
    'read:settings',
    [PERMISSIONS.SETTINGS_MANAGE],
    'Requires read:settings + read:access and a live permission for portal access'
  ),
  'routes/api/v1/portal/appearance.ts::GET': SCOPED_READ(
    'read:settings',
    [PERMISSIONS.SETTINGS_BRANDING],
    'Requires read:settings and a live permission for portal appearance'
  ),
  'routes/api/v1/moderation/default.ts::GET': SCOPED_READ(
    'read:feedback',
    [PERMISSIONS.SETTINGS_MODERATION],
    'Requires read:feedback and a live permission for moderation default'
  ),
  'routes/api/v1/portal/invitations.ts::GET': SCOPED_READ(
    'read:settings',
    [PERMISSIONS.SETTINGS_MANAGE],
    'Requires read:settings + read:access and a live permission for portal-invitations list'
  ),
  'routes/api/v1/assets/status.ts::GET': SCOPED_READ(
    'read:settings',
    [PERMISSIONS.SETTINGS_MANAGE],
    'Requires read:settings and a live permission for assets status'
  ),
  'routes/api/v1/profile/avatar.ts::POST': {
    intent: 'SCOPED_WRITE',
    scope: 'write:account',
    why: 'Only the personal key owner can change their account. Bulk notification changes are limited to records this key can see.',
  },
  'routes/api/v1/profile/avatar.ts::DELETE': {
    intent: 'SCOPED_WRITE',
    scope: 'write:account',
    why: 'Only the personal key owner can change their account. Bulk notification changes are limited to records this key can see.',
  },
  'routes/api/v1/posts/owners.ts::GET': SCOPED_READ(
    'read:feedback',
    [PERMISSIONS.POST_SET_OWNER],
    'Requires read:feedback and a live permission for posts owners'
  ),
  'routes/api/v1/posts/$postId.status-audience.ts::GET': SCOPED_READ(
    'read:feedback',
    [PERMISSIONS.POST_SET_STATUS],
    'Requires read:feedback and a live permission for posts status-audience'
  ),
  'routes/api/v1/workspace/index.ts::GET': SCOPED_READ(
    'read:settings',
    [PERMISSIONS.SETTINGS_MANAGE],
    'Requires read:settings and a live permission for workspace get'
  ),
  'routes/api/v1/workspace/owned.ts::GET': SCOPED_READ(
    'read:settings',
    [PERMISSIONS.SETTINGS_MANAGE],
    'Requires read:settings + read:account + read:access and a live permission for workspace owned'
  ),
  'routes/api/v1/widget/snippet.ts::GET': SCOPED_READ(
    'read:settings',
    [PERMISSIONS.SETTINGS_MANAGE],
    'Requires read:settings and a live permission for widget snippet'
  ),
  'routes/api/v1/imports/runs/index.ts::GET': {
    ...SCOPED_READ(
      'read:settings',
      [PERMISSIONS.SETTINGS_MANAGE],
      'Requires read:settings and a live permission for import history'
    ),
    conditionalRead: 'view=workspace also requires admin, audit.view and read:access',
  },
  'routes/api/v1/settings/email/spam-filter.ts::GET': SCOPED_READ(
    'read:settings',
    [PERMISSIONS.SETTINGS_MANAGE],
    'Requires read:settings + read:chat + read:access and a live permission for email spam-filter'
  ),
  'routes/api/v1/messages/$messageId.ts::GET': SCOPED_READ(
    'read:chat',
    [PERMISSIONS.CONVERSATION_VIEW, PERMISSIONS.TICKET_VIEW],
    'Requires read:chat and a live permission for messages get'
  ),
  'routes/api/v1/messages/$messageId.ts::PATCH': DYNAMIC_PERMISSION(
    [
      PERMISSIONS.CONVERSATION_NOTE,
      PERMISSIONS.CONVERSATION_REPLY,
      PERMISSIONS.TICKET_NOTE,
      PERMISSIONS.TICKET_REPLY,
    ],
    'Personal write:account and write:chat. The visible parent and note status select the required author permission.'
  ),
  'routes/api/v1/messages/$messageId.ts::DELETE': DYNAMIC_PERMISSION(
    [
      PERMISSIONS.CONVERSATION_NOTE,
      PERMISSIONS.CONVERSATION_REPLY,
      PERMISSIONS.TICKET_NOTE,
      PERMISSIONS.TICKET_REPLY,
      PERMISSIONS.CONVERSATION_MANAGE,
    ],
    'Personal write:account and write:chat. The visible parent and note status select the required author permission. Moderation can remove other messages.'
  ),
  'routes/api/v1/tickets/bulk.ts::POST': DYNAMIC_PERMISSION(
    [PERMISSIONS.TICKET_ASSIGN, PERMISSIONS.TICKET_SET_STATUS],
    'Requires write:chat, ticket visibility and the same action permissions as individual updates.',
    [PERMISSIONS.TICKET_VIEW]
  ),
  'routes/api/v1/conversations/bulk.ts::POST': DYNAMIC_PERMISSION(
    [
      PERMISSIONS.CONVERSATION_ASSIGN,
      PERMISSIONS.CONVERSATION_SET_STATUS,
      PERMISSIONS.CONVERSATION_SET_TAGS,
      PERMISSIONS.CONVERSATION_MANAGE,
      PERMISSIONS.CONVERSATION_REPLY,
    ],
    'Requires write:chat, conversation visibility and the same action permissions as individual updates.',
    [PERMISSIONS.CONVERSATION_VIEW]
  ),
  'routes/api/v1/members/seats.ts::GET': SCOPED_READ(
    'read:access',
    [PERMISSIONS.MEMBER_VIEW],
    'Requires read:access and a live permission for members seats'
  ),
  'routes/api/v1/billing/limits.ts::GET': SCOPED_READ(
    'read:billing',
    [PERMISSIONS.BILLING_MANAGE],
    'Requires read:billing and a live permission for billing limits'
  ),
  'routes/api/v1/workspace/limits.ts::GET': SCOPED_READ(
    'read:access',
    [PERMISSIONS.MEMBER_VIEW],
    'Requires read:access and a live permission for workspace limits'
  ),
  'routes/api/v1/me.ts::GET': {
    intent: 'KEY_IDENTITY',
    why: 'Only the calling key’s workspace and actor IDs, scopes and capabilities. Internal-only grants are refused.',
  },
  'routes/api/v1/me.key.ts::DELETE': {
    intent: 'KEY_IDENTITY',
    why: 'A valid key can give up its own access even when it has no scopes or permissions.',
  },
  'routes/api/v1/me.permissions.ts::GET': {
    intent: 'KEY_IDENTITY',
    why: 'Only the calling key’s effective permissions. Internal-only grants are refused.',
  },
  // Personal API keys: any teammate manages their own keys. A personal key acts
  // as its creator, so it can never hold more than they do.
  'lib/server/functions/personal-api-keys.ts::fetchMyApiKeysFn': END_USER(
    'self-service: lists personal API keys of the caller; team members only (inline isTeamMember), and the key is filtered to kind personal and createdById = caller'
  ),
  'lib/server/functions/cli-login.ts::previewCliLoginFn': END_USER(
    'A signed-in teammate can see the device and start time for a pending code in this workspace.'
  ),
  'lib/server/functions/cli-login.ts::approveCliLoginFn': END_USER(
    'A signed-in teammate approves personal access for their own terminal. The workspace rechecks the session, team membership, policy and requested scopes at collection.'
  ),
  'lib/server/functions/personal-api-keys.ts::createMyApiKeyFn': END_USER(
    'self-service: creates a personal API key for the caller, refused while the workspace policy is off; team members only (inline isTeamMember), and the key is filtered to kind personal and createdById = caller'
  ),
  'lib/server/functions/personal-api-keys.ts::renameMyApiKeyFn': END_USER(
    'self-service: renames one of personal API keys of the caller; team members only (inline isTeamMember), and the key is filtered to kind personal and createdById = caller'
  ),
  'lib/server/functions/personal-api-keys.ts::rotateMyApiKeyFn': END_USER(
    'self-service: rotates one of personal API keys of the caller; team members only (inline isTeamMember), and the key is filtered to kind personal and createdById = caller'
  ),
  'lib/server/functions/personal-api-keys.ts::revokeMyApiKeyFn': END_USER(
    'self-service: revokes one of personal API keys of the caller; team members only (inline isTeamMember), and the key is filtered to kind personal and createdById = caller'
  ),
  // Plan limits: every teammate sees what is over the plan; each chooser takes
  // billing rights or the permission that manages what it picks.
  'lib/server/functions/plan-notice.ts::getPlanNotice': END_USER(
    'team-any read for the admin plan strip: dashboard session and team members only (inline isTeamMember); returns plan name, dates and copy, a billing link only for billing.manage, and the operator notice only for member.view'
  ),
  'lib/server/functions/plan-limits.ts::getPlanLimitsNoticeFn': END_USER(
    'team-any read for the admin banner without member.view: dashboard session and team members only (inline isTeamMember); returns no member ids, seat counts or team links'
  ),
  'lib/server/functions/plan-limits.ts::setKeptBoardFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.BILLING_MANAGE, PERMISSIONS.SETTINGS_MANAGE],
    'choose the board that stays open: billing rights or whoever manages boards'
  ),
  'lib/server/functions/plan-limits.ts::setSeatHoldersFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.BILLING_MANAGE, PERMISSIONS.MEMBER_MANAGE],
    'choose who keeps a seat: billing rights or whoever manages members'
  ),
  'lib/server/functions/plan-limits.ts::setVisibleStatusComponentsFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.BILLING_MANAGE, PERMISSIONS.STATUS_PAGE_MANAGE],
    'choose the status components that stay public: billing rights or whoever manages the status page'
  ),
  'lib/server/functions/plan-limits.ts::setKeptSendingDomainsFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.BILLING_MANAGE, PERMISSIONS.CHANNEL_ACCOUNT_MANAGE],
    'choose the sending domains that keep sending: billing rights or whoever manages channel accounts'
  ),
  // Email senders: sending is a workspace setting (settings.manage), and whoever
  // runs the support inbox may still choose where support replies come from.
  // Domains added by name: every Domains page permission reads them, so each
  // viewer sees a domain's ownership whichever of its uses they manage.
  'lib/server/functions/domains.ts::getDomainFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.SETTINGS_CUSTOM_DOMAIN, PERMISSIONS.SETTINGS_MANAGE, PERMISSIONS.AUTH_MANAGE],
    'read by the Domains page, which any one of its use permissions opens'
  ),
  'lib/server/functions/domains.ts::listDomainsFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.SETTINGS_CUSTOM_DOMAIN, PERMISSIONS.SETTINGS_MANAGE, PERMISSIONS.AUTH_MANAGE],
    'read by the Domains page, which any one of its use permissions opens'
  ),
  'lib/server/functions/channel-accounts.ts::getEmailChannelConfigFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.SETTINGS_MANAGE, PERMISSIONS.CHANNEL_ACCOUNT_MANAGE],
    'read by the workspace Email page and the support inbox page; either permission opens it'
  ),
  'lib/server/functions/channel-accounts.ts::setEmailSenderFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.SETTINGS_MANAGE, PERMISSIONS.CHANNEL_ACCOUNT_MANAGE],
    'the support sender takes either permission; every other sender requires settings.manage'
  ),
  'lib/server/functions/channel-accounts.ts::getSurfaceSenderFn': DYNAMIC_PERMISSION(
    [
      PERMISSIONS.SETTINGS_MANAGE,
      PERMISSIONS.BOARD_MANAGE,
      PERMISSIONS.CHANGELOG_MANAGE,
      PERMISSIONS.STATUS_PAGE_MANAGE,
    ],
    'read-only From line: an admin, or the manager of the product that sends that kind of email'
  ),
  'lib/server/functions/assistant-connectors.ts::createConnectorFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'either AI permission opens it, and assigning to an agent also requires that agent AI permission'
  ),
  'lib/server/functions/assistant-connectors.ts::deleteConnectorFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'shared AI settings: a holder of either AI permission may use them'
  ),
  'lib/server/functions/assistant-connectors.ts::getConnectorFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'shared AI settings: a holder of either AI permission may use them'
  ),
  'lib/server/functions/assistant-connectors.ts::listConnectorsFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'shared AI settings: a holder of either AI permission may use them'
  ),
  'lib/server/functions/assistant-connectors.ts::refreshConnectorFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'shared AI settings: a holder of either AI permission may use them'
  ),
  'lib/server/functions/assistant-connectors.ts::startConnectorOAuthFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'shared AI settings: a holder of either AI permission may use them'
  ),
  'lib/server/functions/assistant-connectors.ts::updateConnectorFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'either AI permission opens it, and assigning to an agent also requires that agent AI permission'
  ),
  'lib/server/functions/assistant-documents.ts::deleteAssistantDocumentFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'the check requires the AI permission of every assistant (Agent: ai.customer.manage, Copilot: ai.teammate.manage) the item is on now or is put on'
  ),
  'lib/server/functions/assistant-documents.ts::dismissAssistantDocumentReplacementFn':
    DYNAMIC_PERMISSION(
      [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
      'the check requires the AI permission of every assistant (Agent: ai.customer.manage, Copilot: ai.teammate.manage) the item is on now or is put on'
    ),
  'lib/server/functions/assistant-documents.ts::listAssistantDocumentsFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'shared AI settings: a holder of either AI permission may use them'
  ),
  'lib/server/functions/assistant-documents.ts::startAssistantDocumentUploadFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'the check requires the AI permission of every assistant (Agent: ai.customer.manage, Copilot: ai.teammate.manage) the item is on now or is put on'
  ),
  'lib/server/functions/assistant-documents.ts::confirmAssistantDocumentUploadFn':
    DYNAMIC_PERMISSION(
      [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
      'the check requires the AI permission of every assistant (Agent: ai.customer.manage, Copilot: ai.teammate.manage) the item is on now or is put on'
    ),
  'lib/server/functions/assistant-documents.ts::renameAssistantDocumentFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'the check requires the AI permission of every assistant (Agent: ai.customer.manage, Copilot: ai.teammate.manage) the item is on now or is put on'
  ),
  'lib/server/functions/assistant-documents.ts::setAssistantDocumentAvailabilityFn':
    DYNAMIC_PERMISSION(
      [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
      'the check requires the AI permission of every assistant (Agent: ai.customer.manage, Copilot: ai.teammate.manage) the item is on now or is put on'
    ),
  'routes/api/admin/assistant/documents.upload.ts::handleDocumentUpload': DYNAMIC_PERMISSION(
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'the check requires the AI permission of every assistant (Agent: ai.customer.manage, Copilot: ai.teammate.manage) the item is on now or is put on'
  ),
  // Settings pages owned by a narrower permission read what they show with it.
  'lib/server/functions/settings.ts::fetchPortalPageConfigFn': DYNAMIC_PERMISSION(
    PORTAL_PAGE_CONFIG_READ_PERMISSIONS,
    'any one of these reads; the moderation default goes only to settings.manage or settings.moderation, the portal tabs and welcome message only to settings.manage or settings.branding, and nothing else of the portal config'
  ),
  'lib/server/functions/portal-summary.ts::fetchPortalSummaryFn': DYNAMIC_PERMISSION(
    PORTAL_DESIGN_READ_PERMISSIONS,
    "Settings > Portal's summary of the live theme, tabs and welcome message: the Design tab's readers (settings.manage or settings.branding)"
  ),
  'integrations/github/server/functions.ts::getGitHubChannelStatusFn': DYNAMIC_PERMISSION(
    GITHUB_CHANNEL_STATUS_READ_PERMISSIONS,
    'the GitHub channel page (channel_account.manage) and the Channels hub (settings.manage) read the connection status; never the token'
  ),
  'lib/server/functions/assistant-guidance-stats.ts::getGuidanceRuleStatsFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'shared AI settings: a holder of either AI permission may use them'
  ),
  'lib/server/functions/assistant-guidance.ts::createGuidanceRuleFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'the check requires the AI permission of every assistant (Agent: ai.customer.manage, Copilot: ai.teammate.manage) the item is on now or is put on'
  ),
  'lib/server/functions/assistant-guidance.ts::deleteGuidanceRuleFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'the check requires the AI permission of every assistant (Agent: ai.customer.manage, Copilot: ai.teammate.manage) the item is on now or is put on'
  ),
  'lib/server/functions/assistant-guidance.ts::listAssistantToolsFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'shared AI settings: a holder of either AI permission may use them'
  ),
  'lib/server/functions/assistant-guidance.ts::listGuidanceRulesFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'shared AI settings: a holder of either AI permission may use them'
  ),
  'lib/server/functions/assistant-guidance.ts::reorderGuidanceRulesFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'the check requires the AI permission of every assistant (Agent: ai.customer.manage, Copilot: ai.teammate.manage) the item is on now or is put on'
  ),
  'lib/server/functions/assistant-guidance.ts::updateGuidanceRuleFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'the check requires the AI permission of every assistant (Agent: ai.customer.manage, Copilot: ai.teammate.manage) the item is on now or is put on'
  ),
  'lib/server/functions/assistant-settings.ts::getAssistantSettingsFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'shared AI settings: a holder of either AI permission may use them'
  ),
  'lib/server/functions/assistant-settings.ts::updateAssistantToolRulesFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'the check requires the AI permission of the agent the rule or tool rules belong to'
  ),
  'lib/server/functions/assistant-skills.ts::createSkillFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'either AI permission opens it, and assigning to an agent also requires that agent AI permission'
  ),
  'lib/server/functions/assistant-skills.ts::deleteSkillFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'shared AI settings: a holder of either AI permission may use them'
  ),
  'lib/server/functions/assistant-skills.ts::listSkillsFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'shared AI settings: a holder of either AI permission may use them'
  ),
  'lib/server/functions/assistant-skills.ts::updateSkillFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'either AI permission opens it, and assigning to an agent also requires that agent AI permission'
  ),
  'lib/server/functions/assistant-snippets.ts::createSnippetFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'the check requires the AI permission of every assistant (Agent: ai.customer.manage, Copilot: ai.teammate.manage) the item is on now or is put on'
  ),
  'lib/server/functions/assistant-snippets.ts::deleteSnippetFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'the check requires the AI permission of every assistant (Agent: ai.customer.manage, Copilot: ai.teammate.manage) the item is on now or is put on'
  ),
  'lib/server/functions/assistant-snippets.ts::listSnippetsFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'shared AI settings: a holder of either AI permission may use them'
  ),
  'lib/server/functions/assistant-snippets.ts::updateSnippetFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'the check requires the AI permission of every assistant (Agent: ai.customer.manage, Copilot: ai.teammate.manage) the item is on now or is put on'
  ),
  'lib/server/functions/assistant-web-sources.ts::addWebSourceFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'the check requires the AI permission of every assistant (Agent: ai.customer.manage, Copilot: ai.teammate.manage) the item is on now or is put on'
  ),
  'lib/server/functions/assistant-web-sources.ts::deleteWebSourceFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'the check requires the AI permission of every assistant (Agent: ai.customer.manage, Copilot: ai.teammate.manage) the item is on now or is put on'
  ),
  'lib/server/functions/assistant-web-sources.ts::deleteWebsiteFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'the check requires the AI permission of every assistant (Agent: ai.customer.manage, Copilot: ai.teammate.manage) the website or any of its pages is on'
  ),
  'lib/server/functions/assistant-web-sources.ts::listWebsitesFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'shared AI settings: a holder of either AI permission may use them'
  ),
  'lib/server/functions/assistant-website-notices.ts::dismissWebsiteDropNoticeFn':
    DYNAMIC_PERMISSION(
      [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
      'shared AI settings: a holder of either AI permission may use them'
    ),
  'lib/server/functions/assistant-web-sources.ts::setWebsiteAvailabilityFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'the check requires the AI permission of every assistant (Agent: ai.customer.manage, Copilot: ai.teammate.manage) the website or any of its pages is on now or is put on'
  ),
  'lib/server/functions/assistant-web-sources.ts::syncWebsiteFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'the check requires the AI permission of every assistant (Agent: ai.customer.manage, Copilot: ai.teammate.manage) the website or any of its pages is on'
  ),
  'lib/server/functions/assistant-web-sources.ts::listWebSourcesFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'shared AI settings: a holder of either AI permission may use them'
  ),
  'lib/server/functions/assistant-web-sources.ts::setWebSourceEnabledFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'the check requires the AI permission of every assistant (Agent: ai.customer.manage, Copilot: ai.teammate.manage) the item is on now or is put on'
  ),
  'lib/server/functions/assistant-web-sources.ts::setWebSourceAvailabilityFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
    'the check requires the AI permission of every assistant (Agent: ai.customer.manage, Copilot: ai.teammate.manage) the item is on now or is put on'
  ),
  // Workspace email switches: each switch is changed by its module's permission
  // or settings.manage, checked per email in settings.email-switches.ts.
  'lib/server/functions/email-switches.ts::getEmailSwitchesFn': DYNAMIC_PERMISSION(
    EMAIL_SWITCH_READ_PERMISSIONS,
    'any one of the switch permissions reads the list; each row says whether the caller may change it'
  ),
  'lib/server/functions/email-switches.ts::setEmailPurposeOnFn': DYNAMIC_PERMISSION(
    EMAIL_SWITCH_READ_PERMISSIONS,
    "the email's own permission (board.manage, settings.moderation, channel_account.manage, changelog.manage, status_page.manage) or settings.manage; a locked email is refused for everyone"
  ),
  // Email previews and test sends: anyone who can open the Emails tab; a test
  // goes only to the caller's own address (email-preview.ts).
  'lib/server/functions/email-preview.ts::renderEmailPreviewFn': DYNAMIC_PERMISSION(
    EMAIL_SWITCH_READ_PERMISSIONS,
    'any one of the switch permissions previews any email on sample content; the From only to whoever may read that sender'
  ),
  'lib/server/functions/email-preview.ts::sendEmailTestFn': DYNAMIC_PERMISSION(
    EMAIL_SWITCH_READ_PERMISSIONS,
    "only an email the caller can switch (an always-sent one: settings.manage); sent only to the caller's own address, 10 an hour"
  ),
  'routes/api/v1/settings/email/switches.ts::GET': DYNAMIC_PERMISSION(
    EMAIL_SWITCH_READ_PERMISSIONS,
    'the key needs the read:settings scope and any one of the switch permissions'
  ),
  'routes/api/v1/settings/email/switches.$purposeId.ts::PATCH': DYNAMIC_PERMISSION(
    EMAIL_SWITCH_READ_PERMISSIONS,
    "the key needs the write:settings scope and the email's own permission or settings.manage, with the scope that permission maps to"
  ),
  // The email footer routes: settings.manage, checked in settings.email-footer.ts.
  'routes/api/v1/settings/email/footer.ts::GET': DYNAMIC_PERMISSION(
    [PERMISSIONS.SETTINGS_MANAGE],
    'the key needs the read:settings scope and settings.manage'
  ),
  'routes/api/v1/settings/email/footer.ts::PATCH': DYNAMIC_PERMISSION(
    [PERMISSIONS.SETTINGS_MANAGE],
    'the key needs the write:settings scope and settings.manage, with the scope that permission maps to'
  ),
  // Quackback AI knowledge (documents and snippets). Reads take either AI
  // permission (both are write-verbed, so they are checked after the read
  // scope by hand). A change takes the AI permission of every assistant the
  // item is on now and every one it is put on, within the key's scopes
  // (domains/api/ai-knowledge.ts), checked again under the row lock.
  'routes/api/v1/billing/index.ts::GET': SCOPED_READ(
    'read:billing',
    [PERMISSIONS.BILLING_MANAGE],
    'Personal billing access and the live billing permission are both required.'
  ),
  'routes/api/v1/billing/invoices.ts::GET': SCOPED_READ(
    'read:billing',
    [PERMISSIONS.BILLING_MANAGE],
    'Personal billing access and the live billing permission are both required.'
  ),
  'routes/api/v1/billing/plans.ts::GET': SCOPED_READ(
    'read:billing',
    [PERMISSIONS.BILLING_MANAGE],
    'Personal billing access and the live billing permission are both required.'
  ),
  'routes/api/v1/billing/usage.ts::GET': SCOPED_READ(
    'read:billing',
    [PERMISSIONS.BILLING_MANAGE],
    'Personal billing access and the live billing permission are both required.'
  ),
  'routes/api/v1/ai/documents/index.ts::GET': SCOPED_READ(
    'read:feedback',
    AI_ANY_PERMISSIONS,
    'the key needs the read:feedback scope and either AI permission'
  ),
  'routes/api/v1/ai/documents/index.ts::POST': DYNAMIC_PERMISSION(AI_ANY_PERMISSIONS, AI_ITEM_RULE),
  'routes/api/v1/ai/documents/$documentId.ts::GET': SCOPED_READ(
    'read:feedback',
    AI_ANY_PERMISSIONS,
    'the key needs the read:feedback scope and either AI permission'
  ),
  'routes/api/v1/ai/documents/$documentId.ts::PATCH': DYNAMIC_PERMISSION(
    AI_ANY_PERMISSIONS,
    AI_ITEM_RULE
  ),
  'routes/api/v1/ai/documents/$documentId.ts::DELETE': DYNAMIC_PERMISSION(
    AI_ANY_PERMISSIONS,
    AI_ITEM_RULE
  ),
  'routes/api/v1/ai/documents/$documentId.file.ts::PUT': DYNAMIC_PERMISSION(
    AI_ANY_PERMISSIONS,
    AI_ITEM_RULE
  ),
  'routes/api/v1/ai/snippets/index.ts::GET': SCOPED_READ(
    'read:feedback',
    AI_ANY_PERMISSIONS,
    'the key needs the read:feedback scope and either AI permission'
  ),
  'routes/api/v1/ai/snippets/index.ts::POST': DYNAMIC_PERMISSION(AI_ANY_PERMISSIONS, AI_ITEM_RULE),
  'routes/api/v1/ai/snippets/$snippetId.ts::GET': SCOPED_READ(
    'read:feedback',
    AI_ANY_PERMISSIONS,
    'the key needs the read:feedback scope and either AI permission'
  ),
  'routes/api/v1/ai/snippets/$snippetId.ts::PATCH': DYNAMIC_PERMISSION(
    AI_ANY_PERMISSIONS,
    AI_ITEM_RULE
  ),
  'routes/api/v1/ai/snippets/$snippetId.ts::DELETE': DYNAMIC_PERMISSION(
    AI_ANY_PERMISSIONS,
    AI_ITEM_RULE
  ),
  'routes/api/v1/settings/index.ts::GET': DYNAMIC_PERMISSION(
    SETTINGS_REGISTRY_PERMISSIONS,
    'the key needs the read:settings scope; the list holds only the areas whose permission the key holds'
  ),
  'routes/api/v1/settings/$area.ts::GET': DYNAMIC_PERMISSION(
    SETTINGS_REGISTRY_PERMISSIONS,
    'the key needs the read:settings scope and the permission of the area read, checked again in the registry'
  ),
  'routes/api/v1/settings/$area.ts::PATCH': DYNAMIC_PERMISSION(
    SETTINGS_REGISTRY_PERMISSIONS,
    'the key needs the write:settings scope and the permission of the area changed, checked again in the registry and again when an approval is decided'
  ),
  'routes/api/v1/settings/receipts.$receiptId.undo.ts::POST': DYNAMIC_PERMISSION(
    SETTINGS_REGISTRY_PERMISSIONS,
    'the key needs the write:settings scope and the permission of every area the receipt changed'
  ),
  'lib/server/functions/ask-search.ts::searchWorkspaceFn': DYNAMIC_PERMISSION(
    [
      PERMISSIONS.POST_VIEW_PRIVATE,
      PERMISSIONS.HELP_CENTER_MANAGE,
      PERMISSIONS.CHANGELOG_VIEW_DRAFT,
      PERMISSIONS.CHANGELOG_MANAGE,
      PERMISSIONS.CONVERSATION_VIEW,
      PERMISSIONS.CONVERSATION_VIEW_ALL,
      PERMISSIONS.TICKET_VIEW,
      PERMISSIONS.TICKET_VIEW_ALL,
      PERMISSIONS.PEOPLE_VIEW,
      PERMISSIONS.MEMBER_VIEW,
      PERMISSIONS.COMPANY_VIEW,
    ],
    "team dashboard search: each kind needs its page permission and reads through that kind's row visibility (posts, conversations, tickets, help center audience, changelog drafts) for the effective actor, full text and semantic alike"
  ),
  // Anyone signed in acts only on their OWN address here: the principal comes
  // from the session, never from the request, so there is no object whose
  // visibility could be checked and no permission that would mean anything.
  // Abuse is bounded by the rate limiter rather than by authorization, because
  // the risk is mailing a stranger, not reading someone else's data.
  'lib/server/functions/device-auth.ts::lookupDeviceCodeFn': END_USER(
    'a signed-in person opens a device sign-in code; the code binds to the first account that looks it up and no other account can settle it'
  ),
  'lib/server/functions/device-auth.ts::decideDeviceCodeFn': END_USER(
    'a signed-in person approves or denies a code only they opened; the grant is narrowed to what the client asked for'
  ),
  'lib/server/functions/contact-email.ts::getEmailChangeStateFn': END_USER(
    'reads only the caller own address state'
  ),
  'lib/server/functions/contact-email.ts::sendCurrentAddressCodeFn': END_USER(
    'sends a code to the caller own current address; no input is taken'
  ),
  'lib/server/functions/contact-email.ts::requestEmailChangeFn': END_USER(
    'signed-in person claiming an address for their own account'
  ),
  'lib/server/functions/contact-email.ts::confirmEmailChangeFn': END_USER(
    'writes the caller own address, gated on a code proving they hold it'
  ),
  // Signing in again reads only the caller's own sign-in: their address, their
  // linked providers and whether their session is fresh. Nothing is written.
  'lib/server/functions/sign-in-again.ts::getSignInAgainOptionsFn': END_USER(
    'reads how the caller signs in and whether they signed in recently'
  ),
  // Assistant proposals are item-scoped after authentication. Reads/rejections
  // require visibility of the concrete parent; approval additionally checks
  // every permission declared by the current Writer tool specification.
  'lib/server/functions/assistant-pending-actions.ts::getAssistantPendingActionFn':
    DYNAMIC_PERMISSION(
      [PERMISSIONS.CONVERSATION_VIEW, PERMISSIONS.TICKET_VIEW, PERMISSIONS.COPILOT_USE],
      'caller must be able to view the pending action parent'
    ),
  'lib/server/functions/assistant-actions.ts::rejectAssistantActionFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.CONVERSATION_VIEW, PERMISSIONS.TICKET_VIEW, PERMISSIONS.COPILOT_USE],
    'caller must be able to view the pending action parent'
  ),
  'lib/server/functions/assistant-actions.ts::approveAssistantActionFn': DYNAMIC_PERMISSION(
    [
      PERMISSIONS.CONVERSATION_VIEW,
      PERMISSIONS.TICKET_VIEW,
      PERMISSIONS.COPILOT_USE,
      PERMISSIONS.SETTINGS_MANAGE,
      PERMISSIONS.SETTINGS_BRANDING,
      PERMISSIONS.OFFICE_HOURS_MANAGE,
      PERMISSIONS.CHANGELOG_MANAGE,
      PERMISSIONS.CONVERSATION_SET_ATTRIBUTES,
      PERMISSIONS.CONVERSATION_SET_STATUS,
      PERMISSIONS.TICKET_CREATE,
      PERMISSIONS.POST_CREATE,
      PERMISSIONS.POST_VOTE_ON_BEHALF,
    ],
    'caller must view the parent and hold every permission declared by the Writer tool'
  ),
  // Changelog self-serve subscribe/unsubscribe + status: any authenticated
  // principal manages their own changelog email subscription.
  'lib/server/functions/changelog-subscriptions.ts::subscribeToChangelogFn': END_USER(
    'signed-in caller subscribes themself to changelog emails'
  ),
  'lib/server/functions/changelog-subscriptions.ts::unsubscribeFromChangelogFn': END_USER(
    'signed-in caller unsubscribes themself from changelog emails'
  ),
  'lib/server/functions/changelog-subscriptions.ts::getMyChangelogSubscriptionFn': END_USER(
    'signed-in caller reads their own changelog subscription status'
  ),
  // Status page self-serve subscribe/unsubscribe: any authenticated principal
  // manages their own status-page email subscription (anonymous sessions are
  // rejected inside subscribeStatusFn, which opens the portal auth dialog).
  'lib/server/functions/status-subscriptions.ts::subscribeStatusFn': END_USER(
    'signed-in caller subscribes themself to status-page emails'
  ),
  'lib/server/functions/status-subscriptions.ts::unsubscribeStatusFn': END_USER(
    'signed-in caller unsubscribes themself from status-page emails'
  ),
  'lib/server/functions/status-subscriptions.ts::getMyStatusSubscriptionFn': END_USER(
    'signed-in caller reads their own status-page subscription status'
  ),
  // Visitor conversations (widget + portal): any authenticated principal; team-vs-visitor
  // scope is refined inside each handler (see NOT_A_GATE entries below).
  'lib/server/functions/conversation.ts::sendConversationMessageFn': END_USER(
    'visitor sends a conversation message'
  ),
  'lib/server/functions/conversation.ts::listConversationMessagesFn': END_USER(
    'visitor pages their own conversation'
  ),
  'lib/server/functions/conversation.ts::markConversationReadFn': END_USER(
    'visitor marks their conversation read'
  ),
  'lib/server/functions/conversation.ts::sendConversationTypingFn': END_USER(
    'visitor typing indicator'
  ),
  'lib/server/functions/conversation.ts::submitCsatFn': END_USER('visitor submits a CSAT rating'),
  'lib/server/functions/conversation.ts::mintConversationStreamTokenFn': END_USER(
    'visitor mints their SSE stream token'
  ),
  'lib/server/functions/conversation.ts::deleteConversationMessageFn': END_USER(
    'author deletes their own conversation message'
  ),
  'lib/server/functions/conversation.ts::editConversationMessageFn': DYNAMIC_PERMISSION(
    [
      PERMISSIONS.CONVERSATION_REPLY,
      PERMISSIONS.CONVERSATION_NOTE,
      PERMISSIONS.TICKET_REPLY,
      PERMISSIONS.TICKET_NOTE,
    ],
    'author edits their own message; needs the permission that writes that kind (reply or note, conversation or ticket)'
  ),
  'lib/server/functions/conversation.ts::addMessageAttachmentsFn': DYNAMIC_PERMISSION(
    [
      PERMISSIONS.CONVERSATION_REPLY,
      PERMISSIONS.CONVERSATION_NOTE,
      PERMISSIONS.TICKET_REPLY,
      PERMISSIONS.TICKET_NOTE,
    ],
    'author adds files to their own sent message; the same rule as editing it (loadEditableMessage)'
  ),
  'lib/server/functions/conversation.ts::removeMessageAttachmentFn': DYNAMIC_PERMISSION(
    [
      PERMISSIONS.CONVERSATION_REPLY,
      PERMISSIONS.CONVERSATION_NOTE,
      PERMISSIONS.TICKET_REPLY,
      PERMISSIONS.TICKET_NOTE,
    ],
    'author removes a file from their own sent message; the same rule as editing it (loadEditableMessage)'
  ),

  // Requester tickets (converged Messages surface): a signed-in requester's
  // ticket surface is their conversation pair; these fns feed the shared
  // thread's ticket header (linked-ticket read, stage labels, intake-form
  // labels) and the watch bell, plus the own-ticket create behind the widget
  // New-Ticket form. Ownership is enforced in the requester service.
  'lib/server/functions/tickets.ts::createMyTicketFn': END_USER(
    'requester files their own customer ticket (flag-gated; forced requester = caller; anonymous tier requires a contact email)'
  ),
  'lib/server/functions/tickets.ts::getConversationLinkedTicketFn': END_USER(
    "requester reads their own conversation's linked ticket (flag-gated; pair + ownership scoped)"
  ),
  'lib/server/functions/tickets.ts::getMyTicketFormFn': END_USER(
    'requester reads the intake type/form shape to label their stored answers (flag-gated)'
  ),
  'lib/server/functions/tickets.ts::getMyTicketWatchStatusFn': END_USER(
    'requester reads the watch state of their own ticket (flag-gated)'
  ),
  'lib/server/functions/tickets.ts::getMyTicketStageLabelsFn': END_USER(
    'requester reads the workspace stage labels shown on their own tickets (B19 StageTracker)'
  ),
  'lib/server/functions/tickets.ts::getMyTicketsFn': END_USER(
    'requester lists their own tickets with their public stage (flag-gated; ownership scoped)'
  ),
  'lib/server/functions/tickets.ts::watchMyTicketFn': END_USER(
    'requester watches their own ticket (flag-gated)'
  ),
  'lib/server/functions/tickets.ts::unwatchMyTicketFn': END_USER(
    'requester unwatches their own ticket (flag-gated)'
  ),
  'lib/server/functions/tickets.ts::getMyTicketSharingFn': END_USER(
    'who is on a ticket the caller opened or was shared with: names only (flag-gated; ownership or share scoped)'
  ),
  'lib/server/functions/tickets.ts::listMyTicketColleaguesFn': END_USER(
    "the requester's own company colleagues they may share a ticket with: names only, empty unless the requester can share (flag-gated)"
  ),
  'lib/server/functions/tickets.ts::shareMyTicketFn': END_USER(
    'the requester shares their own ticket with a same-company colleague (flag-gated; rate-limited, capped)'
  ),
  'lib/server/functions/tickets.ts::removeMyTicketShareFn': END_USER(
    'the requester takes off someone they added, or a participant leaves a ticket shared with them (flag-gated)'
  ),

  // Comments / reactions: end-user create + own-edit/delete.
  'lib/server/functions/comments.ts::createCommentFn': END_USER('end-user posts a comment'),
  'lib/server/functions/comments.ts::addReactionFn': END_USER('end-user adds a reaction'),
  'lib/server/functions/comments.ts::removeReactionFn': END_USER('end-user removes their reaction'),
  'lib/server/functions/comments.ts::userEditCommentFn': END_USER('author edits their own comment'),
  'lib/server/functions/comments.ts::userDeleteCommentFn': END_USER(
    'author deletes their own comment'
  ),

  // Own-account + own-content end-user actions.
  'lib/server/functions/link-preview.ts::unfurlLinkFn': END_USER('link unfurl for the composer'),
  'lib/server/functions/notifications.ts::getNotificationsFn': END_USER('own notifications list'),
  'lib/server/functions/notifications.ts::getUnreadCountFn': END_USER('own unread count'),
  'lib/server/functions/notifications.ts::markNotificationAsReadFn': END_USER(
    'mark own notification read'
  ),
  'lib/server/functions/notifications.ts::markAllNotificationsAsReadFn': END_USER(
    'mark all own notifications read'
  ),
  'lib/server/functions/notifications.ts::archiveNotificationFn': END_USER(
    'archive own notification'
  ),
  'lib/server/functions/notifications.ts::archiveAllReadNotificationsFn': END_USER(
    'archive all own read notifications'
  ),
  'lib/server/functions/portal.ts::fetchSubscriptionStatus': END_USER(
    'own subscription status (portal)'
  ),
  'lib/server/functions/public-posts.ts::userEditPostFn': END_USER('author edits their own post'),
  'lib/server/functions/public-posts.ts::userDeletePostFn': END_USER(
    'author deletes their own post'
  ),
  'lib/server/functions/public-posts.ts::toggleVoteFn': END_USER('end-user votes on a post'),
  'lib/server/functions/public-posts.ts::createPublicPostFn': END_USER('end-user submits a post'),
  'lib/server/functions/following.ts::getMyFollowingFn': END_USER(
    'the posts and tickets the caller follows (portal-gated; scoped to their own subscriptions and what they can see)'
  ),
  'lib/server/functions/subscriptions.ts::fetchSubscriptionStatus':
    END_USER('own subscription status'),
  'lib/server/functions/subscriptions.ts::subscribeToPostFn': END_USER('subscribe self to a post'),
  'lib/server/functions/subscriptions.ts::unsubscribeFromPostFn': END_USER(
    'unsubscribe self from a post'
  ),
  'lib/server/functions/subscriptions.ts::updateSubscriptionLevelFn': END_USER(
    'update own subscription level'
  ),
  'lib/server/functions/uploads.ts::getAvatarUploadUrlFn': END_USER('own avatar upload URL'),
  'lib/server/functions/user.ts::requirePrincipalId': END_USER(
    'own-profile helper — resolves the caller principal'
  ),
  'lib/server/functions/admin-overview.ts::fetchAdminOverviewFn': END_USER(
    'admin home aggregation — each product section still gates on its own permission'
  ),

  // Widget BFF: Bearer-only surfaces. Site `requireAuth` denies widget; these
  // call `requireWidgetAuth` and reuse the same domain run* helpers.
  'lib/server/functions/widget/posts.ts::widgetCreatePublicPostFn': END_USER(
    'widget visitor submits a post'
  ),
  'lib/server/functions/widget/posts.ts::widgetToggleVoteFn': END_USER(
    'widget visitor votes on a post'
  ),
  'lib/server/functions/widget/comments.ts::widgetCreateCommentFn': END_USER(
    'widget visitor posts a comment'
  ),
  'lib/server/functions/widget/comments.ts::widgetAddReactionFn': END_USER(
    'widget visitor adds a reaction'
  ),
  'lib/server/functions/widget/comments.ts::widgetRemoveReactionFn': END_USER(
    'widget visitor removes their reaction'
  ),
  'lib/server/functions/widget/tickets.ts::widgetGetMyTicketsFn': END_USER(
    'widget visitor lists their own tickets'
  ),
  'lib/server/functions/widget/tickets.ts::widgetGetMyTicketStageLabelsFn': END_USER(
    'widget visitor reads ticket stage labels'
  ),
  'lib/server/functions/widget/tickets.ts::widgetGetMyTicketFormFn': END_USER(
    'widget visitor reads intake form labels'
  ),
  'lib/server/functions/widget/tickets.ts::widgetGetMyTicketWatchStatusFn': END_USER(
    'widget visitor reads watch state of their ticket'
  ),
  'lib/server/functions/widget/tickets.ts::widgetGetConversationLinkedTicketFn': END_USER(
    "widget visitor reads their conversation's linked ticket"
  ),
  'lib/server/functions/widget/tickets.ts::widgetCreateMyTicketFn': END_USER(
    'widget visitor files their own ticket'
  ),
  'lib/server/functions/widget/tickets.ts::widgetWatchMyTicketFn': END_USER(
    'widget visitor watches their own ticket'
  ),
  'lib/server/functions/widget/tickets.ts::widgetUnwatchMyTicketFn': END_USER(
    'widget visitor unwatches their own ticket'
  ),
  'lib/server/functions/widget/tickets.ts::widgetGetMyTicketSharingFn': END_USER(
    'widget visitor sees who is on a ticket they opened or were shared with: names only'
  ),
  'lib/server/functions/widget/tickets.ts::widgetListMyTicketColleaguesFn': END_USER(
    'widget visitor lists their own company colleagues they may share a ticket with: names only'
  ),
  'lib/server/functions/widget/tickets.ts::widgetShareMyTicketFn': END_USER(
    'widget visitor shares their own ticket with a same-company colleague'
  ),
  'lib/server/functions/widget/tickets.ts::widgetRemoveMyTicketShareFn': END_USER(
    'widget visitor takes off someone they added, or leaves a ticket shared with them'
  ),
  'lib/server/functions/widget/conversation.ts::widgetSendConversationMessageFn': END_USER(
    'widget visitor sends a conversation message'
  ),
  'lib/server/functions/widget/conversation.ts::widgetListConversationMessagesFn': END_USER(
    'widget visitor pages their own conversation'
  ),
  'lib/server/functions/widget/conversation.ts::widgetMarkConversationReadFn': END_USER(
    'widget visitor marks their conversation read'
  ),
  'lib/server/functions/widget/conversation.ts::widgetSendConversationTypingFn': END_USER(
    'widget visitor typing indicator'
  ),
  'lib/server/functions/widget/conversation.ts::widgetSubmitCsatFn': END_USER(
    'widget visitor submits a CSAT rating'
  ),
  'lib/server/functions/widget/conversation.ts::widgetMintConversationStreamTokenFn': END_USER(
    'widget visitor mints their SSE stream token'
  ),
  'lib/server/functions/widget/user.ts::widgetGetUserStatsFn': END_USER(
    'widget visitor reads own engagement stats'
  ),
  'lib/server/functions/user.ts::updateNotificationPreferencesFn': END_USER(
    'update own notification preferences; widget scope is refused separately'
  ),
  'lib/server/functions/teammate-preferences.ts::getMyLanguagePreferenceFn': END_USER(
    'teammate reads their own language preference'
  ),
  'lib/server/functions/teammate-preferences.ts::setMyLanguagePreferenceFn': END_USER(
    'teammate sets their own language preference'
  ),
  'lib/server/functions/person-language.ts::getMyLanguageFn': END_USER(
    'a signed-in person reads their own page language'
  ),
  'lib/server/functions/person-language.ts::setMyLanguageFn': END_USER(
    'a signed-in person sets their own page language'
  ),

  // MCP transport entry: a valid key authenticates; per-tool scopes authorize
  // (see MCP_TOOL_NAMES). Not a permission gate on its own.
  'lib/server/mcp/handler.ts::resolveAuthContext': {
    intent: 'MCP_ENTRY',
    why: 'MCP transport entry — a valid key authenticates; per-tool scopes provide authorization',
  },

  // Field-scoped write: a valid key authenticates, then assertApiPermissions
  // enforces the permission for each field the PATCH touches (title/content ->
  // post.edit, statusId -> post.set_status, tagIds -> post.set_tags,
  // ownerPrincipalId -> post.set_owner). No single static permission covers it.
  'routes/api/v1/files/index.ts::POST': DYNAMIC_PERMISSION(
    [
      PERMISSIONS.CONVERSATION_REPLY,
      PERMISSIONS.TICKET_CREATE,
      PERMISSIONS.POST_CREATE,
      PERMISSIONS.POST_EDIT,
      PERMISSIONS.COMMENT_MODERATE,
      PERMISSIONS.COMMENT_EDIT,
    ],
    'upload a file to attach: assertApiWriteAccess takes any one permission that writes something a file can be attached to, with the scope that carries it'
  ),
  'lib/server/domains/files/files.owner-route.ts::resolveFileReader': {
    intent: 'PUBLIC_DATA',
    why: 'stable link to a file on a post or comment: any valid key reads what a signed-out visitor could (assertPostViewable as the anonymous actor, behind the portal gate); a key holding post.view_private, permission and scope, reads as its team. Also answers sessions and no credentials at all',
  },
  'routes/api/v1/posts/$postId.ts::PATCH': DYNAMIC_PERMISSION(
    [
      PERMISSIONS.POST_EDIT,
      PERMISSIONS.POST_SET_STATUS,
      PERMISSIONS.POST_SET_TAGS,
      PERMISSIONS.POST_SET_OWNER,
    ],
    'field-scoped post PATCH — assertApiPermissions authorizes per changed field'
  ),
  // Bulk inbox action: the permission depends on the action (assign vs tag vs
  // status), so the gate is bare and the per-action permission is asserted at
  // runtime, identical to performing each action through its single-conversation fn.
  'lib/server/functions/conversation.ts::bulkUpdateConversationsFn': DYNAMIC_PERMISSION(
    [
      PERMISSIONS.CONVERSATION_ASSIGN,
      PERMISSIONS.CONVERSATION_SET_TAGS,
      PERMISSIONS.CONVERSATION_REPLY,
      PERMISSIONS.CONVERSATION_SET_STATUS,
      PERMISSIONS.CONVERSATION_MANAGE,
    ],
    'bulk action — assign/assign_team require conversation.assign, tag requires conversation.set_tags, macro requires conversation.reply, delete_forever requires conversation.manage, the rest conversation.set_status'
  ),

  // Ticket-axis counterpart of the bulk inbox action above: same dynamic
  // per-action gate (assign/assign_team require ticket.assign; priority/
  // set_status require ticket.set_status).
  'lib/server/functions/tickets.ts::bulkUpdateTicketsFn': DYNAMIC_PERMISSION(
    [PERMISSIONS.TICKET_ASSIGN, PERMISSIONS.TICKET_SET_STATUS],
    'bulk action — assign/assign_team require ticket.assign, the rest ticket.set_status'
  ),

  // Attribute-value write: the permission depends on the target (conversation
  // vs ticket), so the gate is bare and the per-target permission is asserted
  // at runtime. There is no dedicated ticket-attribute permission in the
  // catalogue, so a ticket target reuses ticket.set_status (same precedent as
  // softDeleteTicket).
  'lib/server/functions/conversation-attributes.ts::setConversationAttributeValueFn':
    DYNAMIC_PERMISSION(
      [PERMISSIONS.CONVERSATION_SET_ATTRIBUTES, PERMISSIONS.TICKET_SET_STATUS],
      'target-dependent — a conversation target requires conversation.set_attributes, a ticket target requires ticket.set_status'
    ),

  // Unified inbox (UNIFIED-INBOX-SPEC.md §3.1): the permission depends on
  // which kind(s) the actor can see, so the gate is bare and
  // `canViewInboxAtAll` asserts the either-or at runtime — a caller holding
  // only `ticket.view` still reaches the endpoint (conversation-only callers
  // just get a ticket-empty feed and vice versa, per the RBAC decision log).
  'lib/server/functions/inbox.ts::listInboxItemsFn': DYNAMIC_PERMISSION(
    [
      PERMISSIONS.CONVERSATION_VIEW,
      PERMISSIONS.CONVERSATION_VIEW_ALL,
      PERMISSIONS.TICKET_VIEW,
      PERMISSIONS.TICKET_VIEW_ALL,
    ],
    'either-or — conversation.view(_all) or ticket.view(_all), checked by canViewInboxAtAll'
  ),
  'lib/server/functions/inbox.ts::fetchInboxCountsFn': DYNAMIC_PERMISSION(
    [
      PERMISSIONS.CONVERSATION_VIEW,
      PERMISSIONS.CONVERSATION_VIEW_ALL,
      PERMISSIONS.TICKET_VIEW,
      PERMISSIONS.TICKET_VIEW_ALL,
    ],
    'either-or — conversation.view(_all) or ticket.view(_all), checked by canViewInboxAtAll'
  ),

  // Status page read API. The public snapshot needs only the read scope; the
  // admin shapes (services with segment ids, incidents with audit fields)
  // also need a status page permission. Both status page permissions are
  // write-verbed, so they are checked by hand after the read scope rather
  // than through a permission gate, which would demand write:feedback.
  'routes/api/v1/status/summary.ts::GET': SCOPED_READ(
    'read:feedback',
    [],
    'public status page snapshot: any teammate key holding read:feedback'
  ),
  // Shared handlers behind both /status/components (deprecated) and the
  // /status/services aliases — one gate each, two route surfaces.
  'routes/api/v1/status/-service-handlers.ts::listStatusComponentsHandler': SCOPED_READ(
    'read:feedback',
    STATUS_PAGE_READ,
    'status services with their segment ids'
  ),
  'routes/api/v1/status/-service-handlers.ts::getStatusComponentHandler': SCOPED_READ(
    'read:feedback',
    STATUS_PAGE_READ,
    'a status service with its segment ids'
  ),
  'routes/api/v1/status/incidents/index.ts::GET': SCOPED_READ(
    'read:feedback',
    STATUS_PAGE_READ,
    'incidents with their audit fields'
  ),
  'routes/api/v1/status/incidents/$incidentId.ts::GET': SCOPED_READ(
    'read:feedback',
    STATUS_PAGE_READ,
    'an incident with its audit fields'
  ),
  // Help center reads and the article vote by key (helpCenterApiAccess): any
  // key with read:article gets what is published to everyone; drafts, private
  // and gated content need help_center.manage.
  'routes/api/v1/help-center/articles/$articleId.feedback.ts::POST': DYNAMIC_PERMISSION(
    [PERMISSIONS.HELP_CENTER_MANAGE],
    'article rating: read:article for a public article, help_center.manage for any other'
  ),
  'routes/api/v1/help-center/articles/$articleId.ts::GET': DYNAMIC_PERMISSION(
    [PERMISSIONS.HELP_CENTER_MANAGE],
    'help article: read:article for a public article, help_center.manage for any other'
  ),
  'routes/api/v1/help-center/articles/index.ts::GET': DYNAMIC_PERMISSION(
    [PERMISSIONS.HELP_CENTER_MANAGE],
    'help article list: read:article lists public articles, help_center.manage lists all'
  ),
  'routes/api/v1/help-center/categories/$categoryId.ts::GET': DYNAMIC_PERMISSION(
    [PERMISSIONS.HELP_CENTER_MANAGE],
    'help category: read:article for a public category, help_center.manage for any other'
  ),
  'routes/api/v1/help-center/categories/index.ts::GET': DYNAMIC_PERMISSION(
    [PERMISSIONS.HELP_CENTER_MANAGE],
    'help category list: read:article lists public categories, help_center.manage lists all'
  ),

  // Advertised plan stickers, the same payload Plan & billing renders. Any
  // signed-in principal may read them so upgrade offers stay consistent;
  // checkout, invoices and usage stay behind BILLING_MANAGE.
  'lib/server/functions/billing.ts::fetchBillingCatalogueFn': END_USER(
    'advertised plan catalogue; null when cloud is off'
  ),

  // Current plan name and trial eligibility for upgrade prompts. Same audience
  // as the catalogue: the plan name already reaches every teammate through the
  // trial banner, and nothing else (references, dates, entitlements) is exposed.
  'lib/server/functions/billing.ts::fetchUpgradeContextFn': END_USER(
    'current plan + trial eligibility; null when cloud is off'
  ),

  // Cloud workspace ownership. The gate admits any authenticated principal and
  // the *handler* makes the access decision by comparing the caller's own
  // session address against the owner the control plane reports — there is no
  // catalogue permission for "is the owner", and an admin is deliberately not
  // enough. The control plane re-checks and answers `not_owner` regardless, so
  // this is defence in depth rather than the only bar.
  'lib/server/functions/ownership.ts::getCloudOwnerEmailFn': END_USER(
    'reads the owner address the ownership panel shows every teammate; null when cloud billing is off'
  ),
  'lib/server/functions/ownership.ts::transferWorkspaceOwnershipFn': END_USER(
    'refuses unless the caller own session address equals the current owner'
  ),
  'lib/server/functions/ownership.ts::leaveCloudWorkspaceFn': END_USER(
    'acts only on the caller own membership, and refuses the owner outright'
  ),
  // Cloud-workspace wipe: reachable self-hosted too, where the fn no-ops
  // without a control plane. The gate is identity, not role: only the owner
  // address may wipe, and the control plane re-checks when configured.
  'lib/server/functions/workspace-wipe.ts::previewWorkspaceDeletionFn': END_USER(
    'requires a verified workspace owner before reading the deletion preview'
  ),
  'lib/server/functions/workspace-wipe.ts::wipeCloudWorkspaceFn': END_USER(
    'refuses unless the caller own session address equals the current owner; the control plane re-checks'
  ),

  // Best-effort product-analytics beacon. Unauthenticated callers are not
  // refused, they are ignored: the body is size-capped and schema-parsed, the
  // emit happens only inside a successful `requireAuth()`, and every path
  // answers 204 so a missing session cannot be probed through this route.
  'routes/api/plg-events.ts::handlePlgEvent': END_USER(
    'attributes an event to the caller own session; without one nothing is recorded'
  ),
}

// ---------------------------------------------------------------------------
// Inline role checks — keyed by inlineKey(file, surface, callee)
// ---------------------------------------------------------------------------

const NOT_A_GATE = (why: string): Classification => ({ intent: 'NOT_A_GATE', why })

export const INLINE_CLASSIFICATIONS: Record<string, Classification> = {
  'lib/server/functions/personal-api-keys.ts::fetchMyApiKeysFn::isTeamMember': {
    intent: 'SECONDARY_GATE',
    roleBar: 'team',
    why: 'personal API keys are for team members only; a portal user is refused',
  },
  'lib/server/functions/cli-login.ts::previewCliLoginFn::isTeamMember': {
    intent: 'SECONDARY_GATE',
    roleBar: 'team',
    why: 'Only teammates can review a pending CLI login.',
  },
  'lib/server/functions/cli-login.ts::approveCliLoginFn::isTeamMember': {
    intent: 'SECONDARY_GATE',
    roleBar: 'team',
    why: 'Only teammates can approve a personal key for the CLI.',
  },
  'lib/server/functions/personal-api-keys.ts::createMyApiKeyFn::isTeamMember': {
    intent: 'SECONDARY_GATE',
    roleBar: 'team',
    why: 'personal API keys are for team members only; a portal user is refused',
  },
  'lib/server/functions/personal-api-keys.ts::renameMyApiKeyFn::isTeamMember': {
    intent: 'SECONDARY_GATE',
    roleBar: 'team',
    why: 'personal API keys are for team members only; a portal user is refused',
  },
  'lib/server/functions/personal-api-keys.ts::rotateMyApiKeyFn::isTeamMember': {
    intent: 'SECONDARY_GATE',
    roleBar: 'team',
    why: 'personal API keys are for team members only; a portal user is refused',
  },
  'lib/server/functions/personal-api-keys.ts::revokeMyApiKeyFn::isTeamMember': {
    intent: 'SECONDARY_GATE',
    roleBar: 'team',
    why: 'personal API keys are for team members only; a portal user is refused',
  },
  'lib/server/functions/plan-notice.ts::getPlanNotice::isTeamMember': {
    intent: 'SECONDARY_GATE',
    roleBar: 'team',
    why: 'the plan strip is for teammates only; a portal user is refused',
  },
  'lib/server/functions/plan-limits.ts::getPlanLimitsNoticeFn::isTeamMember': {
    intent: 'SECONDARY_GATE',
    roleBar: 'team',
    why: 'the plan limits banner is for teammates only; a portal user is refused',
  },
  // Real access decisions the requireAuth/withApiKeyAuth scan does NOT cover —
  // surfaced precisely because a stray change here would widen access silently.
  'routes/api/chat/stream.ts::GET::isTeamMember': {
    intent: 'SECONDARY_GATE',
    roleBar: 'team',
    resolvesTo: PERMISSIONS.CONVERSATION_VIEW,
    why: 'SSE stream: the inbox and presence scopes are team-only; the conversation scope is gated by assertConversationVisible',
  },
  'routes/api/chat/stream.ts::loadInboxScope::isTeamMember': {
    intent: 'SECONDARY_GATE',
    roleBar: 'team',
    resolvesTo: PERMISSIONS.CONVERSATION_VIEW,
    why: 'SSE inbox scope reload: re-asks the connect-time team gate, and closes the stream of a principal who has left the team',
  },
  'lib/server/functions/portal-permissions.ts::getMyPortalPermissionsFn::isTeamMember': {
    intent: 'SECONDARY_GATE',
    roleBar: 'team',
    why: 'permission echo for portal UI affordances: non-team callers fail open to an empty permission list rather than an error',
  },
  'lib/server/functions/onboarding.ts::saveWorkspaceAndGoalFn::isAdmin': {
    intent: 'SECONDARY_GATE',
    roleBar: 'admin',
    why: 'onboarding bootstrap: the first authenticated user provisions as admin; once the workspace step is done, completing setup requires an existing admin',
  },
  'lib/server/functions/onboarding.ts::ensureOnboardingHomeReadyFn::isAdmin': {
    intent: 'SECONDARY_GATE',
    roleBar: 'admin',
    why: 'home launch-plan stamp: only an admin can mark workspace details and starting point as seen',
  },
  'lib/server/functions/data-runs.ts::listImportRunsFn::isAdmin': {
    intent: 'SECONDARY_GATE',
    roleBar: 'admin',
    why: 'import history: admins only, as the REST import-run reads are; settings.manage alone admits the page, not the history',
  },

  // Behavior refinements sitting behind an already-present entry gate.
  'lib/server/functions/admin.ts::checkOnboardingState::isAdmin': NOT_A_GATE(
    'race-safe first-user promotion — not an access check'
  ),
  'routes/api/widget/identify.ts::POST::isTeamMember': NOT_A_GATE(
    'skips overwriting a teammate dashboard profile from the host-app JWT; identify still mints a widget-scoped customer session'
  ),
  'lib/server/functions/bootstrap.ts::getSessionAndRole::isTeamMember': NOT_A_GATE(
    'sends a teammate on a section host the primary admin address for a plain link; the presented role stays portal-tier'
  ),
  'lib/server/functions/widget-auth.ts::getWidgetSession::isTeamMember': NOT_A_GATE(
    'sets canPortalHandoff from the stored role; presented session role stays portal-tier'
  ),
  'lib/server/functions/conversation.ts::assertVisitorConversationAccess::isTeamMember': NOT_A_GATE(
    'team bypasses the portal-access check; entry is the bare requireAuth on each caller'
  ),
  'lib/server/functions/conversation.ts::runSendConversationMessage::isTeamMember': NOT_A_GATE(
    'team skips the per-visitor send-rate throttle'
  ),
  'lib/server/functions/conversation.ts::runGetMyConversation::isTeamMember': NOT_A_GATE(
    'non-team callers gated behind portal access; team reads from the admin inbox'
  ),
  'lib/server/functions/conversation.ts::runGetMyConversations::isTeamMember': NOT_A_GATE(
    'non-team callers gated behind portal access; team reads from the admin inbox'
  ),
  'lib/server/functions/conversation.ts::runListConversationMessages::isTeamMember': NOT_A_GATE(
    'internal notes are agent-only; visitors never see them'
  ),
  'lib/server/functions/conversation.ts::runGetMessengerUnread::isTeamMember': NOT_A_GATE(
    'non-team callers gated behind portal access; team reads from the admin inbox'
  ),
  'lib/server/functions/conversation.ts::exportConversationTranscriptFn::isTeamMember': {
    intent: 'SECONDARY_GATE',
    roleBar: 'team',
    resolvesTo: PERMISSIONS.CONVERSATION_VIEW,
    why: 'transcript export carries internal notes; team-only on top of the CONVERSATION_VIEW permission gate',
  },
  'lib/server/functions/conversation-files.ts::listConversationFilesFn::isTeamMember': {
    intent: 'SECONDARY_GATE',
    roleBar: 'team',
    resolvesTo: PERMISSIONS.CONVERSATION_VIEW,
    why: 'the Files sidebar lists attachments off internal notes too; team-only on top of the CONVERSATION_VIEW permission gate (the conversation-target branch only — the ticket-target branch gates on TICKET_VIEW + assertTicketVisible, mirroring getTicketActivityFn)',
  },
  'lib/server/functions/embeds.ts::scopeTicketEmbed::isTeamMember': NOT_A_GATE(
    'getEmbedPreviewFn already gates on portal access; team resolves a ticket embed only when its ticket filter admits the ticket (teammate read path), non-team callers resolve only their own customer ticket via the requester arm of loadAccessibleTicketOr404'
  ),
  'lib/server/functions/tickets.ts::exportTicketTranscriptFn::isTeamMember': {
    intent: 'SECONDARY_GATE',
    roleBar: 'team',
    resolvesTo: PERMISSIONS.TICKET_VIEW,
    why: 'transcript export carries internal notes; team-only on top of the TICKET_VIEW permission gate',
  },
  'lib/server/functions/link-preview.ts::unfurlLinkFn::isTeamMember': NOT_A_GATE(
    'team bypasses the portal-access check; entry is the bare requireAuth'
  ),
  'lib/server/functions/portal.ts::resolvePublicRoadmapQuery::isTeamMember': NOT_A_GATE(
    'shared by fetchPublicRoadmapPosts and fetchPublicRoadmapColumns: team may narrow by segment; non-team callers get the public result shape'
  ),
  'routes/api/v1/principals/$principalId.ts::fetchTeamMemberWithUser::isTeamMember': NOT_A_GATE(
    'route is already key-gated (member.view/manage); this returns 404 for non-team principals'
  ),

  'lib/server/functions/contact-email.ts::confirmEmailChangeFn::isTeamMember': NOT_A_GATE(
    'decides whether the confirmed address changes a control-plane seat — a teammate is a seat, an end-user is not; the address was already written above it'
  ),
}
