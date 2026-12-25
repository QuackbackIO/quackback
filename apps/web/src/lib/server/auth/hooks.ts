/**
 * Better-Auth `hooks.before` / `hooks.after` middleware composition.
 *
 * Per-surface enforcement (admin vs portal) can't live at the
 * provider-registration layer because Better-Auth's provider list is
 * global to the auth instance, so we split the policy across three
 * layers, all of which must agree to keep team and portal scopes
 * isolated:
 *   - **Layer A** (auth/index.ts): boot-time registration filter. A
 *     provider is registered iff at least one surface has it enabled.
 *   - **Layer B** (this file, hooks.before): pre-session gate for
 *     endpoints where the email is in `ctx.body` (password, magic-link,
 *     email-OTP). Looks up the calling user's role and consults
 *     `isAuthMethodAllowed`. Throws a redirect on block.
 *   - **Layer C** (this file, hooks.after): post-session compensating
 *     cleanup for OAuth callbacks where the email isn't known until
 *     after the upstream token exchange. setSessionCookie has already
 *     run; on policy reject we delete the session row, clear the
 *     cookie, and redirect.
 */

import { APIError, createAuthMiddleware } from 'better-auth/api'
import { getJwtToken } from 'better-auth/plugins'
import type { PrincipalId, RoleId, UserId } from '@quackback/ids'
import type { SsoRoleMatch } from '@/lib/shared/resolve-sso-role'
import { SYSTEM_ROLES } from '@/lib/shared/permissions'
import { toSessionScope, type Role } from '@/lib/shared/roles'
import { TEST_CUSTOMER_SESSION_PREFIX } from '@/lib/shared/test-customer'
import {
  findProviderForDomainEmail,
  isRegisteredOidcProvider,
  type ProviderWithDomains,
} from './provider-ids'
import { AUTH_BLOCK_MESSAGES } from './redirect-errors'
import { handleRefreshGraceHeal } from './refresh-grace'
import { isTwoFactorPendingSession, TWO_FACTOR_PENDING_ALLOWLIST } from './two-factor-pending'
import { captureCountryFromHeaders } from './country-capture'
import { handleDetectedLocaleCapture } from './locale-capture'
import { getRequestHeaders } from '@tanstack/react-start/server'
import { getClientIp } from '@/lib/server/domains/api/rate-limit'
import {
  checkCredentialSignInRateLimit,
  checkMagicLinkSendRateLimit,
  type SignInRateLimiter,
} from './signin-rate-limit'
import { checkAnonMintRateLimit } from './widget-rate-limit'
import {
  isOidcCallbackPath,
  LEGACY_OIDC_CALLBACK_PATH,
  oidcCallbackProviderId,
} from './oidc-callback-path'
import { formatSignInDevice, forgetDevice, isDeviceUnseen } from './signin-device-tracker'
import {
  deviceCookieAttributes,
  deviceCookieName,
  mintDeviceId,
  readDeviceCookie,
  signDeviceCookie,
} from './signin-device-cookie'
import { getBaseUrl } from '@/lib/server/config'
import { isSyntheticAnonEmail } from '@/lib/shared/anonymous-email'
import { isSafeCallbackUrl } from '@/lib/shared/routing'
import { readSsoClaims, readSsoClaimsWithProvenance, type ClaimRead } from './read-sso-claims'
import { applyClaimAttributesAfter } from './apply-claim-attributes'
import type { ResolvedProfile } from './resolved-claims-stash'
import { isNegativeClaim, profileSyncEnabled } from '@/lib/shared/oidc-claim-mapping'
import { forgetRequestIdentity } from './request-session'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'auth-hooks' })

/**
 * Provider id resolved from the Better-Auth endpoint template + ctx.
 * 'magic-link' covers magic-link send/verify and email-OTP send/verify
 * — they're the same email-bearing method per the spec.
 */
export type AuthProviderId =
  | 'credential' // email + password
  | 'magic-link' // magic-link or email-OTP
  | 'sso' // genericOAuth provider id 'sso'
  | string // social ('google'|'github'|...) or other generic OAuth

/**
 * Map a Better-Auth `ctx.path` template to the conceptual provider id
 * the policy table operates on. Returns `null` for paths that aren't
 * sign-in flows (sign-out, session reads, JWT, MCP OAuth, etc.).
 *
 * Path templates verified against installed Better-Auth 1.6.16 source:
 *   - /sign-in/email                            -> credential
 *   - /sign-in/magic-link                       -> magic-link (send)
 *   - /magic-link/verify                        -> magic-link (verify)
 *   - /email-otp/send-verification-otp          -> magic-link (OTP rides on magic-link)
 *   - /sign-in/email-otp                        -> magic-link (verify)
 *   - /sign-in/social                           -> ctx.body.provider (built-in social)
 *   - /callback/:id                             -> ctx.params.id
 *   - /sign-in/oauth2                           -> ctx.body.providerId (generic OAuth)
 *   - /oauth2/callback/:providerId              -> ctx.params.providerId (incl 'sso')
 */
export function inferProvider(ctx: {
  path?: string
  params?: Record<string, unknown>
  body?: Record<string, unknown>
}): AuthProviderId | null {
  const p = ctx.path
  if (!p) return null
  switch (p) {
    case '/sign-in/email':
    case '/sign-up/email':
      // Sign-up rides the same provider id as sign-in: the policy is
      // identical (verified-domain emails are blocked from password
      // sign-up, just like password sign-in).
      return 'credential'
    case '/sign-in/magic-link':
    case '/magic-link/verify':
    case '/email-otp/send-verification-otp':
    case '/sign-in/email-otp':
      return 'magic-link'
    case '/sign-in/anonymous':
      // The widget's lazy anonymous-session mint. Carries no email, so it's
      // rate-limited per-IP by handleSignInPreCheck, not selectSignInRateLimiter.
      return 'anonymous'
    case '/sign-in/social': {
      const v = ctx.body?.provider
      return typeof v === 'string' ? v : null
    }
    case '/callback/:id': {
      const v = ctx.params?.id
      return typeof v === 'string' ? v : null
    }
    case '/sign-in/oauth2': {
      const v = ctx.body?.providerId
      return typeof v === 'string' ? v : null
    }
    case '/oauth2/callback/:providerId': {
      const v = ctx.params?.providerId
      return typeof v === 'string' ? v : null
    }
    default:
      return null
  }
}

/**
 * Path templates whose endpoints create a session via setSessionCookie
 * AND whose actor identity isn't known until after the upstream
 * round-trip — i.e. the paths Layer B can't gate. Layer C fires here
 * post-session and revokes if the resulting principal/provider fails
 * the policy.
 *
 * `/sign-in/social` is included because the library can create a session
 * there directly, from an ID token in the body, without going through
 * `/callback/:id`. That form is refused in `hooks.before`
 * ({@link handleIdTokenBodyGate}); this entry keeps Layer C behind it.
 */
export const SESSION_CREATING_CALLBACK_PATHS = new Set<string>([
  '/callback/:id',
  '/oauth2/callback/:providerId',
  '/sign-in/social',
])

/**
 * Paths where the email isn't in `ctx.body` — Layer B can't gate them
 * because there's no caller identity yet. Layer A (registration filter)
 * and Layer C (compensating cleanup) cover them instead.
 */
const NO_EMAIL_BEFORE_PATHS = new Set<string>([
  '/sign-in/social',
  '/callback/:id',
  '/sign-in/oauth2',
  '/oauth2/callback/:providerId',
])

/** Paths that start a sign-in with a provider, before any upstream redirect. */
const OIDC_START_PATHS = new Set<string>(['/sign-in/social', '/sign-in/oauth2'])

/**
 * Refuse the start of a sign-in with an identity provider that is set up but
 * not registered right now. The auth instance registers its providers when it
 * is built and is rebuilt only when `auth_config_version` moves, while single
 * sign-on can stop on the clock (a plan limits grace ending) with nothing
 * written. Asking per request keeps the start in step with the sign-in methods
 * the forms show.
 */
async function refuseUnregisteredOidcStart(
  provider: string,
  ctx: { redirect: (url: string) => Error }
): Promise<void> {
  const { getConfiguredOidcProviderIds, isSsoLive } = await import('./registered-providers')
  if (!(await getConfiguredOidcProviderIds()).has(provider)) return
  if (await isSsoLive()) return
  throw ctx.redirect('/?auth=signin&error=oauth_method_not_allowed')
}

/**
 * Email-bearing paths that bring a NEW account into existence when no user
 * holds the address yet — the ones `openSignup` is about.
 *
 * `/sign-in/email` is deliberately absent: a password sign-in against an
 * address with no account simply fails, so gating it would turn a wrong
 * password into an account-existence oracle.
 *
 * `/magic-link/verify` is absent for a different reason: it carries its email
 * inside the consumed token rather than in the body, so there is nothing here
 * to gate on. Its send side is listed, and the creation itself is covered by
 * the `user.create.before` backstop in `auth/index.ts`.
 */
const ACCOUNT_CREATING_EMAIL_PATHS = new Set<string>([
  '/sign-up/email',
  '/sign-in/magic-link',
  '/email-otp/send-verification-otp',
  '/sign-in/email-otp',
])

/**
 * Layer B — pre-session per-endpoint gate.
 *
 * Runs for paths where the email is in `ctx.body` (password,
 * magic-link send/verify-by-token, email-OTP send/verify). Looks up
 * the calling user's role and consults `isAuthMethodAllowed`. Throws
 * a redirect on block — the throw is honoured by Better-Auth's
 * middleware machinery and converted into the response.
 *
 * OAuth callback paths (where email isn't yet known) are NOT gated
 * here — their enforcement happens in Layer A (registration filter)
 * and Layer C (compensating cleanup in hooks.after).
 */
/**
 * Pick the rate-limiter for the inferred provider. SSO / OAuth
 * providers aren't rate-limited here — Layer A registration plus
 * IdP-side throttling do the work, and they don't carry an email in
 * the request body.
 */
function selectSignInRateLimiter(provider: AuthProviderId): SignInRateLimiter | null {
  if (provider === 'credential' || provider === 'password') return checkCredentialSignInRateLimit
  if (provider === 'magic-link' || provider === 'email') return checkMagicLinkSendRateLimit
  return null
}

/**
 * Body of the Layer B pre-session gate, exported separately from the
 * Better-Auth middleware wrapper so it can be unit-tested without
 * spinning up the full auth instance. `hooksBefore` is just a thin
 * createAuthMiddleware around this.
 */
