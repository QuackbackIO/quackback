/**
 * Last-sign-in-method lockout guard (server side).
 *
 * The UI disables the "remove"/"disable" affordances when a provider is the
 * only working sign-in method, but the server functions are the real
 * chokepoint — a direct API call must not be able to strip the workspace of
 * its last way in. `deleteIdentityProviderFn` and the disable path of
 * `upsertIdentityProviderFn` call {@link checkIsOnlyWorkingSignInMethod} and
 * refuse the mutation when it returns true.
 *
 * Auth on this branch is UNIFIED — one set of sign-in methods for everyone,
 * stored in `authConfig.oauth`, and any registered OIDC provider usable by
 * every role. "Working" reads the single unified config:
 *   - password   — `oauth.password !== false` (absent ⇒ on).
 *   - magic link — `oauth.magicLink === true` (absent ⇒ off, opt-in) AND email delivery is wired.
 *   - social     — `oauth[id] === true` (absent ⇒ off, opt-in) AND its credentials are saved.
 *   - identity provider — registered (tier on + enabled + secret saved).
 *   - email links in place of an identity provider — enabled + secret saved
 *     but tier off (`effectiveSignInMethods`), with email delivery wired.
 *
 * The one-off checks above read, then the caller writes, with no lock between
 * them, so they only refuse early. The rule itself is judged again by every
 * write that can take a method away, inside that write's transaction and
 * under the settings row lock, on the stored config, identity providers and
 * saved credentials as that transaction reads them (no cache):
 *   - an auth-config save passes a {@link signInMethodGuard} to
 *     `updateAuthConfig`;
 *   - removing a social provider's credentials deletes them and turns the
 *     provider off in one transaction, judged by the same guard;
 *   - removing, disabling, or clearing the secret of an identity provider
 *     runs an {@link identityProviderRemovalGuard} after its write.
 * Each takes the settings row lock after touching its own row, the order the
 * credential and identity-provider writes already take them in. Whichever of
 * two such writes gets the lock second sees the other's committed change, so
 * two writes cannot together reach a state each would be refused alone.
 * `/auth/recovery` remains the documented break-glass.
 */

import type { IdentityProviderId } from '@quackback/ids'
import type { Transaction } from '@/lib/server/db'
import type { IdentityProvider } from '@/lib/server/domains/settings/identity-providers.service'
import { effectiveSignInMethods, isSignInMethodEnabled } from '@/lib/shared/signin-methods'

export interface WorkingMethodInputs {
  /** Whether single sign-on is live (`isSsoLive`: the `customOidcProvider`
   *  tier feature is on). The runtime only registers OIDC providers when it
   *  is, so a tier-off workspace has no working IdP however many are enabled +
   *  configured; email links stand in for them instead. */
  tierEnabled: boolean
  /** Every identity provider with its enabled + configured (secret saved) state. */
  providers: ReadonlyArray<{ id: string; enabled: boolean; configured: boolean }>
  /** The unified workspace sign-in config — `authConfig.oauth`. */
  oauth: Record<string, boolean | undefined>
  /** Whether an outbound transport is wired (gates magic-link usability). */
  emailConfigured: boolean
  /** Social provider ids to consider (e.g. google, github). */
  socialIds: readonly string[]
  /** Social provider ids whose credentials are saved. */
  configuredSocialIds: ReadonlySet<string>
}

export interface SignInMethodSnapshot extends WorkingMethodInputs {
  /** The identity provider being removed or disabled. */
  targetIdpId: string
}

/**
 * Pure decision: does the workspace have AT LEAST ONE working sign-in method?
 * (a registered IdP, password, magic-link with email, or a social with creds).
 * Backs both the "is this the only method" guard and the built-in-disable
 * backstop.
 */
export function hasAnyWorkingSignInMethod(snap: WorkingMethodInputs): boolean {
  const providersConfigured = snap.providers.some((p) => p.enabled && p.configured)
  // Registered IdP — enabled + configured + tier on.
  if (snap.tierEnabled && providersConfigured) return true
  // The methods in force, not just the stored ones: email links stand in for
  // an IdP the tier does not register.
  const oauth = effectiveSignInMethods({
    stored: snap.oauth,
    ssoLive: snap.tierEnabled,
    providersConfigured,
  })
  // Password — enabled (absent ⇒ on), matching the runtime gate.
  if (isSignInMethodEnabled(oauth, 'password')) return true
  // Magic link — opt-in (absent ⇒ off) AND email delivery wired (else rejected).
  if (isSignInMethodEnabled(oauth, 'magicLink') && snap.emailConfigured) return true
  // Social — opt-in (absent ⇒ off) AND its credentials are saved.
  for (const id of snap.socialIds) {
    if (isSignInMethodEnabled(oauth, id) && snap.configuredSocialIds.has(id)) return true
  }
  return false
}

