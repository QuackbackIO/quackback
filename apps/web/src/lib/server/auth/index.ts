import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import {
  anonymous,
  emailOTP,
  oneTimeToken,
  magicLink,
  jwt,
  genericOAuth,
  bearer,
  twoFactor,
} from 'better-auth/plugins'
import { mcp } from '@better-auth/mcp'
import { oauthDeviceAuthorization } from '@better-auth/oauth-provider'
import { betterAuthMcpResource } from './mcp-plugin-resource'
import { mcpCimdPlugin } from './cimd'
import { tanstackStartCookies } from 'better-auth/tanstack-start'
import { generateId, type PrincipalId, type UserId } from '@quackback/ids'
import { API_KEY_SCOPES, MCP_AS_SCOPES } from '@/lib/server/domains/api-keys/api-key-scopes'
import { config } from '@/lib/server/config'
import { activeSecretKey } from '@/lib/server/secret-key'
import { logger } from '@/lib/server/logger'
import { getWorkspaceScope, runWithWorkspaceScope } from '@/lib/server/workspaces/workspace-context'
import { WorkspaceKeyedCache } from '@/lib/server/workspaces/workspace-keyed'
import type { GenericOAuthConfig } from './build-oauth-configs'
import { guardBetterAuthUserCreation } from './signup-policy'
import { assignSessionScope } from './session-audience'
import { shouldIssuePendingSession } from './two-factor-pending'
import { isSignInMethodEnabled } from '@/lib/shared/signin-methods'
import { accountDisplayName } from '@/lib/shared/greeting-name'
import { CONSENT_START_PATH } from '@/lib/shared/oauth-consent-query'
import { authTrustedOrigins } from './trusted-origins'
import { ensureMcpOauthResource } from './ensure-mcp-oauth-resource'
import { reconcileMcpOauthClientScopes } from './reconcile-mcp-oauth-client-scopes'
import { HTTP_DISABLED_AUTH_PATHS } from './http-disabled-paths'
import { runWithoutBaseUrlOverride } from '@/lib/server/base-url-override'

const log = logger.child({ component: 'auth-config' })

// Plugin callbacks (magicLink, emailOTP) stash tokens here instead of
// emailing — callers that own the email template (invitations,
// combined sign-in email) drain the stash and email themselves.
const STASH_TTL_MS = 30_000

/**
 * A stash entry is a live credential keyed by an email address, and an address
 * is not unique across workspaces: `admin@example.com` can hold an account in
 * any number of them. Keyed by address alone, the second workspace to mint a
 * link for that address overwrites the first, and whichever flow drains the
 * stash next emails a token minted against the other workspace's database —
 * a sign-in link for an account its recipient does not own.
 */
function makeStash<T>() {
  const m = new WorkspaceKeyedCache<{ value: T; ts: number }>()
  return {
    set(key: string, value: T) {
      const k = key.toLowerCase()
      m.set(k, { value, ts: Date.now() })
      // The sweep is what stops an undrained token living in heap for the life
      // of the process, so it has to keep firing. A timer callback runs with no
      // ambient scope, where every workspace-keyed read resolves to the
      // single-workspace namespace — it would miss the entry it was armed for and
      // delete an unrelated one. Re-entering the scope that armed it is the
      // only way the sweep addresses the same entry `set` just wrote.
      const scope = getWorkspaceScope()
      const sweep = () => {
        const s = m.get(k)
        if (s && Date.now() - s.ts >= STASH_TTL_MS) m.delete(k)
      }
      setTimeout(() => (scope ? runWithWorkspaceScope(scope, sweep) : sweep()), STASH_TTL_MS)
    },
    take(key: string): T | undefined {
      const k = key.toLowerCase()
      const s = m.get(k)
      if (!s) return undefined
      m.delete(k)
      return s.value
    },
  }
}

const magicLinkStash = makeStash<string>()
const otpStash = makeStash<string>()

export const storeMagicLinkToken = (email: string, token: string) =>
  magicLinkStash.set(email, token)
/**
 * OTP purposes the plugin issues.
 *
 * Only sign-in codes are stashed, and stashing them is how they are SWALLOWED.
 * `/email-otp/send-verification-otp` is mounted publicly, so a sign-in code can
 * be minted through it by anyone; it must not go out under the verify-address
 * template, and throwing would turn a routed endpoint into a 500. So it lands
 * here instead and expires with the stash's own sweep. `requestEmailSignin`
 * does not drain it: it mints its own code through the path-less endpoint, for
 * the rate-limit reason set out there, and composes the email itself.
 *
 * The key still carries the purpose. Two purposes can be live for one address
 * at the same moment, so an address-only key would let the second overwrite the
 * first and hand whoever drained the stash the wrong code — a footgun waiting
 * for the next purpose that needs stashing rather than a live bug today.
 */
export type OtpPurpose = 'sign-in' | 'email-verification' | 'forget-password' | 'change-email'

const otpKey = (purpose: OtpPurpose, email: string) => `${purpose}:${email}`

export const storeOTP = (purpose: OtpPurpose, email: string, otp: string) =>
  otpStash.set(otpKey(purpose, email), otp)
export const getOTP = (purpose: OtpPurpose, email: string) => otpStash.take(otpKey(purpose, email))

// Lazy-initialized auth instance
// This prevents client bundling of database code
type AuthInstance = Awaited<ReturnType<typeof createAuth>>['instance']

/**
 * The built auth instance, per workspace.
 *
 * The instance closes over a database adapter, a set of registered OAuth
 * providers, this workspace's trusted origins and its base URL — everything
 * that decides who may sign in and where they land. One shared instance in a
 * pooled process authenticates every workspace against whichever workspace built it.
 *
 * The version guard has to be partitioned with it. `auth_config_version` is a
 * small per-workspace counter, so two workspaces sitting on the same number is
 * routine rather than unlikely; compared across workspaces it reads "unchanged"
 * and hands back a cached instance built for someone else.
 */