export async function handleSignInPreCheck(ctx: {
  path?: string
  params?: Record<string, unknown>
  body?: Record<string, unknown>
  redirect: (url: string) => Error
}): Promise<void> {
  const provider = inferProvider(ctx as Parameters<typeof inferProvider>[0])
  if (!provider) return

  if (process.env.AUTH_HOOKS_DEBUG === '1') {
    log.debug({ path: ctx.path, provider }, 'sign-in pre-check')
  }

  if (OIDC_START_PATHS.has(ctx.path ?? '')) await refuseUnregisteredOidcStart(provider, ctx)
  if (NO_EMAIL_BEFORE_PATHS.has(ctx.path ?? '')) return

  // The anonymous mint carries no email, so it can't ride the per-email
  // limiters below — bound it per-IP here instead. Without this, the widget's
  // open mint endpoint is an unmetered way to flood the session table.
  if (provider === 'anonymous') {
    const mintIp = getClientIp(getRequestHeaders())
    const mintResult = await checkAnonMintRateLimit(mintIp).catch((error) => {
      log.error({ err: error }, 'anon-mint rate-limit check threw; failing open')
      return { allowed: true as const }
    })
    if (!mintResult.allowed) {
      throw new APIError(
        'TOO_MANY_REQUESTS',
        { code: 'rate_limited', message: AUTH_BLOCK_MESSAGES.rate_limited },
        mintResult.retryAfter ? { 'Retry-After': String(mintResult.retryAfter) } : undefined
      )
    }
    return
  }

  const body = ctx.body as { email?: unknown } | undefined
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : null
  if (!email) return

  // The reserved placeholder domain is never a real address: it backs the
  // synthetic ones minted for principals that have no email. Refuse it at
  // every email-bearing entry point so a placeholder cannot be pre-registered
  // by whoever derives it — provider-scoped placeholders are computed from
  // public subjects, and a squatter would permanently block the real identity
  // from linking while being unable to verify the address either, since the
  // transport refuses to deliver there.
  //
  // Checked before the workspace load and the rate limiter: it is the cheapest
  // possible rejection and it keeps the reserved domain out of the rate-limit
  // keyspace.
  if (isSyntheticAnonEmail(email)) {
    throw ctx.redirect('/?auth=signin&error=reserved_email_domain')
  }

  // Rate-limit before any DB load. Generic redirect on block so the
  // response doesn't leak which dimension hit the cap. Sequential
  // with the workspace fetch so a DB hiccup can't mask a 429 with a 500.
  const headers = getRequestHeaders()
  const ip = getClientIp(headers)
  const rateLimiter = selectSignInRateLimiter(provider)
  const rateLimitResult: Awaited<ReturnType<SignInRateLimiter>> = rateLimiter
    ? await rateLimiter(ip, email).catch((error) => {
        log.error({ err: error }, 'rate-limit check threw; failing open')
        return { allowed: true }
      })
    : { allowed: true }
  if (!rateLimitResult.allowed) {
    try {
      const { recordAuditEvent } = await import('@/lib/server/audit/log')
      await recordAuditEvent({
        event: 'auth.signin.rate_limited',
        outcome: 'failure',
        actor: { email },
        headers,
        metadata: { retryAfter: rateLimitResult.retryAfter, provider },
      })
    } catch (auditErr) {
      log.error({ err: auditErr }, 'rate-limit audit emit failed')
    }
    // 429 JSON instead of a 302 redirect: sign-in submits are XHR, and
    // the redirect-then-detect pattern depends on `response.redirected`
    // being set by the browser fetch. That's reliable in modern browsers
    // but added one indirection between the server's intent ("rate limited")
    // and the message the form displays ("Invalid email or password"
    // fallback when something in that chain misfires). A direct 429 with
    // `{ code, message }` is what Better-Auth's auth client surfaces as
    // `result.error.message`, which the form already renders verbatim.
    throw new APIError(
      'TOO_MANY_REQUESTS',
      { code: 'rate_limited', message: AUTH_BLOCK_MESSAGES.rate_limited },
      rateLimitResult.retryAfter ? { 'Retry-After': String(rateLimitResult.retryAfter) } : undefined
    )
  }

  const { getWorkspaceSettings } = await import('@/lib/server/domains/settings/settings.service')
  const workspace = await getWorkspaceSettings()

  const { isHardBound, isAuthMethodAllowed } = await import('./auth-restrictions')

  // Look up the principal early — `isAuthMethodAllowed` below needs the
  // role to pick the right per-audience method gate. Brand-new sign-ups
  // (no user row yet) get role='user' so the per-domain branch still
  // gates them via email lookup — `isHardBound` does not depend on
  // role anymore.
  const { db, user: userTable, principal: principalTable, eq } = await import('@/lib/server/db')
  type UserId = `user_${string}`
  const userRow = await db.query.user.findFirst({
    where: eq(userTable.email, email),
    columns: { id: true },
  })
  const principalRow = userRow
    ? await db.query.principal.findFirst({
        where: eq(principalTable.userId, userRow.id as UserId),
        columns: { role: true },
      })
    : null
  const role = (principalRow?.role ?? 'user') as Role

  // Load the provider registry once: both the owning-provider resolution
  // for hard-binding and the per-method gate consult it. `registeredOidcIds`
  // lets `isHardBound` fail open (scoped to the owning provider) on
  // tier-downgrade / missing-secret states so admins aren't self-locked-out.
  const { listIdentityProviders } =
    await import('@/lib/server/domains/settings/identity-providers.service')
  const { getRegisteredOidcProviderIds } = await import('./registered-providers')
  const providers = await listIdentityProviders()
  const registeredOidcIds = await getRegisteredOidcProviderIds(providers)

  // Hard-binding: refuses password / magic-link / email-OTP for
  // emails at a verified-domain row marked enforced (per-domain).
  // The verified-domain branch fires before user lookup matters —
  // inbox control at the verified domain shouldn't bypass the IdP's
  // attestations even for brand-new sign-ups.
  if (isHardBound(provider, email, providers, registeredOidcIds)) {
    throw ctx.redirect('/?auth=signin&callbackUrl=/admin&error=verified_domain_requires_sso')
  }

  // The sign-in methods, for every address, account or not. Whether a method
  // is on is a fact about the workspace, so refusing it here tells a caller
  // nothing about which addresses hold accounts. It used to run only for an
  // address with an account, which left "Password" off still creating
  // password accounts at `/sign-up/email`, and "Email magic link" off still
  // letting a new address redeem a code. Before `openSignup`, so a method that
  // is off is the answer whatever the address.
  const methodResult = await isAuthMethodAllowed(provider, role, registeredOidcIds, workspace)
  if (!methodResult.allowed) {
    const isTeamRole = role === 'admin' || role === 'member'
    const errorCode = methodResult.error ?? 'auth_method_blocked'
    // Team roles land on the unified login with a `/admin` callback (the
    // break-glass form); the error rides as a second param via `&` — a
    // second `?` would silently drop it. Portal roles keep the plain
    // `/?auth=signin&error=` shape. All paths go directly to `/?auth=signin`
    // so the auth client's detectAuthBlockRedirect can match on the
    // error code regardless of the redirect chain.
    throw ctx.redirect(
      isTeamRole
        ? `/?auth=signin&callbackUrl=/admin&error=${errorCode}`
        : `/?auth=signin&error=${errorCode}`
    )
  }

  // `openSignup`, enforced. Only for the paths that would CREATE an account and
  // only when no user holds the address — the same exemption the policy itself
  // opens with, checked here so the common case costs no extra query.
  //
  // Sits after hard-binding and the method toggles, which are the stronger
  // statements about the same attempt and should be the ones reported.
  //
  // This redirect IS distinguishable per address: an address that holds an
  // account, or that a pending invitation names, gets the endpoint's normal
  // answer instead. It is bounded rather than closed, because it sits behind
  // the magic-link limiter above — 3 per (ip, address) per 15 minutes and 20
  // per IP — which is spent before the question is asked, so probing costs the
  // same budget as sending. `/api/auth/portal-signin` is the same question
  // asked without a limiter in front of it, which is why that route answers
  // identically either way and mails the refusal instead.
  //
  // The PORTAL door, because nothing here names an audience and the creation
  // does. There is no account here, so there is no role to read; the four gated paths are each reachable from the portal
  // dialog and the team login alike, and the one body field that would hint —
  // `callbackURL` — is sent by none of this app's callers of them and is chosen
  // by whoever is asking, so honouring it would let a caller pick which of the
  // workspace's two answers to be judged by. What settles it is what the
  // request would produce: `user.create.after` writes `role: 'user'` for every
  // new account without consulting anything, so this creates a portal account
  // or nothing. Team membership arrives by invitation or the bootstrap claim,
  // and the policy exempts both.
  if (!userRow && ACCOUNT_CREATING_EMAIL_PATHS.has(ctx.path ?? '')) {
    const { isAccountCreationAllowed, SIGNUP_NOT_ALLOWED } = await import('./signup-policy')
    if (!(await isAccountCreationAllowed(email, 'portal'))) {
      throw ctx.redirect(`/?auth=signin&error=${SIGNUP_NOT_ALLOWED}`)
    }
  }
}

/** Paths whose body may carry an ID token in place of the redirect flow. */
const ID_TOKEN_BODY_PATHS = new Set<string>(['/sign-in/social', '/link-social'])

/**
 * Provider sign-in and linking go through the redirect flow only.
 *
 * The library also accepts an ID token posted straight to these endpoints and
 * signs in, or links, from it. Nothing in this app uses that form: every
 * provider sign-in starts with a redirect and completes on the provider's
 * callback, which is where this app's sign-in rules run. A body carrying an
 * ID token is answered the way the library answers a provider that does not
 * take one, for every provider, before the library reads it.
 */
export function handleIdTokenBodyGate(ctx: {
  path?: string
  body?: Record<string, unknown>
}): void {
  if (!ID_TOKEN_BODY_PATHS.has(ctx.path ?? '')) return
  const idToken = ctx.body?.idToken
  if (idToken === undefined || idToken === null) return
  throw new APIError('NOT_FOUND', {
    code: 'ID_TOKEN_NOT_SUPPORTED',
    message: 'Sign in with this provider through the sign-in page.',
  })
}

/**
 * The "Email magic link" method at `/magic-link/verify`, for the links it
 * governs.
 *
 * `requestEmailSignin` refuses to send while the method is off, but a link
 * mailed while it was on would otherwise stay redeemable for its lifetime. Only
 * links a person asked for by typing their address are refused here
 * (`isEmailSigninToken`): invitations, portal invites, the workspace claim and
 * recovery-code break-glass redeem through the same endpoint, are grants the
 * workspace made, and work whatever the method says. Same predicate as the
 * send side, so links that stand in while single sign-on is paused still
 * verify.
 */
export async function handleMagicLinkVerifyGate(ctx: {
  path?: string
  query?: Record<string, unknown>
  redirect: (url: string) => Error
}): Promise<void> {
  if (ctx.path !== '/magic-link/verify') return
  const { isEmailSigninToken } = await import('./magic-link-mint')
  if (!isEmailSigninToken(ctx.query?.token)) return
  const { isAuthMethodAllowed } = await import('./auth-restrictions')
  const { getRegisteredOidcProviderIds } = await import('./registered-providers')
  const result = await isAuthMethodAllowed(
    'magic-link',
    'user',
    await getRegisteredOidcProviderIds()
  )
  if (!result.allowed) {
    throw ctx.redirect(`/?auth=signin&error=${result.error ?? 'magic_link_method_not_allowed'}`)
  }
}

/** The parts of the auth context the magic-link gates read and write through. */
type MagicLinkGateContext = {
  internalAdapter?: {
    findVerificationValue?: (
      identifier: string
    ) => Promise<{ value?: unknown; expiresAt?: unknown } | null>
    createUser?: (
      user: { email: string; emailVerified: boolean; name: string },
      source: { method: 'magic-link' }
    ) => Promise<unknown>
  }
}

/**
 * The address a magic-link token signs in and whether the link is still live,
 * read without consuming the link. Null when the row is gone or unreadable:
 * the endpoint reports those itself.
 */
async function magicLinkTokenEmail(
  ctx: { context?: MagicLinkGateContext },
  token: string
): Promise<{ email: string; live: boolean } | null> {
  const { magicLinkIdentifier } = await import('./magic-link-mint')
  const row = await ctx.context?.internalAdapter?.findVerificationValue?.(
    magicLinkIdentifier(token)
  )
  if (typeof row?.value !== 'string') return null
  try {
    const email = (JSON.parse(row.value) as { email?: unknown } | null)?.email
    if (typeof email !== 'string' || !email) return null
    // A row read back from a cache carries its expiry as a string.
    const expiresAt =
      row.expiresAt instanceof Date || typeof row.expiresAt === 'string'
        ? new Date(row.expiresAt).getTime()
        : Number.NaN
    return { email: email.trim().toLowerCase(), live: expiresAt > Date.now() }
  } catch {
    return null
  }
}

/**
 * "Require SSO" at `/magic-link/verify`.
 *
 * The send side refuses an address at a domain that requires SSO, but a link
 * can reach such an address another way: an invitation, or a link mailed
 * before the domain was set to require SSO. The address travels in the link's
 * verification row, so it is read from there and held to the same rule as
 * every other email path (`isHardBound`, with its owner-scoped fail-open). The
 * row is left in place and expires on its own.
 *
 * A refused link lands on the sign-in form with the link's destination
 * carried, so an invited person who signs in with their provider arrives at
 * the invitation they were sent.
 *
 * Recovery-code links pass (`isRecoveryToken`): they are the way in when the
 * provider is unavailable.
 *
 * A refused link still opens the account of an invited teammate who has none
 * ({@link openInvitedAccount}), so the provider has an account to sign in to.
 */
export async function handleMagicLinkVerifySsoGate(ctx: {
  path?: string
  query?: Record<string, unknown>
  context?: MagicLinkGateContext
  redirect: (url: string) => Error
}): Promise<void> {
  if (ctx.path !== '/magic-link/verify') return
  const token = ctx.query?.token
  if (typeof token !== 'string' || !token) return
  const { isRecoveryToken } = await import('./magic-link-mint')
  if (isRecoveryToken(token)) return

  const { loadSsoDomains } = await import('./sso-managed-email')
  const { providers, registered } = await loadSsoDomains()
  // No domain requires SSO: nothing to hold the address to, so skip the read.
  if (!providers.some((p) => p.domains.some((d) => d.enforced === true))) return

  const link = await magicLinkTokenEmail(ctx, token)
  if (!link) return
  const { isHardBound } = await import('./auth-restrictions')
  if (!isHardBound('magic-link', link.email, providers, registered)) return

  if (link.live) await openInvitedAccount(ctx, link.email)

  const params = new URLSearchParams({ auth: 'signin' })
  const destination = sameSitePath(ctx.query?.callbackURL)
  if (destination) params.set('callbackUrl', destination)
  params.set('error', 'verified_domain_requires_sso')
  throw ctx.redirect(`/?${params.toString()}`)
}

