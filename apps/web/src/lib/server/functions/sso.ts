/**
 * Admin-only server functions for SSO/OIDC management.
 *
 *  - `clearSsoClientSecretFn` — removes the customer's IdP-issued client
 *    secret from `platform_credentials` (encrypted, cross-pod-invalidated).
 *    Used to rotate the secret or wind SSO down.
 *
 *  - Verified-domain reads/removal (`getVerifiedDomainsFn`,
 *    `removeVerifiedDomainFn`) — manage the per-workspace list of verified
 *    domains. Each row carries its own `enforced` flag: when on, emails at
 *    that domain are hard-bound to SSO (password / magic-link / non-SSO
 *    OAuth blocked).
 *
 *  - Identity-provider CRUD (`listIdentityProvidersFn`,
 *    `upsertIdentityProviderFn`, `deleteIdentityProviderFn`,
 *    `setProviderCredentialsFn`, `addProviderDomainFn`,
 *    `verifyProviderDomainFn`, `setDomainEnforcedFn`) — the multi-provider
 *    model: admin-gated wrappers over `identity-providers.service` that add
 *    the auth gate, the audit row, and provider-scoped domain handling.
 */

import { createServerFn } from '@tanstack/react-start'
import { getRequestHeaders } from '@tanstack/react-start/server'
import { z } from 'zod'
import { ConflictError } from '@/lib/shared/errors'
import { httpsUrl } from '@/lib/shared/schemas/auth'
import { actorFromAuth, withAuditEvent } from '@/lib/server/audit/log'
import { PERMISSIONS } from '@/lib/shared/permissions'
import {
  identityProviderId,
  removeVerifiedDomainInput,
  upsertIdentityProviderInput,
  saveClaimMappingInput,
  deleteIdentityProviderInput,
  setRedirectStyleInput,
  setProviderCredentialsInput,
  addProviderDomainInput,
  verifyProviderDomainInput,
  setDomainEnforcedInput,
} from '@/lib/shared/schemas/identity-provider'
import type { ShownProofSource } from '@/lib/shared/domain-proof'
import type { VerifyDomainResult } from '@/lib/server/domains/settings/sso-management'
export type { VerifyDomainResult }
import { requireAuth } from './auth-helpers'

/**
 * Remove the SSO OIDC client secret. Use to rotate (delete + save
 * again) or wind down SSO. The auth runtime will skip SSO registration
 * on the next request because no secret is available.
 */