const authInstances = new WorkspaceKeyedCache<AuthInstance>(256)
// Cross-pod invalidation: the version of `settings.auth_config_version`
// at the time the cached instance was built. Compared per-request against
// the current value (via the existing settings cache, no extra DB
// round-trip). Mismatch → rebuild, other pods' writes propagate.
const authConfigVersions = new WorkspaceKeyedCache<number>(256)
const AUTH_CACHE_KEY = 'instance'
// The build in flight, per workspace. A cold page fans out into several
// concurrent server-function requests; they share one build rather than each
// loading every provider's credentials and registering the plugins again.
const authBuilds = new WorkspaceKeyedCache<Promise<AuthInstance>>(256)

/**
 * A workspace whose MCP client scope reconcile has failed and not yet
 * succeeded. Kept apart from the cached instance: `resetAuth()` drops the
 * instance on an auth config change, and the pending retry must outlive that.
 */
interface PendingClientScopeReconcile {
  lastAttemptAt: number
  inFlight: boolean
}
const pendingClientScopeReconciles = new WorkspaceKeyedCache<PendingClientScopeReconcile>(256)
/** The least time between two attempts at a failed client scope reconcile. */
const CLIENT_SCOPE_RECONCILE_RETRY_MS = 60_000

type RateLimitCounter = { count: number; lastRequest: number }

const rateLimitCounters = new WorkspaceKeyedCache<RateLimitCounter>(20_000)

/**
 * Rate-limit counters, partitioned by workspace.
 *
 * Better Auth 1.7 requires a single `consume` that checks and increments
 * together. Exported for the isolation tests.
 */
export const workspaceRateLimitStorage = {
  async consume(
    key: string,
    rule: { window: number; max: number }
  ): Promise<{ allowed: boolean; retryAfter: number | null }> {
    const now = Date.now()
    const existing = rateLimitCounters.get(key)
    if (!existing || now - existing.lastRequest >= rule.window * 1000) {
      rateLimitCounters.set(key, { count: 1, lastRequest: now })
      return { allowed: true, retryAfter: null }
    }
    if (existing.count >= rule.max) {
      const retryAfter = Math.max(
        1,
        Math.ceil((existing.lastRequest + rule.window * 1000 - now) / 1000)
      )
      return { allowed: false, retryAfter }
    }
    existing.count += 1
    return { allowed: true, retryAfter: null }
  },
}

/** Test seam: forget the active workspace's rate-limit counters. */
export function __resetRateLimitCountersForWorkspace(): void {
  rateLimitCounters.clearWorkspace()
}

