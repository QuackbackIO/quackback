/**
 * Role and principal-type definitions plus the predicates that distinguish a
 * teammate from an end-user.
 *
 * Single source of truth, shared between client and server, so these checks are
 * never re-inlined (e.g. `['admin', 'member'].includes(role)`) across the
 * codebase. Keep this module dependency-free and client-safe.
 *
 * The product runs two kinds of actor on one principal: teammates who operate
 * the workspace (role 'admin' or 'member') and end-users who use the portal
 * (role 'user'). `type` further separates an identified human ('user') from an
 * anonymous visitor ('anonymous'), a machine ('service'), and Cloud support
 * ('support') — a signed-in admin that is not a customer human. The two axes
 * share one row, so "is this a teammate?" and "is this an end-user?" must be
 * answered the same way everywhere.
 */

/** Teammate/end-user tier carried on a principal. */
export type Role = 'admin' | 'member' | 'user'

/** What kind of actor a principal is. */
export type PrincipalType = 'user' | 'anonymous' | 'service' | 'support'

/** Session audience. Only 'dashboard' may satisfy team/permission gates. */
export type SessionScope = 'dashboard' | 'widget' | 'portal'

/**
 * Request header the portal sets when it mints an anonymous session, so the
 * session is tagged for the portal rather than the widget. Absent means widget.
 */
export const SESSION_AUDIENCE_HEADER = 'x-quackback-session-audience'

/** Normalize a stored scope; unmarked values are dashboard. */
export function toSessionScope(value: unknown): SessionScope {
  return value === 'widget' || value === 'portal' ? value : 'dashboard'
}

/** Widget Bearers cannot mutate the signed-in account. Portal and dashboard may. */
export function assertNotWidgetScope(scope: SessionScope): void {
  if (scope === 'widget') {
    throw new Error('Access denied: Widget sessions cannot update this account')
  }
}

/** Team roles only apply to dashboard sessions; every other audience is portal-tier. */
export function sessionRole(role: Role, scope: SessionScope): Role {
  return scope === 'dashboard' ? role : 'user'
}

/** Role privilege order, low to high. Used to compare/escalate roles. */
export const ROLE_RANK: Record<Role, number> = { user: 0, member: 1, admin: 2 }

/** True when role `a` is at least as privileged as role `b`. */
export function roleAtLeast(a: Role, b: Role): boolean {
  return ROLE_RANK[a] >= ROLE_RANK[b]
}

/** True for a teammate tier ('admin' or 'member'), i.e. not a portal end-user. */
export function isTeamMember(role: string | null | undefined): boolean {
  return role === 'admin' || role === 'member'
}

/**
 * True for a principal that can own work: a current teammate (a person or
 * Cloud support on the admin or member tier). A removed teammate (now a
 * portal user), an API key and the AI agent are not. An owner that fails this
 * reads as no owner for current work and is never newly assigned; the stored
 * owner stays for history.
 */
export function isEligibleOwner(
  p: { type: string | null | undefined; role: string | null | undefined } | null | undefined
): boolean {
  return !!p && (p.type === 'user' || p.type === 'support') && isTeamMember(p.role)
}

/** True for the 'admin' tier. */
export function isAdmin(role: string | null | undefined): boolean {
  return role === 'admin'
}

/** True for the end-user (portal) tier. The role half of the People axis. */
export function isEndUser(role: string | null | undefined): boolean {
  return role === 'user'
}

/** True for an identified customer human (not anonymous, machine, or Cloud support). */
export function isIdentifiedHuman(type: string | null | undefined): boolean {
  return type === 'user'
}