/**
 * The account of an invited teammate who has none, at a domain that requires
 * SSO.
 *
 * An invitation link opens the invitee's account when it signs them in. Here
 * the link is refused, and the domain's provider may be set not to create
 * accounts, which would leave the invitee with no way in. So the refused link
 * opens the account itself, with no session and nothing to sign in with: its
 * address is unverified and every email and password path is refused for it.
 * The domain's provider is the only way in. Its first sign-in vouches for the
 * account (`vouchForEnforcedAddress`) and the provider is linked to it.
 *
 * Only for a link that is still live, and an address that a pending team
 * invitation names. The account goes through the same creation path, with the
 * same checks, as one the link would have opened by signing in. A refusal or
 * failure there leaves the link refused as it would have been.
 */
async function openInvitedAccount(
  ctx: { context?: MagicLinkGateContext },
  email: string
): Promise<void> {
  const createUser = ctx.context?.internalAdapter?.createUser
  if (!createUser) return
  const { db, user, invitation, and, eq, gt, sql } = await import('@/lib/server/db')
  const existing = await db.query.user.findFirst({
    where: sql`lower(${user.email}) = ${email}`,
    columns: { id: true },
  })
  if (existing) return
  const invited = await db.query.invitation.findFirst({
    where: and(
      sql`lower(${invitation.email}) = ${email}`,
      eq(invitation.kind, 'team'),
      eq(invitation.status, 'pending'),
      gt(invitation.expiresAt, new Date())
    ),
    columns: { id: true, name: true },
  })
  if (!invited) return
  try {
    // Resolves to nothing when the creation checks refuse the account.
    const created = await createUser(
      { email, emailVerified: false, name: invited.name?.trim() ?? '' },
      { method: 'magic-link' }
    )
    if (created) {
      log.info({ invitation_id: invited.id }, 'opened account for invited teammate ahead of sso')
    }
  } catch (error) {
    log.warn({ err: error, invitation_id: invited.id }, 'could not open invited account')
  }
}

/**
 * The path a link's `callbackURL` names, when it is safe to carry onto the
 * sign-in form. The links this app mints carry an absolute URL, so only its
 * path, query and hash are kept and the host is dropped.
 */
function sameSitePath(callbackURL: unknown): string | null {
  if (typeof callbackURL !== 'string' || !callbackURL) return null
  if (isSafeCallbackUrl(callbackURL)) return callbackURL
  try {
    const url = new URL(callbackURL)
    const path = `${url.pathname}${url.search}${url.hash}`
    return isSafeCallbackUrl(path) ? path : null
  } catch {
    return null
  }
}

/** Better Auth HTTP paths a widget-scoped session may call. Everything else
 *  is denied so new BA endpoints stay closed by default. */
const WIDGET_AUTH_ALLOWLIST = new Set([
  '/get-session',
  '/sign-in/anonymous',
  '/one-time-token/generate',
  '/one-time-token/verify',
])

/**
 * Widget-allowlisted paths that turn the caller's session into another one. A
 * session pending two-factor enrolment must not reach them: a one-time token
 * redeems for an ordinary session.
 */
const SESSION_TRADING_PATHS = new Set(['/one-time-token/generate'])

type HeaderBag = { get(name: string): string | null }

/** The session cookie, under either name the library gives it. */
const SESSION_COOKIE_NAME = /^(?:__Secure-)?better-auth\.session_token$/

/** The stored session token in a credential value: the part before the signature. */
function rawToken(value: string): string {
  return value.includes('.') ? value.split('.')[0]! : value
}

/**
 * Every session token the request carries: the Bearer, and every cookie under
 * either session cookie name.
 *
 * All of them, not the one the library is expected to pick. Which it reads
 * depends on things this gate cannot see (a Bearer whose signature fails is
 * dropped for the cookie, and of two same-named cookies either may win), so a
 * gate that checks one credential can be shown a decoy while the library acts
 * on another.
 */
function sessionTokensFromAuthHeaders(headers: HeaderBag | undefined): string[] {
  if (!headers) return []
  const tokens = new Set<string>()
  const authHeader = headers.get('authorization') ?? headers.get('Authorization')
  if (authHeader && authHeader.slice(0, 7).toLowerCase() === 'bearer ') {
    const token = authHeader.slice(7).trim()
    if (token) {
      tokens.add(rawToken(token))
      // The bearer plugin percent-decodes a signed token carrying '%' before it
      // uses it, so the decoded spelling is checked too.
      if (token.includes('.') && token.includes('%')) {
        try {
          tokens.add(rawToken(decodeURIComponent(token)))
        } catch {
          /* not decodable: the plugin keeps it as sent, which is checked above */
        }
      }
    }
  }
  // Separate Cookie headers arrive joined with ", ".
  const cookie = headers.get('cookie') ?? ''
  for (const part of cookie.split(/[;,]/)) {
    const [name, ...rest] = part.trim().split('=')
    // `__Secure-` on https: missing it let a cookie session past every gate here.
    if (!SESSION_COOKIE_NAME.test(name?.trim() ?? '')) continue
    const raw = rest.join('=')
    if (!raw) continue
    let value = raw
    try {
      value = decodeURIComponent(raw)
    } catch {
      /* keep raw */
    }
    tokens.add(rawToken(value))
  }
  return [...tokens]
}

/**
 * Sessions that may only reach some Better Auth endpoints, checked for every
 * credential the request carries:
 *
 *  - widget-scoped sessions may only hit {@link WIDGET_AUTH_ALLOWLIST};
 *  - a session still pending two-factor enrolment may only finish it or sign
 *    out ({@link TWO_FACTOR_PENDING_ALLOWLIST}, `two-factor-pending.ts`).
 *
 * Portal and dashboard sessions still pass; missing sessions are left to the
 * endpoint's own auth middleware.
 *
 * A widget-allowlisted path that cannot trade the session for another passes
 * whatever the session is, so it returns before the lookup: `/get-session`
 * backs every authenticated request, and resolving the session here as well
 * would double its cost.
 */
export async function handleWidgetAccountMutationGate(ctx: {
  path?: string
  headers?: HeaderBag
  request?: { headers?: HeaderBag }
  context?: {
    internalAdapter?: {
      findSession?: (token: string) => Promise<unknown>
    }
  }
}): Promise<void> {
  const headers = ctx.headers ?? ctx.request?.headers
  const tokens = sessionTokensFromAuthHeaders(headers)
  if (tokens.some((token) => token.startsWith(TEST_CUSTOMER_SESSION_PREFIX))) {
    throw new APIError('FORBIDDEN', { message: 'A test session only works in the test widget' })
  }
  const widgetAllowed = WIDGET_AUTH_ALLOWLIST.has(ctx.path ?? '')
  // A fresh sign-in (any path `inferProvider` names) never acts on the session
  // the caller already holds, so a pending one does not stand in its way.
  const pendingAllowed =
    TWO_FACTOR_PENDING_ALLOWLIST.has(ctx.path ?? '') ||
    inferProvider(ctx as Parameters<typeof inferProvider>[0]) !== null
  if (widgetAllowed && !SESSION_TRADING_PATHS.has(ctx.path ?? '')) return
  // Every credential must pass: refused if any of them is a session this path
  // is closed to, whichever one the library ends up reading.
  for (const token of tokens) {
    const found = await ctx.context?.internalAdapter?.findSession?.(token)
    const session =
      typeof found === 'object' &&
      found !== null &&
      Object.prototype.hasOwnProperty.call(found, 'session')
        ? (found as { session?: { scope?: unknown } }).session
        : undefined
    if (!session) continue
    if (!pendingAllowed && isTwoFactorPendingSession(session)) {
      throw new APIError('FORBIDDEN', {
        code: 'two_factor_enrollment_required',
        message: 'Set up two-factor authentication to finish signing in.',
      })
    }
    if (widgetAllowed) continue
    if (toSessionScope(session.scope) !== 'widget') continue
    throw new APIError('FORBIDDEN', {
      message: 'Widget sessions cannot access this endpoint',
    })
  }
}

export const hooksBefore = createAuthMiddleware(async (ctx) => {
  // Disjoint path matchers: grace heal only touches /oauth2/token,
  // sign-in pre-check only touches sign-in/OTP paths. Widget-session
  // allowlist covers every Better Auth HTTP path.
  await handleRefreshGraceHeal(ctx)
  handleIdTokenBodyGate(ctx as Parameters<typeof handleIdTokenBodyGate>[0])
  await handleSignInPreCheck(ctx as Parameters<typeof handleSignInPreCheck>[0])
  await handleMagicLinkVerifyGate(ctx as Parameters<typeof handleMagicLinkVerifyGate>[0])
  await handleMagicLinkVerifySsoGate(ctx as Parameters<typeof handleMagicLinkVerifySsoGate>[0])
  await handleWidgetAccountMutationGate(ctx)
  // Provider sign-in asked for on a section host runs on the primary domain,
  // where its callback and state cookie live (section-sign-in.ts). Last, so
  // every gate above has already passed on it.
  if (ctx.path === '/sign-in/social' && ctx.request) {
    const { sectionSignInMove } = await import('./section-sign-in')
    const moved = await sectionSignInMove(ctx)
    if (moved) return ctx.json(moved)
  }
  // Linking a provider asked for on a section host runs on the primary domain
  // too, for the same reason (section-link.ts).
  if (ctx.path === '/link-social' && ctx.request) {
    const { sectionLinkMove } = await import('./section-link')
    const moved = await sectionLinkMove(ctx)
    if (moved) return ctx.json(moved)
  }
  // Signing out on one host ends the same sign-in on the workspace's other
  // hosts (section-session-family.ts). Before the library ends this session,
  // which is how the family is found.
  if (ctx.path === '/sign-out') {
    const { signOutHandoffFamily } = await import('./section-session-family')
    await signOutHandoffFamily(ctx)
  }
})

/**
 * OIDC callback post-processing — runs for any registered OIDC provider's
 * callback. Better Auth 1.7 delivers that on `/callback/:id` (`params.id`).
 * Hooks also accept the legacy `/oauth2/callback/:providerId` template.
 * The auth catch-all rewrites a pre-1.7 return onto `/callback/:id`
 * before Better Auth sees it.
 *
 * Two responsibilities:
 *
 * 1. **Bootstrap-only admin promotion.** Replaces the buggy
 *    `databaseHooks.account.create.after` block in auth/index.ts that
 *    upgraded *every* SSO sign-in to admin. The new behavior: only the
 *    first OIDC sign-in into a workspace with no existing admin claims
 *    admin. Wraps in a transaction with `pg_advisory_xact_lock` so
 *    concurrent first-sign-ins don't race the existing-admin
 *    check. Recovery-scoped — a healthy workspace post-onboarding
 *    always has an admin so this is a no-op.
 *
 * 2. **`lastSsoSignInAt` write.** Read by `setVerifiedDomainEnforcedFn`'s
 *    bootstrap guard to refuse turning per-domain enforcement on
 *    without a recent SSO sign-in. Written here on every successful
 *    OIDC callback (newSession exists). Link callbacks have no
 *    newSession and are correctly skipped — explicit account-link
 *    isn't a sign-in.
 *
 * H8 (Task 13): bootstrap promotion is restricted to a callback whose
 * IdP-asserted email is at a verified domain OWNED BY THE CALLBACK
 * PROVIDER (see {@link shouldBootstrapPromote}). A public, button-only
 * provider (no verified domains) never triggers promotion — otherwise the
 * first internet visitor to a declared public provider would seize admin
 * on a fresh / recovered workspace. The `lastSsoSignInAt` stamp is
 * provider-independent (it lives on `principal`) and runs unconditionally.
 *
 * On top of H8, promotion also requires `isOpenToBootstrapClaim`: on a
 * workspace a control plane created, the owner is recorded where it was
 * created and arriving is not how the admin is decided, whatever the IdP
 * attests. The cost is that such a workspace cannot recover a deleted admin
 * through SSO — it recovers through the control plane that owns it, which is
 * the same place its owner came from.
 */