async function createAuth() {
  // Dynamic imports to prevent client bundling
  const {
    db,
    user: userTable,
    session: sessionTable,
    account: accountTable,
    verification: verificationTable,
    oneTimeToken: oneTimeTokenTable,
    settings: settingsTable,
    principal: principalTable,
    invitation: invitationTable,
    jwks: jwksTable,
    oauthClient: oauthClientTable,
    oauthAccessToken: oauthAccessTokenTable,
    oauthRefreshToken: oauthRefreshTokenTable,
    oauthConsent: oauthConsentTable,
    oauthResource: oauthResourceTable,
    oauthClientResource: oauthClientResourceTable,
    oauthClientAssertion: oauthClientAssertionTable,
    deviceCode: deviceCodeTable,
    twoFactor: twoFactorTable,
    eq,
  } = await import('@/lib/server/db')
  const { sendPasswordResetLink } = await import('./password-reset-email')
  const { getPlatformCredentials } =
    await import('@/lib/server/domains/platform-credentials/platform-credential.service')
  const { getAllAuthProviders, socialProviderConfig } = await import('./auth-providers')
  const { isSsoLive } = await import('./registered-providers')
  const { getWorkspaceSettings } = await import('@/lib/server/domains/settings/settings.service')
  const { listIdentityProviders, getIdentityProviderCredentials } =
    await import('@/lib/server/domains/settings/identity-providers.service')
  const { buildGenericOAuthConfigs } = await import('./build-oauth-configs')
  const { ensurePrincipalForUser } =
    await import('@/lib/server/domains/principals/principal.factory')

  // Build socialProviders config from DB-stored credentials
  const socialProviders: Record<string, Record<string, unknown>> = {}
  const trustedProviders: string[] = []
  const genericOAuthConfigs: GenericOAuthConfig[] = []

  // Single sign-on liveness + workspace settings are independent reads — fire them
  // together to avoid stacking Redis round-trips on every auth-instance
  // rebuild. workspaceSettings still drives the social-provider surface
  // filter below; OIDC config now comes from the identity_provider list.
  // The instance keeps the plan it was built on until the next version change.
  // Plan limits read the plan from the same settings copy that carried that
  // version, so a plan written by another process is the one built on.
  const [ssoLive, workspaceSettings] = await Promise.all([isSsoLive(), getWorkspaceSettings()])
  // The workspace's registration switch, for both ways a new OAuth app
  // registers: the DCR endpoint and a client metadata document (CIMD).
  const allowClientRegistration =
    workspaceSettings?.developerConfig?.oauthDynamicClientRegistrationEnabled ?? true

  // OIDC providers (single sign-on + portal custom OIDC) are registered
  // from the identity_provider list — the single source of truth. Each
  // provider keeps its own registrationId as the Better-Auth providerId
  // (migrated rows preserve 'sso'/'custom-oidc'), so the OAuth redirect
  // URI is stable and needs no IdP reconfiguration. Tier-gated inside
  // buildGenericOAuthConfigs: a downgraded workspace stops registering
  // OIDC even though the rows remain. The login_hint params are carried
  // to every provider since any may be domain-routed.
  // Discovery and userinfo are fetched through the SSRF-guarded helper, and
  // resolved HERE rather than inside the resolver: the plugin's getUserInfo
  // seam receives only the token set, so without closing the endpoint over at
  // build time every sign-in would re-fetch discovery. Rebuilt whenever
  // auth_config_version changes, which is the same cadence the rest of this
  // config already refreshes on. A discovery outage returns null and the
  // provider still registers — a complete ID token needs no userinfo.
  const { safeFetch } = await import('@/lib/server/content/ssrf-guard')
  const fetchJson = async (url: string, headers?: Record<string, string>) => {
    try {
      const res = await safeFetch(url, {
        ...(headers ? { headers } : {}),
        timeoutMs: 5000,
        allowE2eOidcFake: true,
      })
      if (!res.ok) return null
      const body: unknown = await res.json()
      return body !== null && typeof body === 'object' ? (body as Record<string, unknown>) : null
    } catch {
      return null
    }
  }

  /**
   * The address to use for a provider that released none: the one already on
   * file for this identity, or a freshly minted one if this is a first sign-in.
   *
   * Read-or-mint, because `getUserInfo` runs on every sign-in. Minting each
   * time would churn the person's address on every visit and break anything
   * holding the old one. Only reached when the provider opted in AND no real
   * address came through, so the lookup costs nothing for everyone else.
   */
  const resolvePlaceholderEmail = async (
    registrationId: string,
    accountId: string
  ): Promise<string> => {
    const { db, account, user, and, eq } = await import('@/lib/server/db')
    const existing = await db.query.account.findFirst({
      where: and(eq(account.providerId, registrationId), eq(account.accountId, accountId)),
      columns: { userId: true },
    })
    if (existing?.userId) {
      const owner = await db.query.user.findFirst({
        where: eq(user.id, existing.userId),
        columns: { email: true },
      })
      if (owner?.email) return owner.email
    }
    const { mintPlaceholderEmail } = await import('./placeholder-identity')
    const minted = mintPlaceholderEmail(registrationId)
    log.info({ registrationId }, 'minted placeholder address for provider with no email claim')
    return minted
  }

  // The same row the build takes auth_config_version from, so the redirect
  // styles match the version this instance is cached under.
  const providerRows = await listIdentityProviders({
    authConfig: workspaceSettings?.settings?.authConfig ?? null,
  })
  const oidcConfigs = await buildGenericOAuthConfigs({
    providers: providerRows,
    creds: getIdentityProviderCredentials,
    tierAllowsOidc: ssoLive,
    baseUrl: config.baseUrl,
    discovery: (discoveryUrl) => fetchJson(discoveryUrl),
    fetchUserInfo: (url, accessToken) => fetchJson(url, { authorization: `Bearer ${accessToken}` }),
    // Observe-then-enforce: log the discrepancy so its real rate is known
    // before any release starts refusing sign-ins over it.
    onResolved: (registrationId, accountId, resolved) => {
      stashResolvedClaims(registrationId, accountId, resolved)
    },
    onResolutionWarning: (registrationId, warnings) => {
      log.warn({ registrationId, warnings }, 'identity resolution discrepancy observed')
    },
    onIdentityFailure: (registrationId, reason) => {
      log.warn({ registrationId, reason }, 'identity profile resolution failed')
    },
    placeholderEmailFor: resolvePlaceholderEmail,
    // A failure here must never block the sign-in: Better Auth then answers as
    // it would have without the vouch.
    onProviderEmail: async (registrationId, accountId, email) => {
      try {
        const { vouchForEnforcedAddress } = await import('./enforcing-provider-email')
        await vouchForEnforcedAddress({ registrationId, accountId, email, providers: providerRows })
      } catch (error) {
        log.error({ err: error, registrationId }, 'enforcing provider vouch failed')
      }
    },
    mapProfileToUser: mapProfileClaims,
  })
  genericOAuthConfigs.push(...oidcConfigs)

  // Auto-linking attaches an incoming identity to an existing local account on
  // address match alone. Every OIDC provider is trusted for that today, which
  // is defensible for a corporate IdP the workspace controls and much weaker
  // for a public one where anyone can register the address of somebody who
  // already has an account here.
  //
  // Observed, not enforced. Withdrawing it outright would stop existing
  // password users linking on their first SSO sign-in and start returning
  // "account not linked" — a regression for providers that are behaving
  // perfectly well. So note which providers the derived predicate would not
  // trust, size the population from real installations, and flip afterwards.
  // Two of the predicate's inputs (whether the provider asserts a verified
  // address, and an admin override) also need a column that has not landed yet.
  const { oidcTrustedProviderIds } = await import('./provider-trust')
  trustedProviders.push(
    ...oidcTrustedProviderIds(
      oidcConfigs.map((c) => c.providerId),
      providerRows,
      log
    )
  )

  // Layer A registration filter: an OAuth provider is registered on
  // the Better-Auth instance only if creds exist AND `authConfig.oauth`
  // has it enabled. If the admin hasn't opted in, skip registration so
  // the button stops rendering on every login page. Per-flow gating
  // (admin vs portal sign-in) happens in hooks.before/after —
  // Better-Auth's provider list is a global concept and can't be
  // partitioned per-role at the auth-instance level. Password and
  // magic-link aren't covered here (they're global Better-Auth features,
  // not entries in AUTH_PROVIDERS).
  const unifiedOAuthConfig = (workspaceSettings?.authConfig?.oauth ?? {}) as Record<
    string,
    boolean | undefined
  >

  for (const provider of getAllAuthProviders()) {
    // OIDC providers are owned by the identity_provider list above. Skip
    // them here so custom-oidc isn't re-registered as a (broken) social
    // provider once the generic-oauth sub-branch is gone.
    if (provider.type === 'generic-oauth') continue

    const creds = await getPlatformCredentials(provider.credentialType)
    if (!creds?.clientId || !creds?.clientSecret) continue
    if (!isSignInMethodEnabled(unifiedOAuthConfig, provider.id)) continue

    // Built-in social providers
    socialProviders[provider.id] = {
      ...socialProviderConfig(provider, creds),
      mapProfileToUser: mapProfileClaims,
    }
    trustedProviders.push(provider.id)
  }

  // BASE_URL is required for auth callbacks and redirects. Under pooled
  // tenancy `config.baseUrl` is the workspace's own pinned origin, and this
  // instance is cached per workspace, so the callback origin and the cookie
  // `secure` flag below follow the hostname the request arrived on.
  const baseURL = config.baseUrl
  const mcpResourceIdentifier = betterAuthMcpResource(`${baseURL}/api/mcp`)
  // Better Auth 1.7 seeds oauth_resource on plugin init. Pre-insert so a
  // Drizzle-wrapped unique from a concurrent replica cannot abort that init
  // (better-auth/better-auth#11034). Both spellings: e2e rewrites *.localhost
  // on the plugin `resource` only.
  for (const identifier of new Set([`${baseURL}/api/mcp`, mcpResourceIdentifier])) {
    await ensureMcpOauthResource({
      db: db as Parameters<typeof ensureMcpOauthResource>[0]['db'],
      table: oauthResourceTable,
      identifier,
      allowedScopes: API_KEY_SCOPES,
    })
  }
  // Authorize asks for the whole catalogue, so every client row must allow it.
  // Never throws. A failure leaves sign-in working and is retried in the
  // background by `getAuth()` (see retryClientScopeReconcile).
  if (await reconcileMcpOauthClientScopes({ db, log })) {
    pendingClientScopeReconciles.delete(AUTH_CACHE_KEY)
  } else {
    pendingClientScopeReconciles.set(AUTH_CACHE_KEY, {
      lastAttemptAt: Date.now(),
      inFlight: false,
    })
  }

  // Origin allowlist. Better Auth rejects an auth POST whose Origin is
  // absent. The list is the documented per-request callback
  // (trustedOrigins: async (request) => …) so a custom host added after
  // the first request is trusted without an auth_config_version bump.
  // The callback reads the request-scoped registry record — it does not
  // fetch on every request.

  // Per-endpoint hooks for Layer B/C enforcement. Imported lazily here
  // to keep the createAuth() module-loading dependency graph clean.
  const { hooksBefore, hooksAfter } = await import('./hooks')
  const { betterAuthIpAddressOptions } = await import('./client-ip')

  const instance = betterAuth({
    hooks: {
      before: hooksBefore,
      after: hooksAfter,
    },

    // The library's own memory storage is a module-scope Map shared by every
    // instance in the process, keyed by client IP and path — so one workspace's
    // sign-in attempts spend every other workspace's budget, and a single
    // attacker can lock out the whole fleet from one address. Supplying storage
    // takes precedence over that map entirely. Entry expiry lives in the
    // library's own window arithmetic (`lastRequest` vs the rule's window), so
    // this only has to hold and bound; the cache evicts oldest-first.
    rateLimit: {
      customStorage: workspaceRateLimitStorage,
      // Requesting a device code is unauthenticated and mints a row, so it gets
      // its own small budget per address. The rest of the device endpoints are
      // closed to HTTP (see http-disabled-paths.ts); polling uses /oauth2/token.
      customRules: {
        '/device/code': { window: 60, max: 10 },
      },
    },
    // Route the library's internal logging through pino, redacted. Without it
    // those lines bypass the app logger entirely — unstructured, uncorrelated,
    // and on a resolution failure carrying the whole user-info payload
    // including the email address.
    logger: createAuthLogger(log),
    // Use SECRET_KEY for auth signing (Better Auth defaults to BETTER_AUTH_SECRET)
    secret: activeSecretKey(),

    // Closed to HTTP, still callable in process: see http-disabled-paths.ts.
    disabledPaths: HTTP_DISABLED_AUTH_PATHS,

    database: drizzleAdapter(db, {
      provider: 'pg',
      // Pass our custom schema so Better-auth uses our TypeID column types
      schema: {
        user: userTable,
        session: sessionTable,
        account: accountTable,
        verification: verificationTable,
        oneTimeToken: oneTimeTokenTable,
        // Better-Auth expects 'workspace' name for organization-like table
        workspace: settingsTable,
        member: principalTable,
        invitation: invitationTable,
        // OAuth 2.1 Provider + JWT plugin tables
        jwks: jwksTable,
        oauthClient: oauthClientTable,
        oauthAccessToken: oauthAccessTokenTable,
        oauthRefreshToken: oauthRefreshTokenTable,
        oauthConsent: oauthConsentTable,
        oauthResource: oauthResourceTable,
        oauthClientResource: oauthClientResourceTable,
        oauthClientAssertion: oauthClientAssertionTable,
        // RFC 8628 device authorization (headless MCP / CLI sign-in)
        deviceCode: deviceCodeTable,
        // The twoFactor plugin uses model name "twoFactor"; our Drizzle
        // table is `two_factor` (snake-case). The column→field mapping
        // (camelCase plugin field → snake_case column) is handled by
        // matching column names in the table definition itself.
        twoFactor: twoFactorTable,
      },
    }),

    // Base URL for auth callbacks and redirects
    baseURL,

    // https://better-auth.com/docs/reference/security#dynamic-origin-list
    trustedOrigins: async (request) => authTrustedOrigins(request),

    // Tell Better-Auth about non-standard columns on `user` so the
    // OAuth `mapProfileToUser` return shape is allowed through and
    // written by drizzleAdapter. `imageKey` (the uploaded avatar) is
    // registered so the session's user carries it and the viewer's avatar
    // needs no read of its own; `input: false` keeps it out of what sign-up
    // and update-user accept, since only the avatar upload writes it. The
    // other custom columns (metadata, isAnonymous, twoFactorEnabled) are
    // written by other code paths (anonymous plugin / databaseHooks / direct
    // queries) and don't need to round-trip through Better-Auth's validators.
    user: {
      additionalFields: {
        locale: { type: 'string', required: false, input: false },
        imageKey: { type: 'string', required: false, input: false },
        // The language the person chose in Preferences. Carried on the
        // session's user so every page reads it with the session, no read
        // of its own; written only by the Preferences server function.
        preferredLanguage: { type: 'string', required: false, input: false },
      },
    },

    // Password auth — default sign-in method for self-hosted deployments
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
      autoSignIn: true,
      async sendResetPassword({ user, url }) {
        await sendPasswordResetLink(user, url)
      },
      resetPasswordTokenExpiresIn: 60 * 60 * 24, // 24 hours
      // A reset ends every session the account holds: whoever was signed in
      // with the old password is signed out, on every device.
      revokeSessionsOnPasswordReset: true,
      // Completing a reset proves inbox ownership (the user received and
      // used the emailed token), so mark the email verified. Password
      // signup never verifies otherwise, and an unverified local user is
      // blocked from linking OAuth/OIDC providers into their account.
      //
      // For an address that was not verified, the reset is its first proof.
      // Provider links and sessions from before it go in the same write that
      // marks it verified; the password stays, since the reset just set it.
      // `user` is the account as it stood before the reset.
      async onPasswordReset({ user }) {
        if (!user.emailVerified) {
          const { clearUnprovenAccess } = await import('./clear-unproven-access')
          await db.transaction(async (tx) => {
            // Match account verification and removal. Lock the account before its sessions.
            await tx
              .update(userTable)
              .set({ emailVerified: true, updatedAt: new Date() })
              .where(eq(userTable.id, user.id as UserId))
            await clearUnprovenAccess(tx, user.id as UserId, { keepCredential: true })
          })
          // Now proven: tickets shared with this address become theirs. After the
          // transaction, so clearing unproven access cannot take them back.
          await claimSharedTicketsOnVerify(user.id as UserId, user.email)
          const { reevaluateSegmentsForPerson } =
            await import('@/lib/server/domains/segments/segment-person-change')
          await reevaluateSegmentsForPerson(
            { userId: user.id as UserId },
            // The provider links just removed change the sign-up source.
            ['email_verified', 'signup_source'],
            'password_reset'
          )
        }
      },
    },

    // Account linking - allow users to link multiple OAuth providers to their account
    // This is needed when a user signs up with email OTP, then later signs in with GitHub/Google
    account: {
      accountLinking: {
        enabled: true,
        trustedProviders,
        // Let someone already signed in attach a provider whose address differs
        // from their account's. Without it a provider that releases no email —
        // and therefore signs people in under a placeholder address — can never
        // be linked to a real account at all, which is the population this work
        // adds.
        //
        // Safe because this gates the DELIBERATE flows only: the explicit link
        // endpoint and the account-linking API, both authorised by an existing
        // session rather than by the address. Auto-linking is untouched, since
        // it finds the user BY email and so is an address match by definition.
        allowDifferentEmails: true,
      },
    },

    // GitHub/Google OAuth via Better Auth's built-in socialProviders
    socialProviders,

    session: {
      storeSessionInDatabase: true,
      expiresIn: 60 * 60 * 24 * 7, // 7 days
      updateAge: 60 * 60 * 24, // Update session every 24 hours
      additionalFields: {
        scope: { type: 'string', required: false, input: false, defaultValue: 'dashboard' },
        // A password session issued while two-factor is required and the
        // person has not enrolled (two-factor-pending.ts). Defaults to false,
        // so the session enrolment creates is an ordinary one.
        twoFactorPending: { type: 'boolean', required: false, input: false, defaultValue: false },
      },
    },

    advanced: {
      // The client address comes from the app's own trusted resolution, never
      // from a header the client can write. See `./client-ip`.
      ipAddress: betterAuthIpAddressOptions,
      // Use TypeID format for user IDs to match our schema
      database: {
        generateId: ({ model }) => {
          if (model === 'user') {
            return generateId('user')
          }
          // For session, verification, account - use crypto random (they use text columns)
          return crypto.randomUUID()
        },
      },
      defaultCookieAttributes: {
        sameSite: 'lax',
        secure: baseURL.startsWith('https://'),
      },
    },

    // Database hooks for OAuth user creation - creates member records
    // All OAuth signups get 'user' role (portal user)
    // Team members are added via invitations only
    databaseHooks: {
      user: {
        create: {
          /**
           * `openSignup`'s backstop: the last point every Better-Auth account
           * creation passes through, whatever endpoint asked for it.
           *
           * The per-endpoint gates in `hooks.ts` and `email-signin.ts` exist
           * because they can refuse cheaply and name the reason. This exists
           * because those gates are a list, and a list is only as good as
           * whoever last added a sign-up path to it. Password, magic link,
           * one-time code, social and OIDC all funnel here.
           */
          before: guardBetterAuthUserCreation,
          after: async (user) => {
            // Cast user.id to the branded TypeID type for database operations
            const userId = user.id as ReturnType<typeof generateId<'user'>>

            const isAnonymous = (user as Record<string, unknown>).isAnonymous === true
            const displayName = isAnonymous
              ? await (async () => {
                  const { generateAnonymousName } = await import('@/lib/shared/anonymous-names')
                  return generateAnonymousName(user.id)
                })()
              : (accountDisplayName(user.name, user.email) ?? user.name)
            // Race-safe lazy create (the factory's onConflictDoNothing subsumes
            // the prior explicit findFirst guard). Always 'user' — team access is
            // via invitations only.
            const { principal: createdPrincipal, created } = await ensurePrincipalForUser({
              userId,
              role: 'user',
              type: isAnonymous ? 'anonymous' : 'user',
              displayName,
              avatarUrl: isAnonymous ? null : (user.image ?? null),
              avatarKey: isAnonymous
                ? null
                : ((user as Record<string, unknown>).imageKey as string | null),
            })
            if (created) {
              log.info(
                { user_id: user.id, role: 'user', type: isAnonymous ? 'anonymous' : 'user' },
                'created principal record'
              )
              // Changelog auto-subscribe touchpoint (Changelog Settings §2):
              // "first portal interaction" — a brand-new portal account,
              // covering password/magic-link/OAuth/OTP signup in one place.
              // Anonymous placeholder accounts are skipped (no real email yet).
              if (!isAnonymous) {
                const { ensureAutoSubscribed } =
                  await import('@/lib/server/domains/changelog/changelog-subscription.service')
                const { logSettingsReadError } =
                  await import('@/lib/server/domains/settings/settings-log')
                ensureAutoSubscribed(createdPrincipal.id as PrincipalId).catch((err) =>
                  logSettingsReadError(log, err, 'failed to auto-subscribe to changelog on signup')
                )
                // Tickets shared with this address before they had an account
                // (a lead we minted) become theirs, once the address is proven.
                if (user.emailVerified) await claimSharedTicketsOnVerify(userId, user.email)
                // `ensurePrincipalForUser` has already re-evaluated the new
                // person's dynamic segments (an email domain, say), so a
                // portal one of them opens is open on this first visit.
              }
            }
          },
        },
        update: {
          /**
           * Better Auth's own user writes: email verification, a changed
           * email, a renamed account, two-factor. The hook gets the updated
           * row but not what changed, so it re-evaluates the segments that
           * read any field Better Auth can change. It runs after the commit,
           * and none of these writes happen on an ordinary sign-in.
           */
          after: async (updated) => {
            const { reevaluateSegmentsForPerson } =
              await import('@/lib/server/domains/segments/segment-person-change')
            await reevaluateSegmentsForPerson(
              { userId: updated.id as UserId },
              ['email', 'email_verified', 'name'],
              'auth_update'
            )
          },
        },
      },
      account: {
        // A sign-up source rule reads a person's earliest account, so linking
        // or unlinking a provider can change what they match.
        create: {
          after: async (linked) => {
            const { reevaluateSegmentsForPerson } =
              await import('@/lib/server/domains/segments/segment-person-change')
            await reevaluateSegmentsForPerson(
              { userId: linked.userId as UserId },
              ['signup_source'],
              'account_link'
            )
          },
        },
        delete: {
          after: async (unlinked) => {
            const { reevaluateSegmentsForPerson } =
              await import('@/lib/server/domains/segments/segment-person-change')
            await reevaluateSegmentsForPerson(
              { userId: unlinked.userId as UserId },
              ['signup_source'],
              'account_unlink'
            )
          },
        },
      },
      session: {
        create: {
          before: async (sessionData, context) => {
            const scoped = await assignSessionScope(sessionData, context)
            if (!(await shouldIssuePendingSession(sessionData, context))) return scoped
            return { data: { ...(scoped?.data ?? sessionData), twoFactorPending: true } }
          },
        },
        update: {
          // A carried session's family rows move with its expiry
          // (section-session-family.ts).
          after: async (updated) => {
            const { followSessionExpiry } = await import('./section-session-family')
            await followSessionExpiry(updated)
          },
        },
      },
    },

    plugins: [
      // magicLink + emailOTP plugins stash tokens; callers in
      // auth/email-signin.ts and auth/magic-link-mint.ts drain the
      // stashes and ship their own email templates.
      magicLink({
        async sendMagicLink({ email, token }) {
          storeMagicLinkToken(email, token)
        },
        // 10 min matches the OTP expiry + the user-facing claim in the
        // sign-in email. Bootstrap claim URLs need a longer window —
        // see `extendMagicLinkExpiry` in `magic-link-mint.ts` which
        // pushes their verification row out to 7 days post-mint.
        expiresIn: 60 * 10,
        disableSignUp: false,
      }),

      emailOTP({
        async sendVerificationOTP({ email, otp, type }) {
          // Sign-in codes are never sent from here: this app composes the code
          // and a magic link into one email of its own. Reaching this branch
          // means the routed endpoint was called directly, so the code is
          // stashed to expire rather than mailed under the wrong template.
          if (type === 'sign-in') {
            storeOTP('sign-in', email, otp)
            return
          }

          // A password-reset code is a capability: it is redeemable for a new
          // password, so it must not go out under "Confirm your email" copy,
          // and it must not reach an address this flow did not verify. Nothing
          // wires it here today (the app uses core `requestPasswordReset`), and
          // this refuses loudly rather than mailing the wrong thing if
          // something ever does.
          if (type === 'forget-password') {
            throw new Error(
              'forget-password OTP is not wired through emailOTP; use requestPasswordReset'
            )
          }

          // `email-verification` (adding a first address) and `change-email`
          // (moving to a new one) both mean the same thing to the recipient:
          // prove you hold this address.
          const { sendVerifyAddressCode } = await import('./verify-address-email')
          await sendVerifyAddressCode(email, otp)
        },
        otpLength: 6,
        expiresIn: 600,
        // Changing an address is a two-step proof, but `verifyCurrentEmail` is a
        // static boolean and turning it on would demand a code at an address
        // that cannot receive one — locking out exactly the people whose
        // provider releases no email. The current-address step is therefore
        // enforced conditionally in the server function instead.
        changeEmail: { enabled: true, verifyCurrentEmail: false },
      }),

      // One-time token plugin for cross-domain session transfer.
      // expiresIn is in MINUTES (the plugin multiplies by 60 000 ms internally).
      // 10 min: the OTT sign-in flow needs more headroom than the default —
      // the user may take time between clicking the widget CTA and the portal
      // page loading (slow connection, tab restore, etc.).
      oneTimeToken({
        expiresIn: 10,
      }),

      // JWT plugin: signs access tokens, exposes /api/auth/jwks for verification.
      // Its `set-auth-jwt` header on `/get-session` is set by `hooksAfter`
      // instead, and only for a request that came over the wire: the plugin's
      // own hook signed one for every in-process session read too.
      jwt({ disableSettingJwtHeader: true }),

      // MCP authorization server (`mcp()` replaces `oauthProvider()` — do not
      // register both). Tokens are audience-bound to `/api/mcp`.
      mcp({
        loginPage: '/auth/login',
        consentPage: CONSENT_START_PATH,
        resource: mcpResourceIdentifier,
        allowDynamicClientRegistration: allowClientRegistration,
        allowUnauthenticatedClientRegistration: true,
        scopes: [...MCP_AS_SCOPES],
        // Baseline capability set stored on every dynamically registered (DCR)
        // and discovered (CIMD) client: Better Auth persists the union of this
        // and `clientRegistrationAllowedScopes`. The full catalogue, so a later
        // step-up authorize can ask for writes. What a token may do stays
        // bounded by the person's consent. CIMD clients never reach the
        // register interceptor in `routes/api/auth/$.ts`, so this is what
        // sets theirs.
        clientRegistrationDefaultScopes: [...MCP_AS_SCOPES],
        clientRegistrationAllowedScopes: [...MCP_AS_SCOPES],
        resources: [
          {
            identifier: `${baseURL}/api/mcp`,
            allowedScopes: [...API_KEY_SCOPES],
          },
        ],
        // DCR clients otherwise get `invalid_target` (1.7 defaults this on).
        enforcePerClientResources: false,
        clientRegistrationDefaultResources: [`${baseURL}/api/mcp`],
        clientRegistrationAllowedResources: [`${baseURL}/api/mcp`],
        customAccessTokenClaims: async ({ user }) => {
          if (!user?.id) return {}
          const p = await db.query.principal.findFirst({
            where: eq(principalTable.userId, user.id as ReturnType<typeof generateId<'user'>>),
            columns: { id: true, role: true },
          })
          return {
            principalId: p?.id,
            role: p?.role ?? 'user',
            name: user.name,
            email: user.email,
          }
        },
      }),

      // Client ID Metadata Documents: an MCP client may use an HTTPS URL as
      // its client_id instead of registering. Must follow `mcp()`. DCR above
      // stays for clients without CIMD. The workspace's registration switch
      // covers both: when it is off, no new CIMD client is accepted and
      // `client_id_metadata_document_supported` is not advertised, while
      // clients stored earlier keep working. See ./cimd.ts for the fetch
      // transport and policy.
      mcpCimdPlugin({ allowNewClients: allowClientRegistration }),

      // RFC 8628 device authorization grant on the same OAuth server: a
      // headless client asks `/device/code`, the person approves the code at
      // `/device` in a browser, and the client polls `/oauth2/token` with the
      // device_code grant. Must follow `mcp()`, which supplies the provider.
      oauthDeviceAuthorization({
        verificationUri: '/device',
        expiresIn: '10m',
        interval: '5s',
      }),

      // Generic OAuth plugin for custom OIDC providers (Okta, Auth0, Keycloak, etc.)
      ...(genericOAuthConfigs.length > 0 ? [genericOAuth({ config: genericOAuthConfigs })] : []),

      // Anonymous authentication plugin — enables voting without sign-up
      anonymous({
        emailDomainName: ANON_EMAIL_DOMAIN,
        disableDeleteAnonymousUser: true, // we handle cleanup ourselves to avoid cascade-deleting sessions
        async onLinkAccount({ anonymousUser, newUser }) {
          const anonUserId = anonymousUser.user.id as UserId
          const newUserId = newUser.user.id as UserId

          // Check if the new user is a freshly created account or an existing one
          const [existingPrincipal, anonPrincipal] = await Promise.all([
            db.query.principal.findFirst({ where: eq(principalTable.userId, newUserId) }),
            db.query.principal.findFirst({ where: eq(principalTable.userId, anonUserId) }),
          ])
          const isExistingUser = existingPrincipal && existingPrincipal.type !== 'anonymous'

          if (isExistingUser) {
            // SIGN-IN to existing account: transfer anonymous activity to the existing user,
            // then clean up the anonymous user.
            let merged = false
            if (anonPrincipal) {
              const { mergeAnonymousToIdentified } = await import('./merge-anonymous')
              merged = await mergeAnonymousToIdentified({
                anonPrincipalId: anonPrincipal.id as PrincipalId,
                targetPrincipalId: existingPrincipal.id as PrincipalId,
                anonUserId,
                anonDisplayName: anonPrincipal.displayName || 'Anonymous',
                targetDisplayName: newUser.user.name || 'User',
              })
            }

            log.info(
              { anon_user_id: anonUserId, existing_user_id: newUserId },
              merged
                ? 'linked anonymous user to existing account'
                : 'skipped linking anonymous user to existing account'
            )
          } else {
            // SIGN-UP (new account): keep the anonymous user, absorb the new
            // user into it. The absorb shares the principal re-point registry
            // and factory teardown with the sign-in merge above.
            const newImage =
              ((newUser.user as Record<string, unknown>).image as string | null) ?? null

            const { absorbSignupIntoAnonymous } = await import('./merge-anonymous')
            const { cacheKeysToBust } = await absorbSignupIntoAnonymous({
              anonUserId,
              anonPrincipalId: anonPrincipal ? (anonPrincipal.id as PrincipalId) : null,
              newUserId,
              newUserPrincipalId: existingPrincipal ? (existingPrincipal.id as PrincipalId) : null,
              name: newUser.user.name,
              email: newUser.user.email,
              image: newImage,
              // A sign-in by email alone gives no name: show one from the
              // address before the visitor's generated name, never "Anonymous".
              displayName:
                accountDisplayName(newUser.user.name, newUser.user.email) ??
                (anonPrincipal?.displayName || anonymousUser.user.name),
            })

            // The principal's `type` flipped from 'anonymous' → 'user'; drop
            // any cached entry so the next SSR render reads the new value.
            const { cacheDel } = await import('@/lib/server/cache')
            await cacheDel(...cacheKeysToBust)

            log.info(
              { anon_user_id: anonUserId, deleted_user_id: newUserId },
              'linked anonymous user to new account'
            )
          }
        },
      }),

      // Bearer token plugin — converts Authorization: Bearer headers to session lookups.
      // Used by the widget iframe which can't set cookies in cross-origin contexts.
      bearer(),

      // TOTP-based 2FA. Adds /two-factor/enable, /two-factor/verify, etc.
      // No UI yet — surfaced in user profile + sign-in challenge in
      // subsequent tasks.
      twoFactor({
        issuer: 'Quackback',
        totpOptions: {
          period: 30,
          digits: 6,
        },
      }),

      // TanStack Start cookie management plugin (must be last)
      tanstackStartCookies(),
    ],
  })

  return { instance, authConfigVersion: workspaceSettings?.settings?.authConfigVersion ?? 0 }
}