/**
 * Pure decision: is the workspace reachable ONLY through an identity provider?
 * True when at least one IdP works and no password, magic link, or social does.
 *
 * This is the second route to SSO-only, and it used to be the unguarded one.
 * Per-domain enforcement demands a break-glass recovery code before it will
 * turn on, but turning off password + magic link on the sign-in methods tab
 * reaches the same end state and was gated only by "at least one method
 * survives". A provider whose email addresses are placeholders can never pass
 * domain verification, so this path is the ONLY way such a workspace becomes
 * SSO-only — which made it exactly the wrong one to leave unguarded.
 */
export function isSsoOnlySignIn(snap: WorkingMethodInputs): boolean {
  const anyProviderWorks = snap.tierEnabled && snap.providers.some((p) => p.enabled && p.configured)
  if (!anyProviderWorks) return false

  // Take the providers out of the picture — matching how isOnlyWorkingSignInMethod
  // below drops just its target — and ask whether anything else is still a way in.
  return !hasAnyWorkingSignInMethod({ ...snap, providers: [] })
}

/**
 * Pure decision: is the target identity provider the workspace's ONLY working
 * sign-in method? True only when it's working and nothing else is — so removing
 * or disabling it would lock the workspace out.
 */
export function isOnlyWorkingSignInMethod(snap: SignInMethodSnapshot): boolean {
  const target = snap.providers.find((p) => p.id === snap.targetIdpId)
  // Disabled or no secret → it contributes nothing, so removing it can't cause
  // a lockout.
  if (!target?.enabled || !target.configured) return false

  // It contributes either as a registered IdP (tier on) or, with the tier off,
  // by keeping the email links that stand in for single sign-on. Either way it
  // is the only way in iff something works now and nothing does once it's gone.
  return (
    hasAnyWorkingSignInMethod(snap) &&
    !hasAnyWorkingSignInMethod({
      ...snap,
      providers: snap.providers.filter((p) => p.id !== snap.targetIdpId),
    })
  )
}

/**
 * Gather the live {@link WorkingMethodInputs} from the DB / settings layers,
 * with the given `oauth` config. Server-only; dynamic imports keep the pure
 * functions above importable from a test without pulling in those layers.
 */
async function gatherWorkingMethodInputs(
  oauth: Record<string, boolean | undefined>,
  knownProviders?: IdentityProvider[]
): Promise<WorkingMethodInputs> {
  const { getConfiguredIntegrationTypes } =
    await import('@/lib/server/domains/platform-credentials/platform-credential.service')
  const { listIdentityProviders } =
    await import('@/lib/server/domains/settings/identity-providers.service')
  const { isSsoLive } = await import('@/lib/server/auth/registered-providers')
  const { isEmailConfigured } = await import('@quackback/email')
  const { AUTH_PROVIDERS } = await import('@/lib/server/auth/auth-providers')

  const [configuredTypes, providers, ssoLive] = await Promise.all([
    getConfiguredIntegrationTypes(),
    knownProviders ?? listIdentityProviders(),
    isSsoLive(),
  ])

  const socials = socialProviders(AUTH_PROVIDERS)
  return {
    tierEnabled: ssoLive,
    providers: providers.map((p) => ({ id: p.id, enabled: p.enabled, configured: p.configured })),
    oauth,
    emailConfigured: isEmailConfigured(),
    socialIds: socials.map((p) => p.id),
    configuredSocialIds: new Set(
      socials.filter((p) => configuredTypes.has(p.credentialType)).map((p) => p.id)
    ),
  }
}

type SocialProvider = { id: string; credentialType: string }

function socialProviders<T extends SocialProvider & { type?: string }>(all: readonly T[]): T[] {
  return all.filter((p) => p.type !== 'generic-oauth')
}

/**
 * The identity providers and saved sign-in credentials as `tx` reads them.
 * Straight from the tables, past every cache, so a write holding the settings
 * row lock sees what every other such write committed before it got the lock.
 * Sign-in (`auth_*`) credentials are always stored in the database, whatever
 * source serves the integration credentials.
 */
