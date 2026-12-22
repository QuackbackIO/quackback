/**
 * Central policy types.
 *
 * Every policy module exposes two complementary functions per resource:
 *   - canX(actor, resource): Decision      — single-row authorization
 *   - xFilter(actor): SQL predicate         — list-query authorization
 *
 * Decisions are an explicit discriminated union so the deny case
 * always carries a machine-readable reason for logging and UI hints.
 */
import type { PrincipalId, SegmentId } from '@quackback/ids'
import type { Role, PrincipalType } from '@/lib/shared/roles'
import type { PermissionKey } from '@/lib/shared/permissions'

export type { Role, PrincipalType }

export interface Actor {
  principalId: PrincipalId | null
  role: Role | null
  /** `'anonymous'` for unsigned portal sessions; never collapse to `'user'`. */
  principalType: PrincipalType
  /** Segment memberships resolved once per request and threaded through policy. */
  segmentIds: ReadonlySet<SegmentId>
  /**
   * Resolved permission set (the role's preset bundle in v1; assignment-derived
   * later), consumed via `can(actor, permission)` in policy/authorize.ts.
   *
   * Optional: real request actors set it (policyActorFromAuth), while the policy
   * layer's inline Actor fixtures may omit it. `can` falls back to resolving from
   * the actor's role when it is absent, which in v1 (permissions are a pure
   * function of role) is equivalent.
   */
  permissions?: ReadonlySet<PermissionKey>
  /**
   * The teammate whose row scope a service actor inherits. Set for personal
   * API keys (REST and MCP), which act as their creator: the list filters and
   * per-item checks treat the actor as that teammate, while writes stay
   * attributed to the key's own principal. Absent on workspace keys, the AI
   * agent and workflows, which stay workspace-wide.
   */
  scopePrincipalId?: PrincipalId
  /** Effective REST scopes for cross-resource checks. Absent for non-key actors. */
  apiKeyScopes?: readonly string[] | null
  /** Server-resolved authority for a customer's own test ideas, never team authority. */
  testFeedback?: {
    ownerPrincipalId: PrincipalId
    /** The owner is still a teammate; an orphaned test customer can do nothing. */
    active: boolean
    /** Delegated from the owner's private-post access: every board, for its own ideas. */
    canView: boolean
    /** Delegated submit on any board it can view, past the anonymous ceiling. */
    canSubmit: boolean
  }
}

/**
 * Options a write takes when it runs as a system effect of a write the caller
 * already checked. `systemCascade` skips the per-item visibility check and
 * keeps the actor as author: the tracker cascade and reply-all, the read-state
 * delegations of a checked ticket to its pair, and one macro run after its
 * start check. Never take it from request input; the guard test names every
 * caller that may set it.
 */
export interface SystemCascadeOptions {
  systemCascade?: boolean
}

export type Decision = { allowed: true } | { allowed: false; reason: string }

export function allowDecision(): Decision {
  return { allowed: true }
}

export function denyDecision(reason: string): Decision {
  return { allowed: false, reason }
}

/**
 * Whether the actor is a team member (admin or member). Use this for
 * resource-level "team sees more" decisions inside handlers — distinct
 * from `requireAuth({ roles })` which gates route entry.
 *
 * Centralized here so the rule lives in exactly one place: a future
 * change to who counts as "team" (e.g. adding a 'moderator' role)
 * only touches this function plus its callers via typecheck.
 */
export function isTeamActor(actor: Actor): boolean {
  return actor.role === 'admin' || actor.role === 'member'
}

/**
 * A service actor with no teammate behind it (a workspace key, the AI agent, a
 * workflow). These are workspace-wide in the row filters; a personal API key
 * carries `scopePrincipalId` and is filtered as its creator instead.
 */
export function isUnscopedService(actor: Actor): boolean {
  return actor.principalType === 'service' && !actor.scopePrincipalId
}

/**
 * The principal whose row scope an actor's lists follow: the creator of a
 * personal API key, otherwise the actor itself.
 */
export function rowScopePrincipalId(actor: Actor): PrincipalId | null {
  return actor.scopePrincipalId ?? actor.principalId ?? null
}

/** Anonymous actor — used by public portal pages and unsigned widget requests. */
export const ANONYMOUS_ACTOR: Actor = {
  principalId: null,
  role: null,
  principalType: 'anonymous',
  segmentIds: new Set(),
  permissions: new Set(),
}