/**
 * Get the auth instance (lazy-initialized).
 *
 * Cross-pod invalidation: every call reads the cached settings row's
 * `authConfigVersion` (read once per request, and reused by a process for
 * up to `SETTINGS_LOCAL_TTL_MS`). If the cached _auth was built against an
 * older version, drop it and rebuild. A write on pod A therefore reaches
 * pod B within that window of pod A's commit, and pod A at once. The
 * version is bumped by `bumpAuthConfigVersionInTx` from every
 * auth-instance-affecting write path.
 */
export async function getAuth(): Promise<AuthInstance> {
  const instance = authInstances.get(AUTH_CACHE_KEY)
  const builtVersion = authConfigVersions.get(AUTH_CACHE_KEY)
  // Skip the version check when no instance is cached yet — the build
  // path below records the version after creation.
  if (instance && builtVersion !== undefined) {
    const { getWorkspaceSettings } = await import('@/lib/server/domains/settings/settings.service')
    const t = await getWorkspaceSettings()
    const current = t?.settings?.authConfigVersion
    if (typeof current === 'number' && current !== builtVersion) {
      // Concurrent callers all see the same stale instance; only the first
      // drops it and rebuilds. The rest take what that rebuild installed, or
      // join it while it is still in flight, rather than starting another.
      if (authInstances.get(AUTH_CACHE_KEY) === instance) {
        resetAuth()
        return buildAuth()
      }
      return authInstances.get(AUTH_CACHE_KEY) ?? buildAuth()
    }
    retryClientScopeReconcile()
    return instance
  }
  if (!instance) return buildAuth()
  retryClientScopeReconcile()
  return instance
}