async function readSignInRows(
  tx: Transaction,
  socials: readonly SocialProvider[]
): Promise<{
  rows: {
    providers: Array<WorkingMethodInputs['providers'][number] & { registrationId: string }>
    configuredSocialIds: WorkingMethodInputs['configuredSocialIds']
  }
  credentialTypes: Set<string>
}> {
  const { identityProvider, integrationPlatformCredentials } = await import('@/lib/server/db')
  const { AUTH_CREDENTIAL_PREFIX } = await import('@/lib/server/auth/auth-providers')
  const credentialRows = await tx
    .select({ type: integrationPlatformCredentials.integrationType })
    .from(integrationPlatformCredentials)
  const credentialTypes = new Set(credentialRows.map((r) => r.type))
  const providerRows = await tx
    .select({
      id: identityProvider.id,
      registrationId: identityProvider.registrationId,
      enabled: identityProvider.enabled,
    })
    .from(identityProvider)
  return {
    rows: {
      providers: providerRows.map((p) => ({
        id: p.id,
        registrationId: p.registrationId,
        enabled: p.enabled,
        configured: credentialTypes.has(`${AUTH_CREDENTIAL_PREFIX}${p.registrationId}`),
      })),
      configuredSocialIds: new Set(
        socials.filter((p) => credentialTypes.has(p.credentialType)).map((p) => p.id)
      ),
    },
    credentialTypes,
  }
}

/** Server entry point for {@link isOnlyWorkingSignInMethod} — gathers the live
 *  snapshot (current `authConfig.oauth`) and applies the pure check. */
export async function checkIsOnlyWorkingSignInMethod(
  targetIdpId: IdentityProviderId,
  /** Pre-loaded provider list to reuse when the caller already has it
   *  (e.g. the upsert path), avoiding a second `listIdentityProviders()`. */
  knownProviders?: IdentityProvider[]
): Promise<boolean> {
  const { getWorkspaceSettings } = await import('@/lib/server/domains/settings/settings.service')
  const workspace = await getWorkspaceSettings()
  const inputs = await gatherWorkingMethodInputs(
    (workspace?.authConfig?.oauth ?? {}) as Record<string, boolean | undefined>,
    knownProviders
  )
  return isOnlyWorkingSignInMethod({ ...inputs, targetIdpId })
}

/**
 * Would applying `proposedOauth` (the merged result of a built-in/social config
 * change) leave the workspace with NO working sign-in method? Backs the
 * server-side backstop on `updateAuthConfigFn` — a direct API call must not be
 * able to disable the last way in.
 */
export async function wouldLeaveNoWorkingSignInMethod(
  proposedOauth: Record<string, boolean | undefined>
): Promise<boolean> {
  const inputs = await gatherWorkingMethodInputs(proposedOauth)
  return !hasAnyWorkingSignInMethod(inputs)
}

/**
 * Both sign-in-method verdicts for a proposed config, from ONE snapshot.
 *
 * The auth-config save needs both, and `gatherWorkingMethodInputs` runs an
 * uncached `listIdentityProviders()` — two full-table reads — so asking the two
 * questions separately doubled that on the normal save path for no reason.
 */
export async function evaluateProposedSignInMethods(
  proposedOauth: Record<string, boolean | undefined>
): Promise<{ leavesNoMethod: boolean; leavesSsoOnly: boolean }> {
  return judgeSignInMethods(await gatherWorkingMethodInputs(proposedOauth))
}

function judgeSignInMethods(inputs: WorkingMethodInputs): {
  leavesNoMethod: boolean
  leavesSsoOnly: boolean
} {
  return {
    leavesNoMethod: !hasAnyWorkingSignInMethod(inputs),
    // Judged as if single sign-on were live. With it off, email links stand in
    // and nobody is locked out today, but the stored setting is what the
    // workspace becomes the moment it is live again, so reaching SSO-only
    // must still demand break-glass.
    leavesSsoOnly: isSsoOnlySignIn({ ...inputs, tierEnabled: true }),
  }
}

/**
 * The sign-in method rules for a write that changes `authConfig.oauth`.
 * Everything but the proposed `oauth` map is read once, up front. Called
 * without a transaction, the check judges that snapshot. Called with the
 * write's transaction once it holds the settings row lock, it reads the
 * identity providers and saved credentials again through it, never through
 * the shared pool (where it could wait on itself). Throws when no working
 * method is left, or when the config is SSO-only and no break-glass recovery
 * code exists.
 */
export type SignInMethodGuard = (
  proposedOauth: Record<string, boolean | undefined>,
  lockedTx?: Transaction
) => Promise<void>