export async function handleSsoCallbackAfter(
  ctx: {
    path?: string
    params?: Record<string, unknown>
    context?: {
      newSession?: { user?: { id?: string; email?: string }; session?: { token?: string } } | null
    }
  },
  /** OIDC provider ids registered right now (from getRegisteredOidcProviderIds). */
  registeredOidcIds: Set<string>,
  /** Identity providers + their verified domains (from listIdentityProviders).
   *  Used to resolve the callback provider for the H8 promotion gate. */
  providers: readonly ProviderWithDomains[],
  /** The provider said this sign-in's address is not verified
   *  ({@link providerDisavowsEmail}). Such a sign-in is never promoted. */
  emailDisavowed = false
): Promise<void> {
  const providerId = oidcCallbackProviderId(ctx)
  if (!providerId || !isRegisteredOidcProvider(providerId, registeredOidcIds)) return
  const userId = ctx.context?.newSession?.user?.id
  if (typeof userId !== 'string' || userId.length === 0) return
  const email = ctx.context?.newSession?.user?.email

  // H8: resolve the callback provider and decide promotion eligibility BEFORE
  // the lock window. Eligible only when the email is at one of THIS provider's
  // verified domains — a button-only provider yields `false`.
  const callbackProvider = providers.find((p) => p.registrationId === providerId)
  const eligibleForBootstrap = !emailDisavowed && shouldBootstrapPromote(email, callbackProvider)

  const { db } = await import('@/lib/server/db')
  const { bootstrapAdminLock, findHumanAdmin, isOpenToBootstrapClaim } =
    await import('@/lib/server/domains/principals/bootstrap-admin')
  const { setPrincipalRole, updatePrincipalFields } =
    await import('@/lib/server/domains/principals/principal.factory')
  // Cast through the typeid-branded type so Drizzle's eq() narrows.
  type UserId = `user_${string}`
  const userIdTyped = userId as UserId

  // Captured inside the tx (only the role promotion busts), drained after commit.
  let bootstrapCacheKeys: readonly string[] = []
  await db.transaction(async (tx) => {
    // The shared bootstrap lock, not a private one: this path and the
    // onboarding workspace step both hand out the first admin, and two
    // different lock keys exclude nothing. Released on commit.
    await tx.execute(bootstrapAdminLock())

    // Bootstrap admin promotion: only fires when the H8 gate passed AND no
    // human admin exists. A healthy workspace post-/admin/setup always has
    // one, so this branch is recovery-scoped (deleted admin, skipped
    // onboarding, config-file provisioning before any admin existed).
    if (eligibleForBootstrap) {
      // The same three facts the onboarding promoter and the unauthenticated
      // claim screen decide on, asked on the same transaction inside the same
      // lock. Two of them used to be asked here and the third was not, which
      // is the disagreement the shared module exists to prevent, inverted: the
      // screen told the browser `openToClaim: false` while this path promoted
      // the first arrival anyway.
      const [existingAdmin, openToClaim] = await Promise.all([
        findHumanAdmin(tx),
        isOpenToBootstrapClaim(tx),
      ])
      if (!existingAdmin && !openToClaim) {
        log.warn(
          { user_id: userId, provider_id: providerId },
          'sso bootstrap admin promotion refused: workspace is provisioned'
        )
      }
      if (!existingAdmin && openToClaim) {
        const { cacheKeysToBust } = await setPrincipalRole({ userId: userIdTyped }, 'admin', {
          executor: tx,
        })
        bootstrapCacheKeys = cacheKeysToBust
        log.info({ user_id: userId }, 'sso bootstrap admin promotion')
      }
    }

    // Stamp lastSsoSignInAt for the bootstrap guard's window check.
    // Run in the same tx so the lock window covers both writes; the
    // promotion path needs the timestamp first so the same admin can
    // immediately enable enforcement.
    await updatePrincipalFields(
      { userId: userIdTyped },
      { lastSsoSignInAt: new Date() },
      { executor: tx }
    )
  })

  if (bootstrapCacheKeys.length) {
    const { cacheDel } = await import('@/lib/server/cache')
    await cacheDel(...bootstrapCacheKeys)
  }
}

/**
 * Whether the provider said this sign-in's address is not verified.
 *
 * A role that comes from the provider (a mapped role, the default role, the
 * first admin) rests on the provider's word about who signed in. A provider
 * that says the address is unverified is not giving that word, so such a
 * sign-in changes no role: it grants none and takes none away, sync included.
 *
 * Only an explicit "not verified" counts. Many providers never send
 * `email_verified`, and their sign-ins are treated as they always were.
 *
 * Claims the resolver validated in this request carry its own answer, which
 * follows the source the address came from. Claims read back from the stored
 * ID token carry the raw claim.
 */
export function providerDisavowsEmail(read: ClaimRead): boolean {
  if (read.fresh) return read.profile?.emailAssertedUnverified === true
  return isNegativeClaim(read.claims.email_verified)
}

/**
 * H8 decision (pure) — may the first OIDC sign-in via `callbackProvider`
 * claim bootstrap admin? Only when the IdP-asserted `email` is at one of
 * THIS provider's VERIFIED domains. A button-only provider (no verified
 * domains) always returns `false`, so a public IdP can never seize admin.
 *
 * Extracted so the privilege-escalation rule is unit-testable without a
 * full DB exercise. {@link handleSsoCallbackAfter} consults it.
 */
export function shouldBootstrapPromote(
  email: string | null | undefined,
  callbackProvider: ProviderWithDomains | undefined
): boolean {
  if (!callbackProvider) return false
  return findProviderForDomainEmail(email, [callbackProvider]) !== null
}

/**
 * Auto-provision SSO users to a role on first OIDC sign-in.
 *
 * Fires on any registered OIDC provider's callback (`/callback/:id`, and
 * the legacy `/oauth2/callback/:providerId` alias). The IdP's assertion of email + identity
 * is the trust source; magic-link to a verified-domain email is hard-bound
 * in `hooksBefore` so it never reaches this path, and password/social
 * callbacks are likewise blocked.
 *
 * Two trust paths decide the role, each with its own scoping:
 *  - CLAIM-MATCHED: when the provider has a `claimMapping.role` and a rule
 *    matches the user's claim, the IdP is attesting THIS user's role — a
 *    per-user signal — so the role is assigned regardless of the email's
 *    domain. This is the primary path for enterprise IdPs that emit group/
 *    role claims (mirrors how WorkOS et al. assign roles).
 *  - DEFAULT-ROLE FALLBACK: when no rule matches (or no mapping is set), the
 *    role falls back to the provider's `autoProvisionRole` (default
 *    `'member'`). That is NOT a per-user attestation, so it stays scoped to
 *    the CALLBACK provider's own verified domains — a sign-in via provider X
 *    only provisions when the email is at one of X's verified domains. Mere
 *    inbox control isn't enough to claim team membership.
 *
 * Provisioning config is read from the MATCHED PROVIDER ROW (`autoCreateUsers`
 * / `autoProvisionRole` / `claimMapping`), never another provider's.
 *
 * Invariants:
 *  - Only upgrades from `role='user'`; `admin` and `member` are left
 *    alone unless `claimMapping.role.syncOnEverySignIn` is set. The special
 *    `autoProvisionRole='user'` disables default-role promotion entirely.
 *  - A returning user with no principal row (soft-removed via "Remove from
 *    portal", which keeps the auth identity) is treated as a fresh sign-in:
 *    the principal is recreated in-band with the provisioned role rather than
 *    updating zero rows and falling back to a plain `'user'`.
 *  - `autoCreateUsers=false` short-circuits — the admin opted out.
 *  - Bootstrap-admin from `handleSsoCallbackAfter` runs first; if
 *    that promoted the user to `admin`, the role-check here skips.
 */
export async function handleAutoProvisionAfter(
  ctx: {
    path?: string
    params?: Record<string, unknown>
    context?: {
      newSession?: { user?: { id?: string; email?: string } } | null
    }
  },
  /** Identity providers + their verified domains (from listIdentityProviders).
   *  The matched row supplies the per-provider provisioning config. */
  providers: Awaited<
    ReturnType<
      typeof import('@/lib/server/domains/settings/identity-providers.service').listIdentityProviders
    >
  >,
  /** OIDC provider ids registered right now (from getRegisteredOidcProviderIds). */
  registeredOidcIds: Set<string>,
  /** Shared per-callback claim reader. Omitted, falls back to `readSsoClaims`. */
  readClaims?: () => Promise<ClaimRead>,
  /** The provider said this sign-in's address is not verified
   *  ({@link providerDisavowsEmail}). Such a sign-in changes no role. */
  emailDisavowed = false
): Promise<void> {
  const providerId = oidcCallbackProviderId(ctx)
  if (!providerId || !isRegisteredOidcProvider(providerId, registeredOidcIds)) return

  const userId = ctx.context?.newSession?.user?.id
  const email = ctx.context?.newSession?.user?.email
  if (typeof userId !== 'string' || typeof email !== 'string') return

  // Read the matched provider row — provisioning config is per-provider.
  const provider = providers.find((p) => p.registrationId === providerId)
  if (!provider) return
  if (!provider.autoCreateUsers) return
  // Before any role is read or written, so an existing role stays as it is.
  if (emailDisavowed) return

  const { db, principal: principalTable, user: userTable, eq } = await import('@/lib/server/db')
  const { setPrincipalRole, ensurePrincipalForUser } =
    await import('@/lib/server/domains/principals/principal.factory')
  type UserId = `user_${string}`
  const userIdTyped = userId as UserId

  // Resolve the role from IdP claims FIRST, independent of any verified-domain
  // check. An explicit claim match is the IdP attesting THIS user's role — a
  // per-user signal stronger than domain ownership — so it provisions even when
  // the email is not at one of the provider's verified domains.
  const { roleMappingFor } = await import('@/lib/shared/oidc-claim-mapping')
  const roleMapping = roleMappingFor(provider.claimMapping)
  let claimMatch: SsoRoleMatch | null = null
  if (roleMapping) {
    // Role resolution is indifferent to provenance: a role claim absent from
    // the stored token yields the default role either way.
    const claims = readClaims
      ? (await readClaims()).claims
      : await readSsoClaims(userIdTyped, providerId)
    const { resolveSsoRoleMatch } = await import('@/lib/shared/resolve-sso-role')
    // The stored section, so a match names the rule by its stored position.
    const stored = provider.claimMapping as { role?: unknown } | null
    claimMatch = resolveSsoRoleMatch(claims, stored?.role)
  }
  const claimRole: Role | null = claimMatch?.role ?? null

  // The default role (no claim matched) is NOT a per-user attestation, so it
  // stays scoped to the CALLBACK provider's own verified domains: without the
  // IdP asserting this user's role, mere inbox control isn't enough to claim
  // team membership. A claim-matched role bypasses this gate.
  if (claimRole === null && findProviderForDomainEmail(email, [provider]) === null) return

  const { DEFAULT_PROVISION_ROLE } = await import('@/lib/shared/sso-mapping-preview')
  const defaultRole: Role = provider.autoProvisionRole ?? DEFAULT_PROVISION_ROLE
  let targetRole: Role = claimRole ?? defaultRole

  const p = await db.query.principal.findFirst({
    where: eq(principalTable.userId, userIdTyped),
    columns: { id: true, role: true },
  })

  // A missing principal is a returning user whose row was soft-removed
  // ("Remove from portal" deletes the principal, not the auth identity, so the
  // user.create hook never re-fires). Treat it as a fresh first sign-in so the
  // role still applies — otherwise the UPDATE below would touch zero rows and
  // the lazy getOptionalAuth path would recreate them as a plain 'user'.
  const currentRole = p?.role ?? 'user'

  // Sync mode: re-apply on every sign-in, including for existing
  // admin/member users. Without sync, JIT semantics — only a fresh
  // first sign-in (role='user') gets touched.
  const syncOnEverySignIn = roleMapping?.syncOnEverySignIn === true
  if (!syncOnEverySignIn && currentRole !== 'user') return

  // 'user' as the target is the explicit no-promote choice — only
  // demote an existing team-role user to 'user' under sync mode.
  if (targetRole === 'user' && !syncOnEverySignIn) return

  // A rule may grant a workspace role on top of the member tier, through the
  // same assignment path custom-role invites and role changes use. Looked up
  // only once this sign-in may change the role.
  let targetCustom = claimMatch?.roleId
    ? await grantableRuleRole(claimMatch.roleId, claimMatch.ruleIndex, provider.id)
    : null
  // A matched rule whose role cannot be granted grants nothing. First match
  // wins, so later rules and the default role do not apply either, and the
  // person keeps whatever role they hold. Granting the bare tier instead would
  // hand out the member preset, which can exceed the role the admin chose.
  if (claimMatch?.roleId && !targetCustom) return

  // Past the plan's custom-role cap (after the plan limits grace) a custom role
  // goes to nobody new. Whoever already holds it keeps it. A teammate is left
  // as they are; someone joining gets the default role instead.
  if (targetCustom && !targetCustom.isSystem) {
    const holds = p
      ? (await workspaceAssignmentOf(p.id as PrincipalId))?.id === targetCustom.id
      : false
    const { customRolesLocked } = await import('@/lib/server/domains/roles/role.plan-lock')
    if (!holds && (await customRolesLocked())) {
      log.warn(
        {
          code: 'sso_role_rule_role_held',
          provider_id: provider.id,
          rule_index: claimMatch?.ruleIndex,
          role_id: targetCustom.id,
        },
        'sso role rule names a custom role the plan holds; granting the default role instead'
      )
      if (currentRole !== 'user') return
      targetCustom = null
      targetRole = defaultRole
      if (targetRole === 'user') return
    }
  }

  // Under sync the provider owns roles: a plain-member outcome (a rule with no
  // workspace role, or the default) moves a member holding another workspace
  // role back to the plain member role.
  const plainMember = targetRole === 'member' && !targetCustom
  const syncedMember = syncOnEverySignIn && plainMember && currentRole === 'member'
  const currentCustom =
    p && (targetCustom || syncedMember) ? await workspaceAssignmentOf(p.id as PrincipalId) : null
  // Under sync, a person whose matched rule now names a different workspace
  // role moves to it even when the tier is unchanged.
  const customMoves = targetCustom != null && currentCustom?.id !== targetCustom.id
  const clearsCustom =
    syncedMember && currentCustom != null && currentCustom.key !== SYSTEM_ROLES.MANAGER
  if (currentRole === targetRole && !customMoves && !clearsCustom) return // no-op
  const assignRoleId = targetCustom?.id

  if (p) {
    // No tx -> the factory busts PRINCIPAL_BY_USER itself.
    await setPrincipalRole({ userId: userIdTyped }, targetRole, {
      assignRoleId,
      resetAssignment: clearsCustom,
    })
  } else {
    // Recreate the soft-removed principal in-band with the provisioned role.
    // Display fields come from the auth user so the rebuilt principal matches
    // what the lazy creation path would have produced.
    const u = await db.query.user.findFirst({
      where: eq(userTable.id, userIdTyped),
      columns: { name: true, image: true },
    })
    // ensurePrincipalForUser wins the documented race vs getOptionalAuth's lazy
    // 'user' create. Stamp lastSsoSignInAt on the rebuilt row — the bootstrap
    // UPDATE ran first and missed it while the principal didn't exist.
    const { created, principal: rebuilt } = await ensurePrincipalForUser({
      userId: userIdTyped,
      role: targetRole,
      displayName: u?.name ?? null,
      avatarUrl: u?.image ?? null,
      lastSsoSignInAt: new Date(),
    })
    // If a concurrent lazy create won the race it seeded role 'user'; reapply the
    // provisioned role so the SSO attestation isn't silently dropped. A
    // workspace role is written through the role writer either way, since a
    // plain create records no assignment.
    if (assignRoleId || (!created && rebuilt.role !== targetRole)) {
      await setPrincipalRole({ userId: userIdTyped }, targetRole, { assignRoleId })
    }
  }

  if (p?.role && (p.role !== targetRole || customMoves || clearsCustom)) {
    const { recordAuditEvent } = await import('@/lib/server/audit/log')
    await recordAuditEvent({
      event: 'user.role.changed',
      outcome: 'success',
      actor: { userId: userIdTyped },
      target: { type: 'user', id: userIdTyped },
      before: {
        role: p.role,
        ...((customMoves || clearsCustom) && currentCustom
          ? { assignedRole: currentCustom.name }
          : {}),
      },
      after: { role: targetRole, ...(targetCustom ? { assignedRole: targetCustom.name } : {}) },
      metadata: { source: roleMapping ? 'claim_mapping' : 'auto_provision' },
    })
  }

  log.info({ user_id: userId, role: targetRole }, 'auto-provisioned verified-domain user via sso')
}