/**
 * Try a failed MCP client scope reconcile again, in the background.
 *
 * Runs from the cached-instance path, so the request that starts it is not held
 * by it and the instance is not rebuilt. At most one attempt runs at a time per
 * workspace, and a new one starts only a minute after the last. Once an attempt
 * succeeds the workspace is no longer pending and nothing runs again.
 */
function retryClientScopeReconcile(): void {
  const pending = pendingClientScopeReconciles.get(AUTH_CACHE_KEY)
  if (!pending || pending.inFlight) return
  if (Date.now() - pending.lastAttemptAt < CLIENT_SCOPE_RECONCILE_RETRY_MS) return
  pending.inFlight = true
  pending.lastAttemptAt = Date.now()
  void import('@/lib/server/db')
    .then(({ db }) => reconcileMcpOauthClientScopes({ db, log }))
    .catch((err) => {
      log.warn({ err }, 'could not retry the MCP client scope reconcile')
      return false
    })
    .then((reconciled) => {
      // A rebuild that reconciled in the meantime replaced or cleared the entry.
      if (pendingClientScopeReconciles.get(AUTH_CACHE_KEY) !== pending) return
      if (reconciled) pendingClientScopeReconciles.delete(AUTH_CACHE_KEY)
      else {
        pending.inFlight = false
        pending.lastAttemptAt = Date.now()
      }
    })
}