export const clearSsoClientSecretFn = createServerFn({ method: 'POST' }).handler(async () => {
  const auth = await requireAuth({ permission: PERMISSIONS.AUTH_MANAGE })

  return withAuditEvent(
    {
      event: 'sso.config.changed',
      actor: actorFromAuth(auth),
      metadata: { field: 'clientSecret', action: 'cleared' },
      headers: getRequestHeaders(),
    },
    async () => {
      // Refuse to clear while any verified domain has enforcement on —
      // clearing the secret skips SSO registration, and enforced-domain
      // emails would have no working sign-in path. Refuse also when any
      // domain is verified at all: those emails are routed to SSO by
      // default; without the secret, the redirect would 4xx. Force the
      // admin to explicitly remove the affected domains first.
      const { getWorkspaceSettings } =
        await import('@/lib/server/domains/settings/settings.service')
      const workspace = await getWorkspaceSettings()
      const enforcedRow = workspace?.verifiedDomains.find((d) => d.enforced)
      if (enforcedRow) {
        const { ValidationError } = await import('@/lib/shared/errors')
        throw new ValidationError(
          'SSO_ENFORCEMENT_ACTIVE',
          `Disable SSO enforcement on ${enforcedRow.name} before removing the client secret.`
        )
      }
      const verifiedRow = workspace?.verifiedDomains.find((d) => d.verifiedAt !== null)
      if (verifiedRow) {
        const { ValidationError } = await import('@/lib/shared/errors')
        throw new ValidationError(
          'SSO_DOMAIN_VERIFIED',
          `Remove the verified domain ${verifiedRow.name} before removing the client secret.`
        )
      }
      // Clearing the secret unconfigures the 'sso' provider; refuse if it's the
      // workspace's only working sign-in method (a no-public-button 'sso' isn't
      // caught by the verified-domain checks above).
      // The check above refuses early. The same rule is judged again inside the
      // delete, under the settings row lock, against the provider as the
      // delete's transaction finds it then: another save may add or turn on the
      // provider and a third turn the password off before this one commits.
      const { listIdentityProviders } =
        await import('@/lib/server/domains/settings/identity-providers.service')
      const { checkIsOnlyWorkingSignInMethod, identityProviderRemovalGuard } =
        await import('@/lib/server/auth/sign-in-method-availability')
      const ssoProvider = (await listIdentityProviders()).find((p) => p.registrationId === 'sso')
      if (ssoProvider && (await checkIsOnlyWorkingSignInMethod(ssoProvider.id))) {
        throw new ConflictError(
          'LAST_SIGN_IN_METHOD',
          'Cannot remove the only enabled sign-in method. Enable another method first.'
        )
      }
      const guard = await identityProviderRemovalGuard('remove')
      const { deletePlatformCredentials } =
        await import('@/lib/server/domains/platform-credentials/platform-credential.service')
      const { SSO_CREDENTIAL_TYPE } = await import('@/lib/server/auth/sso-secret')
      await deletePlatformCredentials(SSO_CREDENTIAL_TYPE, {
        // The guard finds the 'sso' provider through the delete's transaction,
        // once the settings row is locked, so it sees every provider write that
        // committed before this delete got the lock.
        beforeCommit: async (tx, removed) => {
          if (removed) await guard(tx, { registrationId: 'sso', configured: true })
        },
      })
      return { success: true }
    }
  )
})

// =============================================================================
// SSO domain verification
// =============================================================================

/** Remove a sign-in domain, including any enforcement, and record the actor. */
export const removeVerifiedDomainFn = createServerFn({ method: 'POST' })
  .validator(removeVerifiedDomainInput)
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.AUTH_MANAGE })
    const { removeVerifiedDomain } = await import('@/lib/server/domains/settings/settings.service')
    await removeVerifiedDomain(data.id, {
      actor: actorFromAuth(auth),
      headers: getRequestHeaders(),
    })
    return { success: true }
  })

/** Read-only listing of the workspace's verified-domain rows. */
export const getVerifiedDomainsFn = createServerFn({ method: 'GET' }).handler(async () => {
  await requireAuth({ permission: PERMISSIONS.AUTH_MANAGE })
  const { getWorkspaceSettings } = await import('@/lib/server/domains/settings/settings.service')
  const workspace = await getWorkspaceSettings()
  return workspace?.verifiedDomains ?? []
})

// =============================================================================
// Identity-provider CRUD (multi-provider, Task 15)
//
// Admin-gated wrappers over `identity-providers.service` — the data logic
// (version bump + resetAuth + cache invalidation, credential cleanup) lives
// in the service; these add the auth gate, the audit row, and provider-scoped
// verified-domain handling on top.
// =============================================================================

/** Read-only listing of every identity provider with its linked domains. */
export const listIdentityProvidersFn = createServerFn({ method: 'GET' }).handler(async () => {
  await requireAuth({ permission: PERMISSIONS.AUTH_MANAGE })
  const { listIdentityProviders } =
    await import('@/lib/server/domains/settings/identity-providers.service')
  return listIdentityProviders()
})

/**
 * Create or update a provider (matched by `id`, else by `registrationId`).
 * Emits `idp.created` / `idp.updated` based on whether a matching row
 * already exists; the underlying service bumps the auth-config version and
 * resets the local auth instance so the new config registers.
 */
