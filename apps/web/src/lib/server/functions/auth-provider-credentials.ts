/**
 * Server functions for auth provider credential management.
 * Admin-only operations for configuring OAuth provider credentials in the DB.
 */

import { ValidationError } from '@/lib/shared/errors'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { requireAuth } from './auth-helpers'
import { PERMISSIONS } from '@/lib/shared/permissions'
import {
  savePlatformCredentials,
  deletePlatformCredentials,
  getPlatformCredentials,
  getConfiguredIntegrationTypes,
} from '@/lib/server/domains/platform-credentials/platform-credential.service'
import type { PlatformCredentialField } from '@/lib/server/integrations/types'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'auth-provider-credentials' })

const saveSchema = z.object({
  credentialType: z.string().min(1),
  credentials: z.record(z.string(), z.string()),
})

const deleteSchema = z.object({
  credentialType: z.string().min(1),
})

const fetchMaskedSchema = z.object({
  credentialType: z.string().min(1),
})

/**
 * Save auth provider credentials. Validates fields via auth provider registry,
 * stores encrypted in DB, and resets the auth instance to pick up new providers.
 */
export const saveAuthProviderCredentialsFn = createServerFn({ method: 'POST' })
  .validator(saveSchema)
  .handler(async ({ data }) => {
    log.debug({ credential_type: data.credentialType }, 'save auth provider credentials')
    const auth = await requireAuth({ permission: PERMISSIONS.AUTH_MANAGE })

    const { getAuthProvider } = await import('@/lib/server/auth/auth-providers')
    const provider = getAuthProvider(data.credentialType)
    if (!provider) {
      throw new ValidationError(
        'UNKNOWN_AUTH_PROVIDER',
        `Unknown auth provider: ${data.credentialType}`
      )
    }

    // Built-in social providers (Google/GitHub/etc.) are operator-level
    // infrastructure for self-hosters and not gated. Only generic-oauth
    // (the customer's own IdP via custom OIDC) hits the Enterprise paywall.
    if (provider.type === 'generic-oauth') {
      const { assertTierFeature } = await import('@/lib/server/domains/settings/tier-enforce')
      await assertTierFeature('customOidcProvider', 'Single sign-on (custom OIDC)')
    }

    // Validate required base fields (clientId + clientSecret are always required)
    const requiredKeys = ['clientId', 'clientSecret']
    for (const key of requiredKeys) {
      if (!data.credentials[key]?.trim()) {
        const field = provider.platformCredentials.find((f) => f.key === key)
        throw new ValidationError('CREDENTIAL_FIELD_REQUIRED', `${field?.label ?? key} is required`)
      }
    }

    // Strip extra keys not in the provider definition
    const allowedKeys = new Set(provider.platformCredentials.map((f) => f.key))
    const cleaned: Record<string, string> = {}
    for (const [key, value] of Object.entries(data.credentials)) {
      if (allowedKeys.has(key) && value.trim()) {
        cleaned[key] = value.trim()
      }
    }

    // SSRF defense in depth: any URL the server will later fetch (custom-OIDC
    // discovery / authorization / token endpoints) must not resolve to internal
    // infrastructure. Validate at save so a poisoned URL is never stored. The
    // runtime fetch inside Better-Auth is a separate follow-up; this closes the
    // stored-URL vector for an admin pointing an IdP endpoint at the metadata IP.
    const { checkUrlSafety } = await import('@/lib/server/content/ssrf-guard')
    for (const field of provider.platformCredentials) {
      if (!field.url) continue
      const value = cleaned[field.key]
      if (!value) continue
      const verdict = await checkUrlSafety(value)
      if (!verdict.safe) {
        throw new ValidationError(
          'INVALID_CREDENTIAL_URL',
          `${field.label} must be a valid public URL`
        )
      }
    }

    await savePlatformCredentials({
      integrationType: data.credentialType,
      credentials: cleaned,
      principalId: auth.principal.id,
    })

    // Reset auth instance so it picks up the new provider config
    const { resetAuth } = await import('@/lib/server/auth/index')
    resetAuth()

    const { recordAdminChange } = await import('@/lib/server/audit/admin-change')
    await recordAdminChange(auth, {
      event: 'auth_provider.credentials.saved',
      target: { type: 'auth_provider', id: provider.id },
      // Which fields were saved, never what they hold.
      metadata: { credentialType: data.credentialType, fields: Object.keys(cleaned).sort() },
    })

    return { success: true }
  })

/**
 * Delete auth provider credentials.
 * Also disables the provider in portal config if it was enabled.
 */