/** Join the workspace's build in flight, or start one. */
function buildAuth(): Promise<AuthInstance> {
  const inFlight = authBuilds.get(AUTH_CACHE_KEY)
  if (inFlight) return inFlight
  // Built from the configured origin: the instance outlives this request, so
  // a per-request base URL override must not leak into it.
  const build: Promise<AuthInstance> = runWithoutBaseUrlOverride(() => createAuth())
    .then((built) => {
      // A reset while this was building means it was built from a config that
      // has since changed: serve it to the callers already waiting on it, but
      // do not install it.
      if (authBuilds.get(AUTH_CACHE_KEY) === build) {
        authInstances.set(AUTH_CACHE_KEY, built.instance)
        authConfigVersions.set(AUTH_CACHE_KEY, built.authConfigVersion)
      }
      return built.instance
    })
    .finally(() => {
      if (authBuilds.get(AUTH_CACHE_KEY) === build) authBuilds.delete(AUTH_CACHE_KEY)
    })
  authBuilds.set(AUTH_CACHE_KEY, build)
  return build
}

/**
 * Reset the active workspace's auth instance so it's re-created on next access.
 * Call after changing auth provider credentials in the DB.
 */
export function resetAuth(): void {
  authInstances.delete(AUTH_CACHE_KEY)
  authConfigVersions.delete(AUTH_CACHE_KEY)
  authBuilds.delete(AUTH_CACHE_KEY)
}