export const upsertIdentityProviderFn = createServerFn({ method: 'POST' })
  .validator(upsertIdentityProviderInput)
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.AUTH_MANAGE })
    const { manageUpsertIdentityProvider } =
      await import('@/lib/server/domains/settings/sso-management')
    return manageUpsertIdentityProvider(
      {
        actor: actorFromAuth(auth),
        headers: getRequestHeaders(),
        principal: auth.principal,
        permissions: auth.permissions,
      },
      data
    )
  })

export const saveIdentityProviderClaimMappingFn = createServerFn({ method: 'POST' })
  .validator(saveClaimMappingInput)
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.AUTH_MANAGE })
    const { manageSaveIdentityProviderClaimMapping } =
      await import('@/lib/server/domains/settings/sso-management')
    return manageSaveIdentityProviderClaimMapping(
      {
        actor: actorFromAuth(auth),
        headers: getRequestHeaders(),
        principal: auth.principal,
        permissions: auth.permissions,
      },
      data
    )
  })

/**
 * Delete a provider by id. The service cascades its linked domains via the
 * FK and removes the `auth_<registrationId>` credential explicitly (no FK
 * to cascade), then resets auth.
 */
export const deleteIdentityProviderFn = createServerFn({ method: 'POST' })
  .validator(deleteIdentityProviderInput)
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.AUTH_MANAGE })
    const { manageDeleteIdentityProvider } =
      await import('@/lib/server/domains/settings/sso-management')
    return manageDeleteIdentityProvider(
      {
        actor: actorFromAuth(auth),
        headers: getRequestHeaders(),
        principal: auth.principal,
        permissions: auth.permissions,
      },
      data
    )
  })

/**
 * Switch which callback URL a provider sends as its redirect URI. Existing
 * providers keep the legacy URL their IdP already has until an admin moves
 * them, after registering the new one at the IdP.
 */
export const setIdentityProviderRedirectStyleFn = createServerFn({ method: 'POST' })
  .validator(setRedirectStyleInput)
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.AUTH_MANAGE })
    const { manageSetIdentityProviderRedirectStyle } =
      await import('@/lib/server/domains/settings/sso-management')
    return manageSetIdentityProviderRedirectStyle(
      {
        actor: actorFromAuth(auth),
        headers: getRequestHeaders(),
        principal: auth.principal,
        permissions: auth.permissions,
      },
      data
    )
  })

const saveIdentityProviderLogoInput = z.object({
  providerId: identityProviderId,
  key: z.string().min(1).max(512),
})

/**
 * Persist the S3 key of a freshly-uploaded provider logo. The client PUTs the
 * image to the presigned URL from `getIdentityProviderLogoUploadUrlFn` first,
 * then calls this with the returned key. The service deletes any prior object.
 */
export const saveIdentityProviderLogoFn = createServerFn({ method: 'POST' })
  .validator(saveIdentityProviderLogoInput)
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.AUTH_MANAGE })
    return withAuditEvent(
      {
        event: 'idp.updated',
        actor: actorFromAuth(auth),
        target: { type: 'identity_provider', id: data.providerId },
        after: { logo: 'set' },
        headers: getRequestHeaders(),
      },
      async () => {
        const { saveIdentityProviderLogoKey } =
          await import('@/lib/server/domains/settings/identity-provider-logo.service')
        return saveIdentityProviderLogoKey(data.providerId, data.key)
      }
    )
  })

const deleteIdentityProviderLogoInput = z.object({ providerId: identityProviderId })

/** Remove a provider's logo (S3 object + key). */
export const deleteIdentityProviderLogoFn = createServerFn({ method: 'POST' })
  .validator(deleteIdentityProviderLogoInput)
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.AUTH_MANAGE })
    return withAuditEvent(
      {
        event: 'idp.updated',
        actor: actorFromAuth(auth),
        target: { type: 'identity_provider', id: data.providerId },
        after: { logo: 'cleared' },
        headers: getRequestHeaders(),
      },
      async () => {
        const { deleteIdentityProviderLogoKey } =
          await import('@/lib/server/domains/settings/identity-provider-logo.service')
        return deleteIdentityProviderLogoKey(data.providerId)
      }
    )
  })