/**
 * The workspace role a matched rule names, when it can still be granted. A
 * role deleted since the rule was saved (or the Owner preset, which rides the
 * admin tier and its own promotion path) yields null and the rule grants
 * nothing; the warning carries ids only.
 */
async function grantableRuleRole(
  roleId: string,
  ruleIndex: number,
  providerId: string
): Promise<{ id: RoleId; name: string; isSystem: boolean } | null> {
  const { db, roles, eq } = await import('@/lib/server/db')
  const [row] = await db
    .select({ id: roles.id, key: roles.key, name: roles.name, isSystem: roles.isSystem })
    .from(roles)
    .where(eq(roles.id, roleId as RoleId))
    .limit(1)
  if (row && row.key !== SYSTEM_ROLES.OWNER)
    return { id: row.id, name: row.name, isSystem: row.isSystem }
  log.warn(
    {
      code: 'sso_role_rule_role_missing',
      provider_id: providerId,
      rule_index: ruleIndex,
      role_id: roleId,
    },
    'sso role rule names a role that cannot be granted; leaving the role unchanged'
  )
  return null
}

/** The principal's workspace-wide role assignment, if any. */
async function workspaceAssignmentOf(
  principalId: PrincipalId
): Promise<{ id: RoleId; key: string; name: string } | null> {
  const { db, roles, principalRoleAssignments, and, eq, isNull } = await import('@/lib/server/db')
  const [row] = await db
    .select({ id: roles.id, key: roles.key, name: roles.name })
    .from(principalRoleAssignments)
    .innerJoin(roles, eq(roles.id, principalRoleAssignments.roleId))
    .where(
      and(
        eq(principalRoleAssignments.principalId, principalId),
        isNull(principalRoleAssignments.teamId)
      )
    )
    .limit(1)
  return row ?? null
}

type IdpRows = Awaited<
  ReturnType<
    typeof import('@/lib/server/domains/settings/identity-providers.service').listIdentityProviders
  >
>

/** What a provider last wrote to an account's user, per `account_profile_sync`. */
type SyncedProfile = { name: string | null; image: string | null }

/**
 * One field of the next record: the stored value, while it equals what the
 * provider sends now or is still provider-set. A provider-set value stays
 * recorded, so turning sync on later can refresh it. Anything else was changed
 * by someone other than the provider.
 */
function nextSyncedField(
  stored: string | null,
  providerValue: string | undefined,
  providerSet: boolean
): string | null {
  return stored !== null && (stored === providerValue || providerSet) ? stored : null
}

/**
 * Keep `user.name` and `user.image` in step with the identity provider after an
 * OIDC callback, without ever overwriting what a person chose in Quackback.
 *
 * Better-Auth's genericOAuth writes `name` and `image` only when it CREATES the
 * user, and `overrideUserInfo` stays off. So, on every callback:
 *
 *  - Fill: an empty avatar takes the provider's avatar, for every provider.
 *  - Sync, when the provider's claim mapping has `profile.syncOnSignIn`:
 *    - the name follows the provider's name while the current name is
 *      provider-set: the value recorded for the account or, for an account
 *      with no record yet, a name sign-up generated for it. Once a record
 *      exists, any other name is a person's edit;
 *    - the avatar follows the provider's avatar while the current avatar is the
 *      value this provider last wrote and nothing was uploaded (`imageKey`).
 *  - Record: `account_profile_sync` keeps, per field, the provider-set value
 *    the user's stored value equals (a generated name counts), whether sync is
 *    on or off. A row means the account is tracked, so it is created on the
 *    first sign-in and never deleted; after that it is written only when it
 *    changes, so an ordinary sign-in costs no extra write. A record that
 *    cannot be read (a database that has not created the table yet) counts as
 *    no record and is left unwritten, so the avatar fill still runs.
 *
 * The user update and the principal copy commit together, and only while the
 * name, avatar and upload are still what was read: a concurrent edit wins, and
 * the refresh then writes nothing more. The record is written after that
 * commit, outside it, since its table may not exist yet.
 *
 * The provider's name, avatar and generated names are the resolver's
 * decisions for this sign-in, read through the shared per-callback claim
 * reader. A stale read (the stored ID token, not this sign-in) changes
 * nothing, the same stance as attribute sync.
 *
 * Name and avatar changes reach `principal.display_name` / `avatar_url` the way
 * a profile edit does. A failure is logged and swallowed: a profile refresh
 * must never block a sign-in.
 */
export async function handleProfileRefreshAfter(
  ctx: {
    path?: string
    params?: Record<string, unknown>
    context?: { newSession?: { user?: { id?: string } } | null }
  },
  registeredOidcIds: Set<string>,
  providers: IdpRows,
  /** Shared per-callback claim reader. Omitted, falls back to `readSsoClaimsWithProvenance`. */
  readClaims?: () => Promise<ClaimRead>
): Promise<void> {
  const providerId = oidcCallbackProviderId(ctx)
  if (!providerId || !isRegisteredOidcProvider(providerId, registeredOidcIds)) return
  const userId = ctx.context?.newSession?.user?.id
  if (typeof userId !== 'string' || userId.length === 0) return
  try {
    const read = await (readClaims
      ? readClaims()
      : readSsoClaimsWithProvenance(userId as UserId, providerId))
    if (!read.fresh || !read.profile) return
    const provider = providers.find((p) => p.registrationId === providerId)
    await refreshSsoProfile(
      userId as UserId,
      providerId,
      read.profile,
      profileSyncEnabled(provider?.claimMapping)
    )
  } catch {
    // No error object: a failed query's message can carry the values it wrote.
    log.error(
      { code: 'sso_profile_refresh_failed', user_id: userId, provider_id: providerId },
      'sso profile refresh failed'
    )
  }
}

async function refreshSsoProfile(
  userId: UserId,
  providerId: string,
  profile: ResolvedProfile,
  sync: boolean
): Promise<void> {
  const {
    db,
    user: userTable,
    account,
    accountProfileSync,
    and,
    eq,
    desc,
    isNull,
  } = await import('@/lib/server/db')

  const owner = await db.query.user.findFirst({
    where: eq(userTable.id, userId),
    columns: { name: true, image: true, imageKey: true },
  })
  if (!owner) return

  const row = await db.query.account.findFirst({
    where: and(eq(account.userId, userId), eq(account.providerId, providerId)),
    columns: { id: true },
    orderBy: desc(account.createdAt),
  })
  if (!row) return

  // `undefined`: no row, the account is not tracked yet. `null`: unreadable.
  let recorded: SyncedProfile | undefined | null
  try {
    recorded = await db.query.accountProfileSync.findFirst({
      where: eq(accountProfileSync.accountId, row.id),
      columns: { name: true, image: true },
    })
  } catch {
    recorded = null
    log.warn(
      { code: 'sso_profile_record_unreadable', user_id: userId, provider_id: providerId },
      'sso profile record unreadable'
    )
  }

  // A blank name is never written over a real one.
  const providerName = profile.name?.trim() ? profile.name : undefined
  const providerImage = profile.image
  const imageEmpty = !owner.image?.trim()
  const nameProviderSet = recorded
    ? owner.name === recorded.name
    : profile.generatedNames.includes(owner.name)
  const imageProviderSet = owner.image !== null && owner.image === recorded?.image

  const changes: { name?: string; image?: string } = {}
  if (sync && providerName && owner.name !== providerName && nameProviderSet) {
    changes.name = providerName
  }
  if (
    providerImage &&
    owner.image !== providerImage &&
    (imageEmpty || (sync && !owner.imageKey && imageProviderSet))
  ) {
    changes.image = providerImage
  }

  const fields = Object.keys(changes)
  if (fields.length > 0) {
    const { syncPrincipalProfile } =
      await import('@/lib/server/domains/principals/principal.factory')
    const { lockPrincipalForProfile } =
      await import('@/lib/server/domains/principals/profile-write-lock')
    const applied = await db.transaction(async (tx) => {
      await lockPrincipalForProfile(tx, userId)
      const updated = await tx
        .update(userTable)
        .set(changes)
        .where(
          and(
            eq(userTable.id, userId),
            eq(userTable.name, owner.name),
            owner.image === null ? isNull(userTable.image) : eq(userTable.image, owner.image),
            owner.imageKey === null
              ? isNull(userTable.imageKey)
              : eq(userTable.imageKey, owner.imageKey)
          )
        )
        .returning({ id: userTable.id })
      if (updated.length === 0) return false
      await syncPrincipalProfile(
        userId,
        {
          ...(changes.name !== undefined ? { displayName: changes.name } : {}),
          ...(changes.image !== undefined ? { avatarUrl: changes.image } : {}),
        },
        tx
      )
      return true
    })
    if (!applied) {
      log.debug(
        { user_id: userId, provider_id: providerId },
        'sso profile refresh skipped: user changed concurrently'
      )
      return
    }
    log.info({ user_id: userId, provider_id: providerId, fields }, 'refreshed sso profile')
    if (changes.name !== undefined) {
      const { reevaluateSegmentsForPerson } =
        await import('@/lib/server/domains/segments/segment-person-change')
      await reevaluateSegmentsForPerson({ userId }, ['name'], 'sso_profile')
    }
  }

  // Unknown state is left alone rather than overwritten.
  if (recorded === null) return
  const next: SyncedProfile = {
    name: nextSyncedField(changes.name ?? owner.name, providerName, nameProviderSet),
    image: nextSyncedField(changes.image ?? owner.image, providerImage, imageProviderSet),
  }
  if (recorded && next.name === recorded.name && next.image === recorded.image) return
  const values = { ...next, updatedAt: new Date() }
  await db
    .insert(accountProfileSync)
    .values({ accountId: row.id, ...values })
    .onConflictDoUpdate({ target: accountProfileSync.accountId, set: values })
}