// Export a proxy object that lazily initializes auth on first access
// This maintains backwards compatibility with `auth.api.getSession()` style calls
export const auth = {
  get api() {
    // Create a proxy for the API that awaits initialization
    return new Proxy({} as AuthInstance['api'], {
      get(_, prop) {
        return async (...args: unknown[]) => {
          const authInstance = await getAuth()
          const api = authInstance.api as Record<string, (...args: unknown[]) => unknown>
          const { withTrustedClientIpArgs } = await import('./client-ip')
          return api[prop as string](...withTrustedClientIpArgs(args))
        }
      },
    })
  },
  async handler(request: Request) {
    const url = new URL(request.url)
    const isMagicLink = url.pathname.includes('magic-link')
    if (isMagicLink) {
      log.debug({ method: request.method, path: url.pathname }, 'magic-link request')
    }
    const authInstance = await getAuth()
    const { withTrustedClientIpRequest } = await import('./client-ip')
    const response = await authInstance.handler(withTrustedClientIpRequest(request))
    if (isMagicLink) {
      log.debug({ status: response.status }, 'magic-link response')
    }
    return response
  },
}

export type Auth = AuthInstance

// Role-based access control

export { type Role, isTeamMember, isAdmin } from '@/lib/shared/roles'

import type { Role } from '@/lib/shared/roles'
import { ANON_EMAIL_DOMAIN } from '@/lib/shared/anonymous-email'
import { mapProfileClaims } from '@/lib/server/auth/map-profile-claims'
import { createAuthLogger } from '@/lib/server/auth/auth-logger-adapter'
import { stashResolvedClaims } from '@/lib/server/auth/resolved-claims-stash'

/** Check if role is in allowed list: canAccess('admin', ['admin']) → true */
export function canAccess(role: Role, allowed: Role[]): boolean {
  return allowed.includes(role)
}

/**
 * Hand the tickets shared with a verified address over to its new account
 * (ticket-sharing.service). Best-effort: a failure must never fail sign-up.
 */
async function claimSharedTicketsOnVerify(userId: UserId, email: string): Promise<void> {
  try {
    const { db: database, principal: principalTable, eq: equals } = await import('@/lib/server/db')
    const [row] = await database
      .select({ id: principalTable.id })
      .from(principalTable)
      .where(equals(principalTable.userId, userId))
      .limit(1)
    if (!row) return
    const { claimSharedTicketsForVerifiedEmail } =
      await import('@/lib/server/domains/tickets/ticket-sharing.service')
    await claimSharedTicketsForVerifiedEmail(row.id as PrincipalId, email)
  } catch (err) {
    log.warn({ err, user_id: userId }, 'claiming shared tickets failed')
  }
}