/**
 * Persist a provider's IdP-issued client secret to `platform_credentials`
 * at key `auth_<registrationId>` (the auth runtime reads the secret from
 * there; clientId / discoveryUrl come from the provider row). The secret is
 * a connection-affecting field, so stamp `detailsChangedAt` on the provider
 * to invalidate any prior test sign-in until the admin re-tests.
 */
export const setProviderCredentialsFn = createServerFn({ method: 'POST' })
  .validator(setProviderCredentialsInput)
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.AUTH_MANAGE })
    const { manageSetProviderCredentials } =
      await import('@/lib/server/domains/settings/sso-management')
    return manageSetProviderCredentials(
      {
        actor: actorFromAuth(auth),
        headers: getRequestHeaders(),
        principal: auth.principal,
        permissions: auth.permissions,
      },
      data
    )
  })

/**
 * Insert a pending verified-domain row linked to `providerId`. Idempotent
 * on `name` (globally unique); a previously-unlinked domain is adopted by
 * the provider. Normalisation runs through the shared `verifiableDomain`
 * transformer (reserved suffixes, IP literals, IDN labels rejected).
 */
export const addProviderDomainFn = createServerFn({ method: 'POST' })
  .validator(addProviderDomainInput)
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.AUTH_MANAGE })
    const { manageAddProviderDomain } = await import('@/lib/server/domains/settings/sso-management')
    return manageAddProviderDomain(
      {
        actor: actorFromAuth(auth),
        headers: getRequestHeaders(),
        principal: auth.principal,
        permissions: auth.permissions,
      },
      data
    )
  })

/**
 * Resolve the DNS TXT record for a provider's pending domain and stamp
 * `verified_at` on match. Provider-scoped: the domain must belong to
 * `providerId`. Per-domain rate-limited; never throws on lookup failure —
 * returns a structured `reason`.
 */
export const verifyProviderDomainFn = createServerFn({ method: 'POST' })
  .validator(verifyProviderDomainInput)
  .handler(async ({ data }): Promise<VerifyDomainResult> => {
    const auth = await requireAuth({ permission: PERMISSIONS.AUTH_MANAGE })
    const { manageVerifyProviderDomain } =
      await import('@/lib/server/domains/settings/sso-management')
    return manageVerifyProviderDomain(
      {
        actor: actorFromAuth(auth),
        headers: getRequestHeaders(),
        principal: auth.principal,
        permissions: auth.permissions,
      },
      data
    )
  })

/**
 * The single sign-on domains another proof already covers, by domain id, with
 * the source that covers each. A pending one shows that note instead of the
 * TXT record, and a verified one says where its proof came from.
 */
export const getSsoDomainProofsFn = createServerFn({ method: 'GET' }).handler(
  async (): Promise<Record<string, ShownProofSource>> => {
    const auth = await requireAuth({ permission: PERMISSIONS.AUTH_MANAGE })
    const { listSignInDomainSummaries } =
      await import('@/lib/server/domains/domain-proof/domains-overview')
    const proofs: Record<string, ShownProofSource> = {}
    for (const d of await listSignInDomainSummaries(auth.permissions)) {
      if (d.provenBy) proofs[d.id] = d.provenBy
    }
    return proofs
  }
)

/**
 * Flip a provider-scoped domain's `enforced` flag. Enabling preconditions
 * key off the OWNING provider's freshness (`detailsChangedAt` /
 * `lastSuccessfulTestAt`):
 *  1. A successful TEST through this provider since its last details change —
 *     `isSsoEnforcementUnlocked(provider, null)`. We pass `null` (no team-wide
 *     sign-in fallback) deliberately: `principal.lastSsoSignInAt` is
 *     provider-independent, so accepting it would let a sign-in via provider B
 *     unlock never-validated provider A.
 *  2. Active recovery codes generated — the break-glass to sign back in if the
 *     IdP becomes unavailable. Password / magic-link are hard-bound off for
 *     enforced-domain emails, so recovery codes are the only way back.
 * Disabling skips both.
 */
