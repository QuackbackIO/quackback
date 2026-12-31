/**
 * API-key capability scopes — the single vocabulary shared by the MCP server,
 * the public REST API, and the key-creation UI.
 *
 * A key's authority is its owner's permission set INTERSECTED with the key's
 * stored scopes (the personal-access-token model). Keys created before scope
 * selection existed retain their original grants. Personal-only scopes such
 * as billing always require a separate, explicit grant.
 *
 * Pure data and pure functions only — no server-side imports — so client
 * bundles (the key-creation UI) can consume the vocabulary directly.
 */
import {
  PERMISSION_CATALOGUE,
  PERMISSIONS,
  type PermissionKey,
  type PermissionCategory,
} from '@/lib/shared/permissions'

export const API_KEY_SCOPES = [
  'read:feedback',
  'write:feedback',
  'write:changelog',
  'read:article',
  'write:article',
  'read:chat',
  'write:chat',
  'read:settings',
  'write:settings',
] as const

// No personal-only scope is implied by the default selection, legacy keys, a
// workspace role or OAuth/MCP. Each must be explicitly delegated by a person.
export const PERSONAL_KEY_SCOPES = [
  ...API_KEY_SCOPES,
  'read:billing',
  'write:billing',
  'read:access',
  'write:access',
  'read:exports',
  'write:exports',
  'read:account',
  'write:account',
] as const
export const ACCESS_WRITE_PERMISSIONS = [
  PERMISSIONS.MEMBER_MANAGE,
  PERMISSIONS.ROLE_MANAGE,
  PERMISSIONS.API_KEY_MANAGE,
  PERMISSIONS.TEAM_MANAGE,
  PERMISSIONS.AUTH_MANAGE,
] as const
export const ACCESS_READ_PERMISSIONS = [
  PERMISSIONS.MEMBER_VIEW,
  PERMISSIONS.AUDIT_VIEW,
  ...ACCESS_WRITE_PERMISSIONS,
] as const
export function accessGrantLevel(permissions: Iterable<string>) {
  const held = new Set(permissions)
  // These permissions also have privileged actions (e.g. connecting a provider
  // or changing board access) requiring explicit, personal write:access.
  return [
    PERMISSIONS.SETTINGS_MANAGE,
    PERMISSIONS.BOARD_MANAGE,
    PERMISSIONS.SETTINGS_CUSTOM_DOMAIN,
    PERMISSIONS.AI_CUSTOMER_MANAGE,
    PERMISSIONS.AI_TEAMMATE_MANAGE,
    PERMISSIONS.INTEGRATION_MANAGE,
    PERMISSIONS.CHANNEL_ACCOUNT_MANAGE,
    ...ACCESS_WRITE_PERMISSIONS,
  ].some((p) => held.has(p))
    ? 'readWrite'
    : ACCESS_READ_PERMISSIONS.some((p) => held.has(p))
      ? 'read'
      : null
}
export function isPersonalScope(scope: string) {
  return (
    PERSONAL_KEY_SCOPES.some((candidate) => candidate === scope) &&
    !API_KEY_SCOPES.some((candidate) => candidate === scope)
  )
}
export type SharedKeyScope = (typeof API_KEY_SCOPES)[number]
export type ApiKeyScope = (typeof PERSONAL_KEY_SCOPES)[number]

/**
 * The minimal set for basic use, published as RFC 9728 `scopes_supported`.
 * The 401 challenge asks for more (`MCP_CHALLENGE_SCOPES`).
 */
export const MCP_FIRST_CONNECT_SCOPES = [
  'read:feedback',
  'read:article',
  'read:chat',
  'read:settings',
] as const satisfies readonly ApiKeyScope[]

/**
 * What the 401 challenge asks a client to request: every capability. MCP
 * clients treat the challenge `scope` as authoritative, and many never act on
 * a later step-up, so a connection that should be able to write has to ask for
 * writes on its first authorize. The person narrows the grant on the consent
 * page. `offline_access` stays out, as the MCP spec asks.
 */
export const MCP_CHALLENGE_SCOPES = API_KEY_SCOPES

