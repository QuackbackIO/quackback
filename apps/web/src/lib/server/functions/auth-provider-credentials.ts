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

    const { saveLoginCredentials } = await import('@/lib/server/domains/settings/login-credentials')
    const { recordAdminChange } = await import('@/lib/server/audit/admin-change')
    return saveLoginCredentials(data, auth.principal.id, (change) =>
      recordAdminChange(auth, change)
    )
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

    const { removeLoginCredentials } =
      await import('@/lib/server/domains/settings/login-credentials')
    const { recordAdminChange } = await import('@/lib/server/audit/admin-change')
    return removeLoginCredentials(data, (change) => recordAdminChange(auth, change))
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