export const setDomainEnforcedFn = createServerFn({ method: 'POST' })
  .validator(setDomainEnforcedInput)
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.AUTH_MANAGE })
    const { manageSetDomainEnforced } = await import('@/lib/server/domains/settings/sso-management')
    return manageSetDomainEnforced(
      {
        actor: actorFromAuth(auth),
        headers: getRequestHeaders(),
        principal: auth.principal,
        permissions: auth.permissions,
      },
      data
    )
  })

/**
 * Read `scopes_supported` from a provider's discovery document.
 *
 * Backs the editor's inline scope validation — the check that would have caught
 * the reported failure at configuration time instead of as an opaque
 * `invalid_scope` after a round trip to the IdP.
 *
 * Returns null when the document is unreachable or omits the field, which the
 * caller must treat as "unknown" rather than "nothing supported": the field is
 * RECOMMENDED, not required.
 */
export const fetchDiscoveryScopesFn = createServerFn({ method: 'POST' })
  .validator(z.object({ discoveryUrl: httpsUrl }))
  .handler(async ({ data }): Promise<{ scopesSupported: string[] | null }> => {
    await requireAuth({ permission: PERMISSIONS.AUTH_MANAGE })
    try {
      // Same SSRF guard the connection test uses: validated, IP-pinned, no
      // redirects, so an admin-supplied URL cannot probe the internal network.
      const { safeFetch } = await import('@/lib/server/content/ssrf-guard')
      const res = await safeFetch(data.discoveryUrl, { timeoutMs: 5000, allowE2eOidcFake: true })
      if (!res.ok) return { scopesSupported: null }
      const doc = (await res.json()) as { scopes_supported?: unknown }
      if (!Array.isArray(doc.scopes_supported)) return { scopesSupported: null }
      return {
        scopesSupported: doc.scopes_supported.filter((s): s is string => typeof s === 'string'),
      }
    } catch {
      // Unreachable is not an error the admin needs to act on here; the
      // connection test is where a broken discovery URL gets reported.
      return { scopesSupported: null }
    }
  })

/**
 * Declared LAST deliberately. `sso-domain-guards.test.ts` resolves these
 * handlers by declaration order (`ssoHandlers[9]`), so inserting a function
 * mid-file silently repoints every later index at the wrong handler — the
 * failure reads as a function returning someone else's shape, not as an
 * ordering problem. Append here; do not insert above.
 */
/**
 * Whether single sign-on works right now (`isSsoLive`): the plan includes it,
 * or plan limits keep a provider set up before a drop signing in until the
 * grace ends. The plan's entitlement alone says neither.
 */
export const getSsoLiveFn = createServerFn({ method: 'GET' }).handler(async () => {
  await requireAuth({ permission: PERMISSIONS.AUTH_MANAGE })
  const { isSsoLive } = await import('@/lib/server/auth/registered-providers')
  return isSsoLive()
})

/**
 * How many identities sign in through this provider. `deleteIdentityProviderFn`
 * refuses while any exist (removal would orphan them), so the Remove control
 * states the count up front instead of surfacing it as a failed delete.
 */
export const getProviderAccountCountFn = createServerFn({ method: 'GET' })
  .validator(z.object({ id: identityProviderId }))
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.AUTH_MANAGE })
    const { countProviderAccounts } =
      await import('@/lib/server/domains/settings/identity-provider-accounts')
    return { count: await countProviderAccounts(data.id) }
  })

/**
 * The teammates who sign in through this provider and whether each holds
 * admin-level access, so the role rules can warn before a change that could
 * lock every admin out.
 */
export const listProviderAdminsFn = createServerFn({ method: 'GET' })
  .validator(z.object({ providerId: identityProviderId }))
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.AUTH_MANAGE })
    const { listProviderAdmins } =
      await import('@/lib/server/domains/settings/identity-provider-accounts')
    return listProviderAdmins(data.providerId, auth.principal.id)
  })