/** Identity + refresh + the full capability catalogue — AS allow-list. */
export const MCP_AS_SCOPES = [
  'openid',
  'profile',
  'email',
  'offline_access',
  ...API_KEY_SCOPES,
] as const

/** Shared empty-selection message (zod schema, key service, creation dialog). */
export const EMPTY_SCOPES_MESSAGE = 'Select at least one scope'

export type AccessDomainId = 'feedback' | 'changelog' | 'article' | 'chat' | 'settings'
export type DomainAccessKind = 'read_write' | 'write_only'
export type DomainAccessLevel = 'off' | 'read' | 'read_write' | 'write'
export type DomainAccessChip = 'read' | 'read_write' | 'write'
export type DomainAccessLevels = Record<AccessDomainId, DomainAccessLevel>

export interface AccessDomain {
  domain: AccessDomainId
  label: string
  description: string
  kind: DomainAccessKind
  readScope: ApiKeyScope | null
  writeScope: ApiKeyScope
}

/**
 * Picker rows. Feedback / Help Center / Conversations are read-or-read-write;
 * changelog is write-only (its reads already ride `read:feedback`).
 */
export const ACCESS_DOMAINS: readonly AccessDomain[] = [
  {
    domain: 'feedback',
    label: 'Feedback',
    description: 'Posts, comments, boards, and roadmaps',
    kind: 'read_write',
    readScope: 'read:feedback',
    writeScope: 'write:feedback',
  },
  {
    domain: 'changelog',
    label: 'Changelog',
    description: 'Changelog entries and releases',
    kind: 'write_only',
    readScope: null,
    writeScope: 'write:changelog',
  },
  {
    domain: 'article',
    label: 'Help Center',
    description: 'Categories and articles',
    kind: 'read_write',
    readScope: 'read:article',
    writeScope: 'write:article',
  },
  {
    domain: 'chat',
    label: 'Conversations',
    description: 'Support inbox conversations and messages',
    kind: 'read_write',
    readScope: 'read:chat',
    writeScope: 'write:chat',
  },
  {
    domain: 'settings',
    label: 'Settings',
    description: 'Branding, Messenger, modules, office hours, and webhooks',
    kind: 'read_write',
    readScope: 'read:settings',
    writeScope: 'write:settings',
  },
]

function emptyDomainAccessLevels(): DomainAccessLevels {
  return { feedback: 'off', changelog: 'off', article: 'off', chat: 'off', settings: 'off' }
}

/** The write sibling of a read scope, when that write exists in the vocabulary. */
function writeSiblingOfRead(scope: string): ApiKeyScope | null {
  if (!scope.startsWith('read:')) return null
  const write = `write:${scope.slice(5)}`
  return PERSONAL_KEY_SCOPES.includes(write as ApiKeyScope) ? (write as ApiKeyScope) : null
}

/**
 * Issue-time expansion: holding `write:X` also stores `read:X` when that read
 * exists. `write:changelog` has no sibling read — changelog reads ride
 * `read:feedback` and are not implied.
 */
export function expandWriteGrants(scopes: Iterable<string>): ApiKeyScope[] {
  const held = new Set(scopes)
  for (const scope of [...held]) {
    if (!scope.startsWith('write:')) continue
    const read = `read:${scope.slice(6)}`
    if (PERSONAL_KEY_SCOPES.includes(read as ApiKeyScope)) held.add(read)
  }
  return PERSONAL_KEY_SCOPES.filter((scope) => held.has(scope))
}

/** Map stored / requested scopes onto picker levels. Write implies read in-UI. */
export function domainAccessLevels(scopes: Iterable<string>): DomainAccessLevels {
  const held = new Set(scopes)
  const levels = emptyDomainAccessLevels()
  for (const domain of ACCESS_DOMAINS) {
    if (domain.kind === 'write_only') {
      levels[domain.domain] = held.has(domain.writeScope) ? 'write' : 'off'
      continue
    }
    if (held.has(domain.writeScope)) levels[domain.domain] = 'read_write'
    else if (domain.readScope && held.has(domain.readScope)) levels[domain.domain] = 'read'
  }
  return levels
}