export async function signInMethodGuard(
  /** What the write does, for the refusal's wording: switch methods off, or
   *  remove a provider's credentials. */
  action: 'disable' | 'removeCredentials' = 'disable'
): Promise<SignInMethodGuard> {
  const { AUTH_PROVIDERS } = await import('@/lib/server/auth/auth-providers')
  const socials = socialProviders(AUTH_PROVIDERS)
  const inputs = await gatherWorkingMethodInputs({})
  const { ConflictError } = await import('@/lib/shared/errors')
  // Only a working identity provider can make a config SSO-only, so the
  // break-glass precondition is asked only when one exists, and its refusal
  // kept for a config that turns out SSO-only.
  let noBreakGlass: unknown = null
  if (inputs.providers.some((p) => p.enabled && p.configured)) {
    await assertBreakGlassAvailable().catch((error: unknown) => {
      noBreakGlass = error
    })
  }
  return async (proposedOauth, lockedTx) => {
    const stored = lockedTx ? (await readSignInRows(lockedTx, socials)).rows : {}
    const { leavesNoMethod, leavesSsoOnly } = judgeSignInMethods({
      ...inputs,
      ...stored,
      oauth: proposedOauth,
    })
    if (leavesNoMethod) {
      throw new ConflictError(
        'LAST_SIGN_IN_METHOD',
        action === 'removeCredentials'
          ? 'Removing these credentials would remove the last working sign-in method. Turn on another method first.'
          : 'Cannot disable the last enabled sign-in method. Enable another method first.'
      )
    }
    // Second route to an SSO-only workspace. Per-domain enforcement already
    // demands a break-glass recovery code; disabling password + magic link
    // reaches the same end state, so it must demand the same thing.
    if (leavesSsoOnly && noBreakGlass) throw noBreakGlass
  }
}

/**
 * The keep-one-method rule for a write that removes or disables an identity
 * provider, or clears its secret. Call it inside that write's transaction,
 * after the write and after the write has updated the settings row: it locks
 * that row (a no-op once held) and reads the stored sign-in config, the
 * identity providers and the saved credentials through the transaction.
 * `target` is the provider as it stood before the write; a field left out is
 * taken as the transaction reads it. Without an `id`, the provider is found by
 * its `registrationId` through the transaction, and there is nothing to judge
 * when none is there. Throws `LAST_SIGN_IN_METHOD` when the provider was the
 * workspace's only working sign-in method, rolling the write back.
 */
export type IdentityProviderRemovalGuard = (
  lockedTx: Transaction,
  target: { id?: string; registrationId: string; enabled?: boolean; configured?: boolean }
) => Promise<void>

export async function identityProviderRemovalGuard(
  action: 'remove' | 'disable'
): Promise<IdentityProviderRemovalGuard> {
  const { AUTH_PROVIDERS, AUTH_CREDENTIAL_PREFIX } =
    await import('@/lib/server/auth/auth-providers')
  const { ConflictError } = await import('@/lib/shared/errors')
  const socials = socialProviders(AUTH_PROVIDERS)
  const inputs = await gatherWorkingMethodInputs({})
  return async (lockedTx, target) => {
    const { settings } = await import('@/lib/server/db')
    const [row] = await lockedTx
      .select({ authConfig: settings.authConfig })
      .from(settings)
      .limit(1)
      .for('update')
    const { rows, credentialTypes } = await readSignInRows(lockedTx, socials)
    const id =
      target.id ?? rows.providers.find((p) => p.registrationId === target.registrationId)?.id
    if (!id) return
    const now = rows.providers.find((p) => p.id === id)
    const before = {
      id,
      enabled: target.enabled ?? now?.enabled ?? false,
      configured:
        target.configured ??
        credentialTypes.has(`${AUTH_CREDENTIAL_PREFIX}${target.registrationId}`),
    }
    const onlyMethod = isOnlyWorkingSignInMethod({
      ...inputs,
      ...rows,
      oauth: storedOauth(row?.authConfig ?? null),
      providers: [...rows.providers.filter((p) => p.id !== id), before],
      targetIdpId: id,
    })
    if (onlyMethod) {
      throw new ConflictError(
        'LAST_SIGN_IN_METHOD',
        `Cannot ${action} the only enabled sign-in method. Enable another method first.`
      )
    }
  }
}

function storedOauth(authConfig: string | null): Record<string, boolean | undefined> {
  if (!authConfig) return {}
  try {
    const parsed = JSON.parse(authConfig) as { oauth?: unknown } | null
    const oauth = parsed?.oauth
    return oauth && typeof oauth === 'object' ? (oauth as Record<string, boolean | undefined>) : {}
  } catch {
    return {}
  }
}

/**
 * THE break-glass precondition for reaching an SSO-only workspace, shared by
 * both routes that can get there: per-domain enforcement and the sign-in
 * methods save. Throws when no active recovery code exists.
 *
 * Deliberately one function rather than a copied check. Two implementations of
 * one rule in two code paths is the failure this branch exists to remove, and
 * a duplicate here would drift the same way.
 */
export async function assertBreakGlassAvailable(): Promise<void> {
  const { hasActiveRecoveryCodes } = await import('@/lib/server/auth/recovery-codes-status')
  if (!(await hasActiveRecoveryCodes())) {
    const { ForbiddenError } = await import('@/lib/shared/errors')
    throw new ForbiddenError('RECOVERY_CODES_REQUIRED', 'recovery_codes_required')
  }
}