/**
 * Layer C — post-session compensating cleanup for OAuth callbacks.
 *
 * `hooks.after` for `/callback/:id` and `/oauth2/callback/:providerId`
 * runs *after* `setSessionCookie` has already written the cookie and
 * populated `ctx.context.newSession`. We can't gate these paths in
 * `hooks.before` because the email isn't known until the upstream
 * token exchange completes, which only happens in the endpoint
 * handler. So: let the session be created, then check the resulting
 * principal's role + provider against the policy. If blocked, delete
 * the just-created session row, clear the cookie via Better-Auth's
 * own `deleteSessionCookie` helper, and throw a redirect.
 *
 * The only legitimate cost is one DB insert + immediate delete on
 * the rare blocked path — acceptable for the security guarantee.
 */
type SessionCtx = Parameters<typeof import('better-auth/cookies').deleteSessionCookie>[0]

/**
 * Drop a freshly-created session: delete the row, clear the cookie,
 * and null out `ctx.context.newSession` so any after-hook later in the
 * chain that reads it (handleCountryCapture, future country-aware
 * side-effects, etc.) can't act on a revoked session by mistake.
 *
 * Better Auth populates `ctx.context.newSession` when the verify path
 * mints a session, and our callbacks don't clear it on revoke unless we
 * do it here — every revoke path must funnel through this helper.
 */
export async function revokeSession(ctx: SessionCtx, token: string): Promise<void> {
  const { db, session: sessionTable, eq } = await import('@/lib/server/db')
  await db.delete(sessionTable).where(eq(sessionTable.token, token))
  const { deleteSessionCookie } = await import('better-auth/cookies')
  deleteSessionCookie(ctx)
  const ctxWithNewSession = ctx as SessionCtx & {
    context?: { newSession?: unknown | null }
  }
  if (ctxWithNewSession.context && 'newSession' in ctxWithNewSession.context) {
    ctxWithNewSession.context.newSession = null
  }
}

/**
 * Paths that are not someone proving who they are. `/sign-in/anonymous` mints
 * a session for a brand-new anonymous person, who cannot be blocked yet.
 * `/get-session` mints nothing: it reads the session the request already
 * holds, and may refresh its cookie. Skipping it means a blocked person keeps a
 * session they held before the block; every portal and widget write refuses
 * them (blocking.ts), and ending an anonymous visitor's session would only hand
 * them a fresh, unblocked identity.
 */
const NOT_A_SIGN_IN = new Set<string>(['/sign-in/anonymous', '/get-session'])

/** Paths a browser navigates to (not an XHR), so the refusal is a redirect. */
const NAVIGATED_SIGN_IN_PATHS = new Set<string>(['/callback/:id', '/oauth2/callback/:providerId'])

/**
 * A blocked person cannot sign in again (blocking.ts). Asked after the session
 * is minted, because only then has the person proved who they are (a password,
 * a followed link, an emailed code, a provider's assertion): refusing earlier
 * would tell anyone who types an address that it is blocked. The new session
 * is revoked and the refusal says no more than widget identify's blocked
 * message. A navigated sign-in lands on the sign-in page with the code; an
 * XHR one gets it as a 403 the auth form shows.
 */
export async function handleBlockedSignInAfter(ctx: {
  path?: string
  request?: { method?: string }
  context?: {
    newSession?: {
      user?: { id?: string }
      session?: { token?: string }
    } | null
  }
  redirect: (url: string) => Error
}): Promise<void> {
  if (NOT_A_SIGN_IN.has(ctx.path ?? '')) return
  const userId = ctx.context?.newSession?.user?.id
  const token = ctx.context?.newSession?.session?.token
  if (typeof userId !== 'string' || typeof token !== 'string') return

  const { db, principal: principalTable, eq } = await import('@/lib/server/db')
  const row = await db.query.principal.findFirst({
    where: eq(principalTable.userId, userId as UserId),
    columns: { id: true, role: true, blockedAt: true },
  })
  // A teammate is never refused here: blocking is for customers, and joining
  // the team clears a block (principal.factory.ts).
  const { isBlockedCustomer } = await import('@/lib/server/domains/principals/blocking')
  if (!row || !isBlockedCustomer(row)) return

  await revokeSession(ctx as unknown as SessionCtx, token)
  log.info({ principal_id: row.id, path: ctx.path }, 'sign-in refused: the person is blocked')
  if (ctx.request?.method === 'GET' || NAVIGATED_SIGN_IN_PATHS.has(ctx.path ?? '')) {
    throw ctx.redirect('/?auth=signin&error=account_blocked')
  }
  throw new APIError('FORBIDDEN', {
    code: 'account_blocked',
    message: AUTH_BLOCK_MESSAGES.account_blocked,
  })
}

export async function handleCallbackPolicyCleanup(
  ctx: {
    path?: string
    params?: Record<string, unknown>
    body?: Record<string, unknown>
    context?: {
      newSession?: {
        user?: { id?: string; email?: string }
        session?: { token?: string }
      } | null
    }
    redirect: (url: string) => Error
    setCookie?: (name: string, value: string, opts?: Record<string, unknown>) => string
  },
  workspace: Awaited<
    ReturnType<typeof import('@/lib/server/domains/settings/settings.service').getWorkspaceSettings>
  >,
  /** Identity providers + their verified domains (from listIdentityProviders). */
  providers: Awaited<
    ReturnType<
      typeof import('@/lib/server/domains/settings/identity-providers.service').listIdentityProviders
    >
  >,
  /** OIDC provider ids registered right now (from getRegisteredOidcProviderIds). */
  registeredOidcIds: Set<string>
): Promise<void> {
  if (!SESSION_CREATING_CALLBACK_PATHS.has(ctx.path ?? '')) return
  const userId = ctx.context?.newSession?.user?.id
  const userEmail = ctx.context?.newSession?.user?.email
  const token = ctx.context?.newSession?.session?.token
  if (typeof userId !== 'string' || typeof token !== 'string') return

  const provider = inferProvider(ctx as Parameters<typeof inferProvider>[0])
  if (!provider) return

  const {
    db,
    principal: principalTable,
    user: userTable,
    account: accountTable,
    eq,
  } = await import('@/lib/server/db')
  type UserId = `user_${string}`

  const { isHardBound, isAuthMethodAllowed, isSsoBlockedForRole } =
    await import('./auth-restrictions')

  // Look up the principal once — both the role-aware redirect (for the
  // hard-binding branch) and the role-based policy check (below) need it.
  const principalRow = await db.query.principal.findFirst({
    where: eq(principalTable.userId, userId as UserId),
    columns: { role: true },
  })
  const role = (principalRow?.role ?? 'user') as Role
  const isTeamRole = role === 'admin' || role === 'member'
  // Team roles route to the unified login carrying a `/admin` callback
  // (the break-glass form); the error joins with `&` so it isn't lost
  // behind a second `?`. Portal roles keep the plain `?error=` shape.
  // All targets go directly to `/?auth=signin` so detectAuthBlockRedirect
  // matches on the error code without following a redirect stub.
  const blockedRedirect = (errorCode: string) =>
    ctx.redirect(
      isTeamRole
        ? `/?auth=signin&callbackUrl=/admin&error=${errorCode}`
        : `/?auth=signin&error=${errorCode}`
    )

  // Drop the user/account/principal rows iff the user record is brand-
  // new (created within the last 60s). Both blocking branches below
  // call this so a first-time blocked sign-up doesn't leak orphan rows
  // into the workspace. Existing users keep their rows — they have
  // history elsewhere (posts, votes, audit) that we don't want to break.
  const wipeBrandNewShellsIfFresh = async () => {
    const userRow = await db.query.user.findFirst({
      where: eq(userTable.id, userId as UserId),
      columns: { createdAt: true },
    })
    const justCreated = userRow?.createdAt && Date.now() - userRow.createdAt.getTime() < 60_000
    if (!justCreated) return
    await db.delete(accountTable).where(eq(accountTable.userId, userId as UserId))
    await db.delete(principalTable).where(eq(principalTable.userId, userId as UserId))
    await db.delete(userTable).where(eq(userTable.id, userId as UserId))
  }

  // Revoke the just-created session, drop brand-new shells, and redirect.
  // Shared by every reject branch below.
  const blockSignIn = async (errorCode: string): Promise<never> => {
    await revokeSession(ctx as SessionCtx, token)
    await wipeBrandNewShellsIfFresh()
    throw blockedRedirect(errorCode)
  }

  // Hard-binding: blocks any callback whose email is at an enforced verified
  // domain UNLESS the callback IS that domain's owning provider. This is the
  // gate that catches social / a *different* OIDC provider for emails at an
  // enforced domain — Layer B can't (no email pre-session on callback paths).
  // `isHardBound` exempts the owning provider's own callback internally, so
  // no `provider !== 'sso'` guard is needed; it also fails open (scoped to
  // the owner) when the owning IdP isn't registered, per its docstring.
  if (
    typeof userEmail === 'string' &&
    isHardBound(provider, userEmail, providers, registeredOidcIds)
  ) {
    await blockSignIn('verified_domain_requires_sso')
  }

  // Portal OIDC eligibility: a portal user completing provider X's callback
  // must be at one of X's verified domains (see `isSsoBlockedForRole`). The
  // login UI only offers a provider on a verified-domain match, but a direct
  // /sign-in/oauth2 start skips that routing, so this callback is the gate.
  // Sits with the hard-binding gate above the principal-row guard: it's an
  // email-driven policy, and `role` defaulting to 'user' (the most
  // restrictive audience) keeps it fail-closed if the principal is missing.
  if (
    isRegisteredOidcProvider(provider, registeredOidcIds) &&
    isSsoBlockedForRole(role, userEmail, provider, providers)
  ) {
    await blockSignIn('oauth_method_not_allowed')
  }

  if (!principalRow) return

  const result = await isAuthMethodAllowed(provider, role, registeredOidcIds, workspace)
  if (result.allowed) return

  await blockSignIn(result.error ?? 'auth_method_blocked')
}

/**
 * Audit emitter for user-initiated 2FA enrollment / removal.
 *
 * The `AuditEventType` union has carried `two_factor.enabled` and
 * `two_factor.disabled` since Phase A, but nothing was actually
 * emitting them — only the admin-reset path was audited. This closes
 * the SOC2 trail for self-service 2FA lifecycle events.
 *
 * Signal:
 *  - `/two-factor/verify-totp` with `ctx.context.newSession` populated
 *    is BA's enrollment path. The "first verify" branch in the plugin
 *    issues a fresh session via `setSessionCookie`; the sign-in
 *    challenge branch (already-enrolled user verifying during
 *    sign-in) does not touch sessions, so `newSession` is absent.
 *    That's the cleanest in-band distinguisher between enrollment
 *    and challenge without parsing BA's response body.
 *  - `/two-factor/disable` always means a deliberate teardown — both
 *    the BA endpoint and our UI require a fresh password confirmation
 *    upstream, so reaching this hook implies success.
 *
 * Wrapped in try/catch so an audit-store outage can't break the user's
 * sign-in / settings page — mirrors `handleSignInSuccessAudit`.
 */
const TWO_FACTOR_AUDIT_PATHS = {
  enrollComplete: '/two-factor/verify-totp',
  disable: '/two-factor/disable',
} as const