/** Inverse of `domainAccessLevels` — `read_write` stores both halves. */
export function scopesFromDomainLevels(levels: DomainAccessLevels): SharedKeyScope[] {
  const scopes: string[] = []
  for (const domain of ACCESS_DOMAINS) {
    const level = levels[domain.domain]
    if (level === 'read' && domain.readScope) scopes.push(domain.readScope)
    if (level === 'read_write') {
      if (domain.readScope) scopes.push(domain.readScope)
      scopes.push(domain.writeScope)
    }
    if (level === 'write') scopes.push(domain.writeScope)
  }
  return API_KEY_SCOPES.filter((scope) => scopes.includes(scope))
}

/**
 * Chip click: selected chip again → off; Read while Read-and-write → downgrade;
 * otherwise select the clicked level.
 */
export function toggleDomainLevel(
  current: DomainAccessLevel,
  chip: DomainAccessChip
): DomainAccessLevel {
  if (chip === current) return 'off'
  return chip
}

// Acting on a message as its author requires both explicit grants. A write
// grant for the inbox alone does not cover the key owner's messages.
export function includesAuthoredMessageAccess(scopes: readonly ApiKeyScope[]) {
  return scopes.includes('write:chat') && scopes.includes('write:account')
}

/** One-line list summary. Null scopes = pre-scope-selection key. */
export function summarizeDomainAccess(
  scopes: readonly ApiKeyScope[] | null | undefined,
  settingsSummary?: (level: DomainAccessLevel) => string
): string {
  if (scopes == null) return 'Legacy key (standard scopes only)'
  if (scopes.length === 0) return 'No API scopes'
  const levels = domainAccessLevels(scopes)
  const allOn = ACCESS_DOMAINS.every((domain) =>
    domain.kind === 'write_only'
      ? levels[domain.domain] === 'write'
      : levels[domain.domain] === 'read_write'
  )
  if (allOn && !scopes.some(isPersonalScope)) return 'All standard scopes'
  const parts: string[] = []
  for (const domain of ACCESS_DOMAINS) {
    const level = levels[domain.domain]
    if (domain.domain === 'settings' && level !== 'off' && settingsSummary) {
      parts.push(settingsSummary(level))
      continue
    }
    if (level === 'read') parts.push(`${domain.label} (read)`)
    else if (level === 'read_write') parts.push(`${domain.label} (read and write)`)
    else if (level === 'write') parts.push(`${domain.label} (write)`)
  }
  if (scopes.includes('write:account')) parts.push('My profile and notifications (read and write)')
  else if (scopes.includes('read:account')) parts.push('My profile and notifications (read)')
  if (scopes.includes('write:billing')) parts.push('Plan & billing (read and write)')
  else if (scopes.includes('read:billing')) parts.push('Plan & billing (read)')
  if (scopes.includes('write:access')) parts.push('Members, roles and API keys (read and write)')
  else if (scopes.includes('read:access')) parts.push('Members, roles and API keys (read)')
  if (scopes.includes('write:exports')) parts.push('Export workspace data (read and write)')
  else if (scopes.includes('read:exports')) parts.push('Export workspace data (read)')
  const summary = parts.join(', ')
  return includesAuthoredMessageAccess(scopes)
    ? summary + '. This key can edit or delete messages sent by its owner.'
    : summary
}

/**
 * Permission-to-scope mapping, one row per catalogue category.
 *
 * The REST API gates on catalogue permissions while MCP gates on scopes; this
 * table joins the two vocabularies. Feedback is the base domain: directory and
 * workspace families (people, members, segments, integrations, ...) ride the
 * feedback scopes because they exist on the REST surface as feedback
 * integration plumbing. Webhooks are the exception (see scopeForPermission):
 * a webhook can carry any domain's events, so managing one is settings work.
 * Changelog READS ride `read:feedback` — there is no read:changelog scope,
 * matching the MCP search / get_details convention.
 * Support (tickets) shares the chat scopes with conversations. AI rides the
 * feedback scopes like the other workspace-config families: its keys gate
 * assistant configuration, not conversation access. Status page
 * rides the feedback scopes too — `/api/v1/status/*` (Status Product Spec
 * §10) has no dedicated REST scope of its own, same rationale as changelog.
 */
