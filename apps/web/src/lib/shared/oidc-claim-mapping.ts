/**
 * THE claim-mapping reader. One provider row in, the meaning of its claims out,
 * read by production sign-in and by the admin connection test alike.
 *
 * It replaces `attribute_mapping`, which despite its name only ever mapped a
 * claim to a ROLE. Adding a second column for profile fields and a third for
 * user attributes would have left three overlapping mapping concepts on one
 * table, two of them misleadingly named — the same drift this area keeps
 * producing. So there is one column with named sections instead:
 *
 *   profile     which claim holds the account id, the email, the display name,
 *               the username and the avatar
 *   role        the former attribute_mapping, unchanged in behaviour
 *   attributes  claim to user-attribute copying
 *
 * Every accessor here tolerates a null, malformed, or partially-filled column.
 * A hand-edited row or a shape written by a newer version must degrade to "not
 * configured" and let the standard OIDC claims carry the sign-in, because the
 * alternative is throwing inside the auth callback.
 */

import { isValidTypeId } from '@quackback/ids'
import type { IdentityMapping } from './sso-claim-binder'
import { isPlainRecord as isRecord } from './record'
import type {
  ClaimRoleMapping,
  ClaimRoleRule,
  IdentityProviderClaimMapping,
  IdentitySource,
  ProfileField,
  SourceSnapshot,
  SourceUnavailableReason,
} from './db-types'

export type {
  ClaimRoleMapping,
  ClaimRoleRule,
  IdentityProviderClaimMapping,
  IdentitySource,
  ProfileField,
  SourceSnapshot,
  SourceUnavailableReason,
}

/** Every profile field a claim can be bound to. */
export const PROFILE_FIELDS = [
  'id',
  'email',
  'name',
  'username',
  'image',
] as const satisfies readonly ProfileField[]

/** The claim each profile field reads when none is mapped. Unmapped, the
 *  username reads `preferred_username`, then `nickname`. */
export const OIDC_PROFILE_DEFAULTS = {
  id: 'sub',
  email: 'email',
  name: 'name',
  username: 'preferred_username',
  image: 'picture',
} as const satisfies Record<ProfileField, string>

export function isProfileField(value: unknown): value is ProfileField {
  return (PROFILE_FIELDS as readonly unknown[]).includes(value)
}

/** Where identity may be read from, in the order the resolver tries them. */
export const IDENTITY_SOURCES = ['idToken', 'userinfo', 'accessTokenJwt'] as const

/**
 * The id token first because it is the only source the provider signed, then
 * userinfo. The access token is deliberately absent: it is audience-scoped and
 * its subject may legitimately differ, so reading identity from it is opt-in.
 */
export const DEFAULT_IDENTITY_SOURCES: IdentitySource[] = ['idToken', 'userinfo']

const KNOWN_ROLES: readonly string[] = ['admin', 'member', 'user']

/** Segments that would walk onto or rewrite a prototype rather than a claim. */
const UNSAFE_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype'])

export function claimPathIsUnsafe(path: string): boolean {
  return path.split('.').some((segment) => UNSAFE_SEGMENTS.has(segment))
}