export async function handleTwoFactorLifecycleAudit(ctx: {
  path?: string
  context?: {
    session?: {
      user?: { id?: string; email?: string }
    } | null
    newSession?: {
      user?: { id?: string; email?: string }
      session?: { token?: string }
    } | null
  }
}): Promise<void> {
  const path = ctx.path
  const isEnrollment =
    path === TWO_FACTOR_AUDIT_PATHS.enrollComplete &&
    typeof ctx.context?.newSession?.session?.token === 'string'
  const isDisable = path === TWO_FACTOR_AUDIT_PATHS.disable
  if (!isEnrollment && !isDisable) return

  const actor = isEnrollment ? ctx.context?.newSession?.user : ctx.context?.session?.user
  const userId = actor?.id
  if (typeof userId !== 'string') return

  try {
    const { recordAuditEvent } = await import('@/lib/server/audit/log')
    const { getRequestHeaders } = await import('@tanstack/react-start/server')
    await recordAuditEvent({
      event: isEnrollment ? 'two_factor.enabled' : 'two_factor.disabled',
      outcome: 'success',
      actor: {
        userId: userId as `user_${string}`,
        email: actor?.email ?? null,
      },
      headers: getRequestHeaders(),
    })
  } catch (error) {
    log.error({ err: error }, 'two-factor lifecycle audit emit failed')
  }
}

/**
 * Sign-in failure audit emitter.
 *
 * Fires in the after-hook chain when a sign-in path was hit but no
 * session was created — the canonical signal of a failed credential
 * or magic-link attempt. Emits `auth.signin.failed` with a stable
 * reason code derived from the response status / body when available.
 *
 * OWASP PII guard: only the attempted email and a stable reason code
 * are logged. Passwords, tokens, and credential material are never
 * recorded.
 *
 * Covers:
 *  - `/sign-in/email` (password) — newSession absent on wrong password.
 *  - `/magic-link/verify` / `/sign-in/email-otp` — newSession absent
 *    on invalid or expired token.
 *  - OIDC / social callbacks — labeled `sso` only for a registered
 *    customer IdP (or the legacy OIDC-only template). GitHub / Google
 *    / Microsoft on the shared `/callback/:id` path are `oauth`.
 */
const CREDENTIAL_FAILURE_PATHS = new Set<string>(['/sign-in/email'])
const MAGIC_LINK_FAILURE_PATHS = new Set<string>(['/magic-link/verify', '/sign-in/email-otp'])

/**
 * Pull the IdP-reported failure code out of the callback's redirect and
 * normalise it to a stable uppercase reason. Returns null when the response is
 * not a redirect or carries no error, so the caller can fall back.
 */
function oidcFailureReason(returned: unknown): string | null {
  if (!(returned instanceof Response)) return null
  const location = returned.headers.get('location')
  if (!location) return null
  try {
    const code = new URL(location, 'https://placeholder.invalid').searchParams.get('error')
    return code ? code.toUpperCase().replace(/[^A-Z0-9]+/g, '_') : null
  } catch {
    return null
  }
}

export async function handleSignInFailureAudit(
  ctx: {
    path?: string
    params?: Record<string, unknown>
    body?: Record<string, unknown>
    context?: {
      newSession?: {
        user?: { id?: string; email?: string }
        session?: { token?: string }
      } | null
      /** The Response the route produced, when the hook chain exposes it. */
      returned?: unknown
    }
  },
  /** OIDC provider ids registered right now (from getRegisteredOidcProviderIds). */
  registeredOidcIds: Set<string> = new Set()
): Promise<void> {
  // Only fire on sign-in paths where a failure produces no newSession.
  const path = ctx.path ?? ''
  const isCredentialPath = CREDENTIAL_FAILURE_PATHS.has(path)
  const isMagicLinkPath = MAGIC_LINK_FAILURE_PATHS.has(path)
  const isCallback = isOidcCallbackPath(path)
  if (!isCredentialPath && !isMagicLinkPath && !isCallback) return

  // If a session was actually created, the success audit handles it.
  const sessionCreated =
    !!ctx.context?.newSession?.user?.id && !!ctx.context?.newSession?.session?.token
  if (sessionCreated) return

  // Each path shape contributes only its actor + reason; the emit tail below is
  // shared so a change to it (a retry, a new field, the log level) lands once.
  let actor: {
    email: string | null
    type: 'user'
    authMethod: 'sso' | 'oauth' | 'magic_link' | 'password'
  }
  let metadata: Record<string, unknown>

  if (isCallback) {
    // No email is recorded. The callback body carries no typed credential, and
    // any address in play came from the IdP response rather than a user attempt.
    const providerId = oidcCallbackProviderId(ctx)
    const isSso =
      path === LEGACY_OIDC_CALLBACK_PATH ||
      (providerId !== null && isRegisteredOidcProvider(providerId, registeredOidcIds))
    actor = { email: null, type: 'user', authMethod: isSso ? 'sso' : 'oauth' }
    metadata = {
      reason:
        oidcFailureReason(ctx.context?.returned) ??
        (isSso ? 'OIDC_SIGNIN_FAILED' : 'OAUTH_SIGNIN_FAILED'),
      providerId,
    }
  } else {
    // Never log passwords, tokens, or other credential material — only the
    // email address + stable reason code.
    // token? is intentionally not destructured — PII guard: never read magic-link tokens
    const body = ctx.body as { email?: unknown; token?: unknown } | undefined
    actor = {
      email: typeof body?.email === 'string' ? body.email : null,
      type: 'user',
      authMethod: isMagicLinkPath ? 'magic_link' : 'password',
    }
    metadata = { reason: isMagicLinkPath ? 'INVALID_MAGIC_LINK' : 'INVALID_CREDENTIALS' }
  }

  const { recordAuditEvent } = await import('@/lib/server/audit/log')
  const { getRequestHeaders } = await import('@tanstack/react-start/server')
  try {
    await recordAuditEvent({
      event: 'auth.signin.failed',
      outcome: 'failure',
      actor,
      headers: getRequestHeaders(),
      metadata,
    })
  } catch (err) {
    // Best-effort — never let an audit failure surface to the user.
    log.error({ err }, 'sign-in failure audit emit failed')
  }
}

/**
 * Successful sign-in audit log emitter. Fires whenever Better-Auth
 * creates a `newSession` — covers password, magic-link, OTP, OAuth
 * callbacks, and SSO. The provider is inferred from `ctx.path` /
 * `ctx.params.providerId` via `inferProvider`.
 *
 * Runs late in the after-hook chain so it observes the post-revoke,
 * post-provision state — a session that was just revoked by the
 * policy cleanup won't show up here because we re-check
 * `ctx.context.newSession.session.token` after the earlier hooks
 * may have nulled it. We also re-read the principal role so the
 * audit row reflects the actor's post-provision role (e.g. a
 * brand-new SSO user shows as 'member' / 'admin', not 'user').
 */
export async function handleSignInSuccessAudit(ctx: {
  path?: string
  params?: Record<string, unknown>
  body?: Record<string, unknown>
  context?: {
    newSession?: {
      user?: { id?: string; email?: string }
      session?: { token?: string }
    } | null
  }
}): Promise<void> {
  const userId = ctx.context?.newSession?.user?.id
  const userEmail = ctx.context?.newSession?.user?.email ?? null
  const token = ctx.context?.newSession?.session?.token
  if (typeof userId !== 'string' || typeof token !== 'string') return

  const provider = inferProvider(ctx as Parameters<typeof inferProvider>[0])
  if (!provider) return

  // Look up role for the actor row. Best-effort — if the principal
  // doesn't exist yet (some sign-up flows create user first), we
  // fall back to 'user'. Role isn't load-bearing for the audit row.
  let role: string | null = null
  try {
    const { db, principal: principalTable, eq } = await import('@/lib/server/db')
    type UserId = `user_${string}`
    const principalRow = await db.query.principal.findFirst({
      where: eq(principalTable.userId, userId as UserId),
      columns: { role: true },
    })
    role = principalRow?.role ?? null
  } catch (error) {
    log.error({ err: error }, 'sign-in success audit principal lookup failed')
  }

  const { recordAuditEvent } = await import('@/lib/server/audit/log')
  const { getRequestHeaders } = await import('@tanstack/react-start/server')
  try {
    await recordAuditEvent({
      event: 'auth.signin.success',
      outcome: 'success',
      actor: {
        userId: userId as `user_${string}`,
        email: userEmail,
        role,
      },
      headers: getRequestHeaders(),
      metadata: { method: provider },
    })
  } catch (error) {
    // The session row + cookie were already written upstream. Letting
    // an audit write fail bubble up to Better-Auth would return 500 to a
    // user who is actually signed in. Log and swallow — sign-in audits
    // are observability, not policy.
    log.error({ err: error }, 'sign-in success audit emit failed')
  }
}

/**
 * First-sight new-device notification. Identity is the signed
 * `qb.device.{userId}` cookie. Atomic claim of that id; on success we
 * fire the email + audit row in parallel. On failure we roll back the
 * claim so the next sign-in re-fires the alert rather than losing it
 * to a transient SMTP outage. The cookie is written on every real
 * sign-in (known or new) so a later request can reuse the id. All
 * errors swallowed — store/SMTP outages must not break sign-in.
 *
 * Better Auth sets `newSession` whenever it writes a session cookie,
 * including `/get-session` sliding the 24h `updateAge`. That is not a
 * sign-in. Gate on `inferProvider` the same way `handleSignInSuccessAudit`
 * does, and skip anonymous widget mints.
 */
export async function handleNewDeviceNotification(
  ctx: {
    path?: string
    params?: Record<string, unknown>
    body?: Record<string, unknown>
    context?: {
      newSession?: {
        user?: { id?: string; email?: string }
        session?: { token?: string }
      } | null
    }
    setCookie?: (name: string, value: string, opts?: Record<string, unknown>) => string
  },
  workspace: Awaited<
    ReturnType<typeof import('@/lib/server/domains/settings/settings.service').getWorkspaceSettings>
  >
): Promise<void> {
  const userId = ctx.context?.newSession?.user?.id
  const email = ctx.context?.newSession?.user?.email
  const token = ctx.context?.newSession?.session?.token
  if (typeof userId !== 'string' || typeof email !== 'string' || typeof token !== 'string') return

  const provider = inferProvider(ctx)
  if (!provider || provider === 'anonymous') return

  const headers = getRequestHeaders()
  const userAgent = headers.get('user-agent') ?? ''
  const ip = getClientIp(headers)

  const deviceId = ensureSignInDeviceId(ctx, userId, headers.get('cookie') ?? '')
  if (!deviceId) return

  const unseen = await isDeviceUnseen(userId, deviceId)
  if (!unseen) return

  // Email + audit are independent — fire in parallel. A failure
  // rolls back via `forgetDevice` so the next sign-in re-fires.
  try {
    const { sendNewSignInEmail } = await import('@quackback/email')
    const { recordAuditEvent } = await import('@/lib/server/audit/log')
    const { resolveAccountRecipient } = await import('@/lib/server/email/recipient')
    const occurredAt = new Date().toISOString()
    const device = formatSignInDevice(userAgent)
    const location = captureCountryFromHeaders(headers)
    const base = getBaseUrl().replace(/\/$/, '')
    const settingsUrl = base ? `${base}/settings/profile` : undefined
    // Account class, and deliberately no contact-address fallback: this alert
    // discloses IP, user agent and sign-in timing, and a contact address can be
    // one an agent typed into the inbox. An account with no deliverable address
    // simply does not get the alert. The audit row still runs, or every
    // subsequent sign-in would retry a send that can never succeed.
    const to = await resolveAccountRecipient(userId as UserId)
    if (!to) {
      log.warn({ user_id: userId }, 'new-device alert skipped: no deliverable account address')
    }
    // Same predicate the profile page uses to hide PasswordForm. Fail open
    // so a registry miss still sends the alert (password copy) rather than
    // skipping it or blocking sign-in.
    let ssoEnforced = false
    if (to) {
      try {
        const { isHardBound } = await import('./auth-restrictions')
        const { listIdentityProviders } =
          await import('@/lib/server/domains/settings/identity-providers.service')
        const { getRegisteredOidcProviderIds } = await import('./registered-providers')
        const providers = await listIdentityProviders()
        const registeredOidcIds = await getRegisteredOidcProviderIds(providers)
        ssoEnforced = isHardBound('credential', email, providers, registeredOidcIds)
      } catch (error) {
        log.warn({ err: error }, 'sso-enforced lookup failed; sending password recovery copy')
      }
    }
    await Promise.all([
      to
        ? sendNewSignInEmail({
            to,
            i18n: await (
              await import('@/lib/server/email/email-locale')
            ).recipientEmailLocale({ userId }, { skipDetected: true }),
            workspaceName: workspace?.name,
            occurredAt,
            ipAddress: ip,
            userAgent: device,
            location,
            settingsUrl: ssoEnforced ? undefined : settingsUrl,
            ssoEnforced,
          })
        : Promise.resolve(),
      recordAuditEvent({
        event: 'auth.signin.new_device',
        outcome: 'success',
        actor: { userId: userId as `user_${string}`, email },
        headers,
        metadata: { ip, userAgent, device, location },
      }),
    ])
  } catch (error) {
    log.error({ err: error }, 'new-device notification failed')
    await forgetDevice(userId, deviceId)
  }
}