const CATEGORY_SCOPES: Record<PermissionCategory, { read: ApiKeyScope; write: ApiKeyScope }> = {
  workspace: { read: 'read:feedback', write: 'write:feedback' },
  members: { read: 'read:feedback', write: 'write:feedback' },
  people: { read: 'read:feedback', write: 'write:feedback' },
  company: { read: 'read:feedback', write: 'write:feedback' },
  audience: { read: 'read:feedback', write: 'write:feedback' },
  feedback: { read: 'read:feedback', write: 'write:feedback' },
  changelog: { read: 'read:feedback', write: 'write:changelog' },
  help_center: { read: 'read:article', write: 'write:article' },
  survey: { read: 'read:feedback', write: 'write:feedback' },
  conversation: { read: 'read:chat', write: 'write:chat' },
  analytics: { read: 'read:feedback', write: 'write:feedback' },
  integration: { read: 'read:feedback', write: 'write:feedback' },
  support: { read: 'read:chat', write: 'write:chat' },
  ai: { read: 'read:feedback', write: 'write:feedback' },
  status_page: { read: 'read:feedback', write: 'write:feedback' },
}

const CATEGORY_BY_KEY = new Map<PermissionKey, PermissionCategory>(
  PERMISSION_CATALOGUE.map((e) => [e.key, e.category])
)

/** Verbs that read data without mutating it (`post.export` produces a download). */
const READ_VERBS = new Set(['view', 'view_private', 'view_all', 'view_draft', 'export'])

/**
 * The read scope for a permission category — the capability an app/API key needs
 * to RECEIVE data in that category (an event subscription is a read). Events
 * declare a PermissionCategory and derive their required scope through here, so
 * events, permissions, and API-key scopes all resolve through the same
 * CATEGORY_SCOPES source of truth rather than a parallel vocabulary.
 */
export function readScopeForCategory(category: PermissionCategory): ApiKeyScope {
  return CATEGORY_SCOPES[category].read
}

/**
 * The teammate permissions that let someone see a category's data, any one of
 * which suffices. The person-side twin of `readScopeForCategory`: a webhook
 * subscription is a read of every event it receives, so subscribing needs the
 * event's read scope on the key AND one of these on the person (empty = any
 * teammate, for data the portal already shows publicly).
 */
const CATEGORY_VIEW_PERMISSIONS: Record<PermissionCategory, readonly PermissionKey[]> = {
  workspace: [PERMISSIONS.SETTINGS_MANAGE],
  members: [PERMISSIONS.MEMBER_VIEW],
  people: [PERMISSIONS.PEOPLE_VIEW],
  company: [PERMISSIONS.COMPANY_VIEW],
  audience: [PERMISSIONS.SEGMENT_VIEW],
  feedback: [PERMISSIONS.POST_VIEW_PRIVATE],
  // Published changelog entries are public.
  changelog: [],
  help_center: [PERMISSIONS.HELP_CENTER_MANAGE],
  survey: [PERMISSIONS.SURVEY_VIEW],
  conversation: [PERMISSIONS.CONVERSATION_VIEW, PERMISSIONS.CONVERSATION_VIEW_ALL],
  analytics: [PERMISSIONS.ANALYTICS_VIEW],
  integration: [PERMISSIONS.INTEGRATION_VIEW],
  support: [PERMISSIONS.TICKET_VIEW, PERMISSIONS.TICKET_VIEW_ALL],
  ai: [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE],
  status_page: [PERMISSIONS.STATUS_PAGE_PUBLISH, PERMISSIONS.STATUS_PAGE_MANAGE],
}

export function viewPermissionsForCategory(category: PermissionCategory): readonly PermissionKey[] {
  return CATEGORY_VIEW_PERMISSIONS[category]
}