/** A claim path is usable only if it has non-whitespace content. */
function usablePath(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function readSources(value: unknown): IdentitySource[] | undefined {
  if (!Array.isArray(value)) return undefined
  const kept = value.filter((s): s is IdentitySource =>
    (IDENTITY_SOURCES as readonly unknown[]).includes(s)
  )
  return kept.length > 0 ? kept : undefined
}

function readProfile(value: unknown): IdentityProviderClaimMapping['profile'] {
  if (!isRecord(value)) return undefined
  const claims: Partial<Record<ProfileField, string>> = {}
  const rawClaims = isRecord(value.claims) ? value.claims : {}
  for (const field of PROFILE_FIELDS) {
    const path = usablePath(rawClaims[field])
    if (path) claims[field] = path
  }
  const profile: NonNullable<IdentityProviderClaimMapping['profile']> = {}
  const sources = readSources(value.sources)
  if (sources) profile.sources = sources
  if (Object.keys(claims).length > 0) profile.claims = claims
  // Strictly `true`. A truthy string from a hand-edited row must not enable
  // one-way placeholder minting.
  if (value.allowMissingEmail === true) profile.allowMissingEmail = true
  // Strictly `true` as well: sync overwrites profile fields on every sign-in.
  if (value.syncOnSignIn === true) profile.syncOnSignIn = true
  return Object.keys(profile).length > 0 ? profile : undefined
}

/** Whether a value names a workspace role by id. Existence is checked at use. */
export function isRoleRuleRoleId(value: unknown): value is string {
  return typeof value === 'string' && isValidTypeId(value, 'role')
}

/**
 * One stored rule, or undefined when it cannot be read. A custom role rides
 * the member tier only. A rule whose `roleId` is malformed or sits on another
 * tier is dropped whole, the same as a rule with an unknown tier: the admin
 * chose a specific role, and granting the bare tier instead would hand out a
 * bundle nobody picked (the member preset may well exceed the custom role).
 * A well-formed id that names a deleted role is not detectable here; sign-in
 * resolves that one.
 */
export function readRoleRule(value: unknown): ClaimRoleRule | undefined {
  if (!isRecord(value) || typeof value.whenContains !== 'string') return undefined
  if (!KNOWN_ROLES.includes(value.role as string)) return undefined
  const role = value.role as ClaimRoleRule['role']
  if (value.roleId == null) return { whenContains: value.whenContains, role }
  if (role !== 'member' || !isRoleRuleRoleId(value.roleId)) return undefined
  return { whenContains: value.whenContains, role, roleId: value.roleId }
}

function readRole(value: unknown): ClaimRoleMapping | undefined {
  if (!isRecord(value)) return undefined
  const claimPath = usablePath(value.claimPath)
  // Rules cannot be evaluated without a path. A half-configured mapping that
  // silently matches nothing is worse than no mapping, because the admin sees
  // configuration and gets default-role behaviour.
  if (!claimPath) return undefined
  const rules = Array.isArray(value.rules)
    ? value.rules.flatMap((r) => {
        const rule = readRoleRule(r)
        return rule ? [rule] : []
      })
    : []
  const role: ClaimRoleMapping = { claimPath, rules }
  if (value.syncOnEverySignIn === true) role.syncOnEverySignIn = true
  return role
}

function readAttributes(value: unknown): IdentityProviderClaimMapping['attributes'] {
  if (!isRecord(value)) return undefined
  const map = Array.isArray(value.map)
    ? value.map.flatMap((entry) => {
        if (!isRecord(entry)) return []
        const claimPath = usablePath(entry.claimPath)
        const attributeKey = usablePath(entry.attributeKey)
        return claimPath && attributeKey ? [{ claimPath, attributeKey }] : []
      })
    : []
  const attributes: NonNullable<IdentityProviderClaimMapping['attributes']> = {}
  if (map.length > 0) attributes.map = map
  if (value.overrideExisting === true) attributes.overrideExisting = true
  if (value.syncOnSignIn === true) attributes.syncOnSignIn = true
  return Object.keys(attributes).length > 0 ? attributes : undefined
}

/** Normalise the stored column into a shape the rest of the code can trust. */
export function claimMappingFor(stored: unknown): IdentityProviderClaimMapping {
  if (!isRecord(stored)) return {}
  const mapping: IdentityProviderClaimMapping = {}
  const profile = readProfile(stored.profile)
  if (profile) mapping.profile = profile
  const role = readRole(stored.role)
  if (role) mapping.role = role
  const attributes = readAttributes(stored.attributes)
  if (attributes) mapping.attributes = attributes
  return mapping
}

/** The claim path bound to a profile field, or undefined to use the standard one. */
export function profileClaimFor(stored: unknown, field: ProfileField): string | undefined {
  return claimMappingFor(stored).profile?.claims?.[field]
}

/** The role section, or undefined when the workspace has not configured one. */
export function roleMappingFor(stored: unknown): ClaimRoleMapping | undefined {
  return claimMappingFor(stored).role
}

/** Whether this provider may mint placeholder addresses. Off unless set. */
export function allowsMissingEmail(stored: unknown): boolean {
  return claimMappingFor(stored).profile?.allowMissingEmail === true
}

/** Whether sign-in refreshes the name and avatar from this provider. Off unless set. */
export function profileSyncEnabled(stored: unknown): boolean {
  return claimMappingFor(stored).profile?.syncOnSignIn === true
}

/** The sources to try, in order, for this provider. */
export function identitySourcesFor(stored: unknown): IdentitySource[] {
  return claimMappingFor(stored).profile?.sources ?? DEFAULT_IDENTITY_SOURCES
}

/** The binder's mapping, plus the username claim that only name synthesis reads. */
export type ProviderIdentityMapping = IdentityMapping & {
  sources: IdentitySource[]
  usernameClaim?: string
}

/**
 * String-only identity mapping shared by production sign-in, the SSO test and
 * the admin preview. An absent path means the standard claim.
 */
export function identityMappingFor(stored: unknown): ProviderIdentityMapping {
  const mapping: ProviderIdentityMapping = { sources: identitySourcesFor(stored) }
  const claims = claimMappingFor(stored).profile?.claims ?? {}
  if (claims.id) mapping.idClaim = claims.id
  if (claims.email) mapping.emailClaim = claims.email
  if (claims.name) mapping.nameClaim = claims.name
  if (claims.username) mapping.usernameClaim = claims.username
  if (claims.image) mapping.imageClaim = claims.image
  return mapping
}

/**
 * Resolve a claim path. An exact key match is tried first so namespaced claims
 * like `https://acme.com/email`, whose dots are not separators, still work.
 */
export function getClaimByPath(claims: Record<string, unknown>, path: string): unknown {
  if (Object.hasOwn(claims, path)) return claims[path]
  if (claimPathIsUnsafe(path)) return undefined
  let current: unknown = claims
  for (const segment of path.split('.')) {
    if (current === null || typeof current !== 'object') return undefined
    if (!Object.hasOwn(current, segment)) return undefined
    current = (current as Record<string, unknown>)[segment]
  }
  return current
}

/**
 * Whether a boolean-ish claim says yes.
 *
 * Affirmative is literal `true` or the exact (case-insensitive) string
 * `"true"`, and nothing else. Accepting `"true"` keeps the SAML-to-OIDC bridges
 * that stringify their booleans working; refusing `1`, `"yes"` and friends
 * stops this drifting back into plain truthiness, where the string `"false"`
 * once marked an unverified address as verified.
 *
 * One implementation, because both readers of `email_verified` have to agree:
 * identity resolution decides whether an address can be trusted, and profile
 * mapping decides what gets written to the account.
 */
export function isAffirmativeClaim(value: unknown): boolean {
  return value === true || (typeof value === 'string' && value.toLowerCase() === 'true')
}

/**
 * Whether a boolean-ish claim says no, as opposed to saying nothing.
 *
 * Negative is literal `false` or the exact (case-insensitive) string
 * `"false"`. An absent claim is neither affirmative nor negative: many
 * providers never send `email_verified`, and silence is not a statement.
 */
export function isNegativeClaim(value: unknown): boolean {
  return value === false || (typeof value === 'string' && value.toLowerCase() === 'false')
}