export const deleteAuthProviderCredentialsFn = createServerFn({ method: 'POST' })
  .validator(deleteSchema)
  .handler(async ({ data }) => {
    log.debug({ credential_type: data.credentialType }, 'delete auth provider credentials')
    const auth = await requireAuth({ permission: PERMISSIONS.AUTH_MANAGE })

    const { getAuthProvider } = await import('@/lib/server/auth/auth-providers')
    const provider = getAuthProvider(data.credentialType)
    if (!provider) {
      throw new ValidationError(
        'UNKNOWN_AUTH_PROVIDER',
        `Unknown auth provider: ${data.credentialType}`
      )
    }

    // Lockout guard: deleting these credentials disables the provider via the
    // low-level updateAuthConfig below, which bypasses updateAuthConfigFn's
    // wouldLeaveNoWorkingSignInMethod check. Enforce the invariant here BEFORE
    // anything is deleted — only matters when this provider is currently the
    // enabled method (disabling an already-off provider can't cause a lockout).
    const { getAuthConfig, updateAuthConfig } =
      await import('@/lib/server/domains/settings/settings.service')
    const authConfig = await getAuthConfig('fresh')
    const oauthConfig = (authConfig.oauth ?? {}) as Record<string, boolean | undefined>
    if (oauthConfig[provider.id]) {
      const { wouldLeaveNoWorkingSignInMethod } =
        await import('@/lib/server/auth/sign-in-method-availability')
      if (await wouldLeaveNoWorkingSignInMethod({ ...oauthConfig, [provider.id]: false })) {
        const { ConflictError } = await import('@/lib/shared/errors')
        throw new ConflictError(
          'LAST_SIGN_IN_METHOD',
          'Cannot remove the credentials for the only enabled sign-in method. Enable another method first.'
        )
      }
    }

    await deletePlatformCredentials(data.credentialType)

    // Disable this provider in the unified auth config if it was enabled
    if (oauthConfig[provider.id]) {
      await updateAuthConfig({ oauth: { [provider.id]: false } })
    }

    // Reset auth instance
    const { resetAuth } = await import('@/lib/server/auth/index')
    resetAuth()

    const { recordAdminChange } = await import('@/lib/server/audit/admin-change')
    await recordAdminChange(auth, {
      event: 'auth_provider.credentials.deleted',
      target: { type: 'auth_provider', id: provider.id },
      metadata: {
        credentialType: data.credentialType,
        signInMethodDisabled: !!oauthConfig[provider.id],
      },
    })

    return { success: true }
  })

/**
 * Fetch auth provider credentials with sensitive values masked.
 */
export const fetchAuthProviderCredentialsMaskedFn = createServerFn({ method: 'GET' })
  .validator(fetchMaskedSchema)
  .handler(async ({ data }) => {
    log.debug({ credential_type: data.credentialType }, 'fetch masked auth provider credentials')
    await requireAuth({ permission: PERMISSIONS.AUTH_MANAGE })

    const { getAuthProvider, normalizeStoredAuthCredentials } =
      await import('@/lib/server/auth/auth-providers')
    const provider = getAuthProvider(data.credentialType)
    if (!provider) {
      throw new ValidationError(
        'UNKNOWN_AUTH_PROVIDER',
        `Unknown auth provider: ${data.credentialType}`
      )
    }

    const { getBaseUrl } = await import('@/lib/server/config')
    const baseUrl = getBaseUrl()

    const stored = await getPlatformCredentials(data.credentialType)
    if (!stored) {
      return { configured: false as const, fields: null, baseUrl }
    }
    const credentials = normalizeStoredAuthCredentials(data.credentialType, stored)

    const fieldDefs = new Map<string, PlatformCredentialField>(
      provider.platformCredentials.map((f) => [f.key, f])
    )

    const masked: Record<string, string> = {}
    for (const [key, value] of Object.entries(credentials)) {
      const fieldDef = fieldDefs.get(key)
      if (fieldDef?.sensitive) {
        masked[key] = value.length > 8 ? '****' + value.slice(-4) : '********'
      } else {
        masked[key] = value
      }
    }

    return { configured: true as const, fields: masked, baseUrl }
  })

/**
 * Fetch status of all auth providers — which have credentials configured.
 * Returns Record<providerId, boolean>.
 */
export const fetchAuthProviderStatusFn = createServerFn({ method: 'GET' }).handler(async () => {
  log.debug('fetch auth provider status')
  await requireAuth({ permission: PERMISSIONS.AUTH_MANAGE })

  const { getAllAuthProviders } = await import('@/lib/server/auth/auth-providers')
  const { isEmailConfigured } = await import('@quackback/email')
  const configuredTypes = await getConfiguredIntegrationTypes()

  const status: Record<string, boolean> = {}
  for (const provider of getAllAuthProviders()) {
    status[provider.id] = configuredTypes.has(provider.credentialType)
  }

  return { ...status, _emailConfigured: isEmailConfigured() }
})