export function scopeForPermission(permission: PermissionKey): ApiKeyScope {
  if (permission === PERMISSIONS.BILLING_MANAGE) return 'write:billing'
  if (ACCESS_WRITE_PERMISSIONS.some((p) => p === permission)) return 'write:access'
  if (permission === PERMISSIONS.AUDIT_VIEW) return 'read:access'
  if (
    permission === PERMISSIONS.SETTINGS_MANAGE ||
    permission === PERMISSIONS.SETTINGS_BRANDING ||
    permission === PERMISSIONS.SETTINGS_CUSTOM_DOMAIN ||
    permission === PERMISSIONS.OFFICE_HOURS_MANAGE ||
    // A webhook subscription can carry any domain's events (chat and tickets
    // included), so managing one is workspace configuration, not feedback
    // work. Each event's own read scope is checked when it is subscribed.
    permission === PERMISSIONS.WEBHOOK_MANAGE
  )
    return 'write:settings'
  if (permission === PERMISSIONS.WEBHOOK_VIEW) return 'read:settings'
  // Every catalogue key has a category; fall back to the base write scope so an
  // unmapped permission fails toward requiring MORE authority, never less.
  const category = CATEGORY_BY_KEY.get(permission) ?? 'feedback'
  const verb = permission.split('.')[1] ?? ''
  const domain = CATEGORY_SCOPES[category]
  return READ_VERBS.has(verb) ? domain.read : domain.write
}

/**
 * Parse the stored `api_keys.scopes` column into the key's effective scope set.
 *
 * - NULL, or an empty stored array → `null`: a legacy key with all shared scopes
 *   (created before scope selection existed). Personal scopes still require consent.
 * - A non-empty array → the vocabulary entries it contains. Entries outside the
 *   vocabulary (internal capability scopes such as `internal:tier-limits`)
 *   grant nothing on the general API, so a purely internal key resolves to `[]`
 *   — scoped, with no general-API authority. Malformed JSON also fails closed
 *   to `[]`.
 */
export function parseApiKeyScopes(raw: string | null): ApiKeyScope[] | null {
  if (raw === null) return null
  const parsed = parseScopesJson(raw)
  if (parsed === null) return []
  if (parsed.length === 0) return null
  const held = new Set(parsed)
  return PERSONAL_KEY_SCOPES.filter((scope) => held.has(scope))
}

/**
 * Parse the raw stored scopes JSON to its array entries; malformed or
 * non-array input fails closed to null. Shared by parseApiKeyScopes and the
 * key service's internal scope check (which keeps its own non-vocabulary +
 * fail-closed semantics for internal capability scopes).
 */
export function parseScopesJson(raw: string): unknown[] | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

/** The shared vocabulary entries used for MCP consent and step-up requests. */
export function orderScopes(scopes: Iterable<string>): SharedKeyScope[] {
  const held = new Set(scopes)
  return API_KEY_SCOPES.filter((s) => held.has(s))
}

/**
 * Whether a key's scope set (legacy keys hold only the shared scopes) holds a
 * scope. Same-domain write includes read (`write:feedback` satisfies
 * `read:feedback`). `write:changelog` does not imply `read:feedback` — there
 * is no `read:changelog`. Read never implies write.
 */
export function hasApiScope(scopes: readonly string[] | null | undefined, scope: string): boolean {
  if (scopes == null) return API_KEY_SCOPES.some((candidate) => candidate === scope)
  if (scopes.includes(scope)) return true
  const write = writeSiblingOfRead(scope)
  return write != null && scopes.includes(write)
}

/**
 * Only scopes shared with MCP may travel to its tools. A legacy key retains
 * all its original scopes. Explicit personal-only grants stay REST-only.
 */
export function effectiveScopes(
  stored: readonly ApiKeyScope[] | null | undefined
): SharedKeyScope[] {
  return stored == null
    ? [...API_KEY_SCOPES]
    : stored.filter((scope): scope is SharedKeyScope =>
        API_KEY_SCOPES.includes(scope as SharedKeyScope)
      )
}

/** Filter a permission set to the permissions whose mapped scope is held. */
export function permissionsWithinScopes(
  permissions: ReadonlySet<PermissionKey>,
  scopes: ReadonlySet<ApiKeyScope>
): Set<PermissionKey> {
  const held = [...scopes]
  return new Set([...permissions].filter((p) => hasApiScope(held, scopeForPermission(p))))
}