/** Mint or reuse the cookie id and write it. Returns null when we
 *  cannot identify this browser (missing workspace secret, userId that
 *  is not a cookie-name token, or a freshly minted id that never
 *  reached the browser). */
function ensureSignInDeviceId(
  ctx: {
    setCookie?: (name: string, value: string, opts?: Record<string, unknown>) => string
  },
  userId: string,
  cookieHeader: string
): string | null {
  try {
    const existing = readDeviceCookie(cookieHeader, userId)
    const deviceId = existing ?? mintDeviceId()
    const value = signDeviceCookie(userId, deviceId)
    if (typeof ctx.setCookie !== 'function') {
      if (!existing) {
        log.warn('device cookie not set: Better Auth setCookie missing on after-hook ctx')
        return null
      }
      return deviceId
    }
    ctx.setCookie(
      deviceCookieName(userId),
      value,
      deviceCookieAttributes(getBaseUrl().startsWith('https://'))
    )
    return deviceId
  } catch (error) {
    log.error({ err: error }, 'device cookie failed; treating device as known')
    return null
  }
}

/**
 * Stamps `user.country` from CDN-injected request headers when a sign-in
 * mints a new session. Best-effort: a write failure must never block
 * sign-in. Only writes when the captured value differs from what's
 * already stored, so the column survives header-less requests instead
 * of being blanked on every login.
 */
export async function handleCountryCapture(ctx: {
  context?: {
    newSession?: { user?: { id?: string } } | null
  }
}): Promise<void> {
  const userId = ctx.context?.newSession?.user?.id
  if (typeof userId !== 'string') return

  const country = captureCountryFromHeaders(getRequestHeaders())
  if (!country) return

  try {
    const { db, user: userTable, eq } = await import('@/lib/server/db')
    type UserId = `user_${string}`
    const row = await db.query.user.findFirst({
      where: eq(userTable.id, userId as UserId),
      columns: { country: true },
    })
    if (row?.country === country) return
    await db
      .update(userTable)
      .set({ country })
      .where(eq(userTable.id, userId as UserId))
    const { reevaluateSegmentsForPerson } =
      await import('@/lib/server/domains/segments/segment-person-change')
    await reevaluateSegmentsForPerson({ userId: userId as UserId }, ['country'], 'country_capture')
  } catch (error) {
    log.error({ err: error }, 'country capture failed')
  }
}

/**
 * Composed `hooks.after` middleware. Order matters:
 *
 *  1. `handleSsoCallbackAfter` — bootstrap admin promotion +
 *     lastSsoSignInAt stamp. Only fires on SSO callbacks.
 *  2. `handleAutoProvisionAfter` — for SSO callbacks, set the user's role
 *     from the CALLBACK PROVIDER's autoProvisionRole / claimMapping
 *     config, scoped to that provider's own verified domains (brand-new
 *     sign-ins default to `role='user'`).
 *  3. `handleCallbackPolicyCleanup` — revoke sessions that violate
 *     per-domain SSO enforcement or a disabled per-method toggle. SSO is
 *     allowed for every role, so verified-domain users pass this step; it
 *     gates the non-SSO providers.
 *  4. `handleProfileRefreshAfter`: fill an empty avatar and, with profile
 *     sync on, keep provider-set name and avatar following the provider.
 *     After cleanup so a revoked session changes nothing; never throws.
 *  5. `applyClaimAttributesAfter`: copy mapped IdP claims into person
 *     attributes. After cleanup so a revoked session writes nothing;
 *     wrapped in try/catch so a DB error never blocks sign-in.
 *  6. `handleSignInSuccessAudit`: emits `auth.signin.success` if a
 *     session still exists at this point (i.e. wasn't revoked by
 *     prior steps). Runs after the gates so it only records sign-ins
 *     that actually stuck.
 *  7. `handleNewDeviceNotification`: sends a "new device" email +
 *     records an audit row when an additional signed device cookie
 *     for this user hasn't been seen within the last 90 days. The
 *     first recorded device is seeded silently. Alerts cannot be
 *     disabled. Bowser labels the email; it is not the claim key.
 */
/**
 * The jwt plugin's `set-auth-jwt` header on `/get-session`, for HTTP callers
 * only.
 *
 * A client reads the session's signed JWT from this header. The plugin's own
 * hook (disabled in `auth/index.ts`) also signed one for every in-process
 * `auth.api.getSession`, where the header is discarded, at the cost of a JWKS
 * read and a signature on every session resolution. An in-process call carries
 * no `request`; a routed one always does. Mirrors the plugin's hook otherwise.
 */
export async function handleSessionJwtHeader(ctx: {
  path?: string
  request?: unknown
  context?: {
    session?: { session?: unknown } | null
    newSession?: { session?: unknown } | null
    responseHeaders?: Headers
  }
  setHeader?: (name: string, value: string) => void
}): Promise<void> {
  if (ctx.path !== '/get-session' || !ctx.request || !ctx.setHeader) return
  const session = ctx.context?.session || ctx.context?.newSession
  if (!session?.session) return
  const jwt = await getJwtToken(ctx as Parameters<typeof getJwtToken>[0])
  const exposed = ctx.context?.responseHeaders?.get('access-control-expose-headers') || ''
  const headers = new Set(
    exposed
      .split(',')
      .map((header) => header.trim())
      .filter(Boolean)
  )
  headers.add('set-auth-jwt')
  ctx.setHeader('set-auth-jwt', jwt)
  ctx.setHeader('Access-Control-Expose-Headers', Array.from(headers).join(', '))
}

export const hooksAfter = createAuthMiddleware(async (ctx) => {
  if (process.env.AUTH_HOOKS_DEBUG === '1') {
    const provider = inferProvider(ctx as Parameters<typeof inferProvider>[0])
    log.debug({ path: ctx.path, provider: provider ?? null }, 'after-hook')
  }

  // A session still pending two-factor enrolment is no session to anyone who
  // reads one, in-process `auth.api.getSession` included; the enrolment
  // endpoints read it through the library's own middleware, which this does
  // not run for (two-factor-pending.ts).
  if (ctx.path === '/get-session' && isTwoFactorPendingSession(ctx.context?.session?.session)) {
    return ctx.json(null)
  }

  // Any endpoint but a session read may have changed who the request is
  // (sign-in, sign-out, a revoked session, a changed email or password). An
  // in-process call is followed by the rest of its request, which must read
  // the identity afresh rather than the memoized one.
  if (ctx.path !== '/get-session') forgetRequestIdentity()
  await handleSessionJwtHeader(ctx as Parameters<typeof handleSessionJwtHeader>[0])

  // The provider registry is only consulted by the OAuth-callback after-hooks
  // (bootstrap promotion, auto-provision, policy cleanup, claim attributes).
  // Skip the DB read on password / magic-link success paths — those callbacks
  // early-return before touching `providers` / `registeredOidcIds`, so the
  // empty defaults are safe.
  let providers: Awaited<
    ReturnType<
      typeof import('@/lib/server/domains/settings/identity-providers.service').listIdentityProviders
    >
  > = []
  let registeredOidcIds = new Set<string>()
  if (SESSION_CREATING_CALLBACK_PATHS.has(ctx.path ?? '')) {
    const { listIdentityProviders } =
      await import('@/lib/server/domains/settings/identity-providers.service')
    const { getRegisteredOidcProviderIds } = await import('./registered-providers')
    providers = await listIdentityProviders()
    registeredOidcIds = await getRegisteredOidcProviderIds(providers)
  }

  // One claim read per callback. The stash is take-once, so role
  // provisioning, the profile refresh and attribute writes must share the
  // result rather than each calling `takeResolvedClaims`.
  let claimsPromise: Promise<ClaimRead> | undefined
  const callbackUserId = ctx.context?.newSession?.user?.id
  const callbackProviderId = oidcCallbackProviderId(ctx)
  const readClaims =
    callbackProviderId !== null && typeof callbackUserId === 'string'
      ? () => {
          if (!claimsPromise) {
            claimsPromise = readSsoClaimsWithProvenance(
              callbackUserId as `user_${string}`,
              callbackProviderId
            )
          }
          return claimsPromise
        }
      : undefined

  // Asked once, for both role paths below. Only a registered provider's
  // sign-in can change a role, so nothing else is read for.
  let emailDisavowed = false
  if (
    readClaims &&
    callbackProviderId !== null &&
    isRegisteredOidcProvider(callbackProviderId, registeredOidcIds)
  ) {
    emailDisavowed = providerDisavowsEmail(await readClaims())
    if (emailDisavowed) {
      log.warn(
        {
          code: 'sso_role_email_unverified',
          user_id: callbackUserId,
          provider_id: callbackProviderId,
        },
        'provider says the address is unverified; this sign-in changes no role'
      )
    }
  }

  await handleSsoCallbackAfter(
    ctx as Parameters<typeof handleSsoCallbackAfter>[0],
    registeredOidcIds,
    providers,
    emailDisavowed
  )

  // One settings fetch shared across all helpers below so we don't
  // make 2-3 sequential cache round-trips per sign-in.
  const { getWorkspaceSettings } = await import('@/lib/server/domains/settings/settings.service')
  const workspace = await getWorkspaceSettings()

  await handleAutoProvisionAfter(
    ctx as Parameters<typeof handleAutoProvisionAfter>[0],
    providers,
    registeredOidcIds,
    readClaims,
    emailDisavowed
  )
  await handleCallbackPolicyCleanup(
    ctx as Parameters<typeof handleCallbackPolicyCleanup>[0],
    workspace,
    providers,
    registeredOidcIds
  )
  // After auto-provision, so a person the identity provider puts on the team
  // joins it (which ends their block) before this asks; before the profile,
  // audit and device steps, so a refused sign-in reaches none of them.
  await handleBlockedSignInAfter(ctx as Parameters<typeof handleBlockedSignInAfter>[0])
  // After cleanup, so a revoked session changes no profile. Never throws.
  await handleProfileRefreshAfter(
    ctx as Parameters<typeof handleProfileRefreshAfter>[0],
    registeredOidcIds,
    providers,
    readClaims
  )
  try {
    await applyClaimAttributesAfter(
      ctx as Parameters<typeof applyClaimAttributesAfter>[0],
      providers,
      registeredOidcIds,
      readClaims
    )
  } catch {
    log.error(
      {
        code: 'claim_attribute_write_failed',
        user_id: callbackUserId,
        provider_id: callbackProviderId,
      },
      'claim attribute write failed'
    )
  }
  // SOC2 trail for user-initiated 2FA lifecycle (`two_factor.enabled`
  // and `two_factor.disabled`). Independent of sign-in success audit;
  // both can fire on the same request only for the verify-totp
  // enrollment path (which itself does not constitute a sign-in).
  await handleTwoFactorLifecycleAudit(ctx as Parameters<typeof handleTwoFactorLifecycleAudit>[0])
  await handleSignInFailureAudit(
    ctx as Parameters<typeof handleSignInFailureAudit>[0],
    registeredOidcIds
  )
  await handleSignInSuccessAudit(ctx as Parameters<typeof handleSignInSuccessAudit>[0])
  // Geo-IP country from CDN headers; written best-effort, never blocks.
  await handleCountryCapture(ctx as Parameters<typeof handleCountryCapture>[0])
  // The browser's language, for emails; separate from the country so a
  // request without a geo header still records it.
  await handleDetectedLocaleCapture(
    ctx as Parameters<typeof handleDetectedLocaleCapture>[0],
    getRequestHeaders
  )
  // Fires only on a real sign-in path when an additional device is unseen.
  await handleNewDeviceNotification(
    ctx as Parameters<typeof handleNewDeviceNotification>[0],
    workspace
  )
})
