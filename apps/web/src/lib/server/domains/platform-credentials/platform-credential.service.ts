/**
 * Platform credential service.
 *
 * Manages OAuth app credentials (client ID, client secret, bot tokens) that
 * enable integrations at the platform level. These are separate from per-instance
 * tokens stored in the integrations table.
 *
 * Pooled Cloud reads the environment snapshot populated from CP at container startup.
 * Other integration and auth credentials retain their workspace source.
 * Single-tenancy reads use config.platformCredentialsSource:
 * - 'db'  (self-host, default): the integration_platform_credentials table + admin UI.
 * - 'env' (managed cloud): shared app creds from INTEGRATION_<PROVIDER>_<FIELD> env
 *   (projected from OpenBao via ESO). In 'env' mode writes are refused — the
 *   credentials are platform-managed, not editable per-workspace.
 */

import { CloudCredentialSource } from './cloud-source'
import { CLOUD_INTEGRATION_FIELDS } from '@/lib/shared/integration-credentials'
import { generateId, type PrincipalId } from '@quackback/ids'
import { db, integrationPlatformCredentials, eq, type Transaction } from '@/lib/server/db'
import { cacheGet, cacheSet, cacheDel, CACHE_KEYS } from '@/lib/server/cache'
import { encryptPlatformCredentials } from '@/lib/server/integrations/encryption'
import { config } from '@/lib/server/config'
import { DbCredentialSource, EnvCredentialSource, type CredentialSource } from './credential-source'
import { AUTH_CREDENTIAL_PREFIX } from '@/lib/server/auth/auth-providers'
import { memoizePerRequest } from '@/lib/server/request-memo'

interface SavePlatformCredentialsInput {
  integrationType: string
  credentials: Record<string, string>
  principalId: PrincipalId
}

/**
 * Thrown when a write is attempted while credentials are platform-managed
 * (config.platformCredentialsSource === 'env'). Callers should surface this as a
 * "managed by the platform" state rather than an error.
 */
export class PlatformCredentialsManagedError extends Error {
  readonly statusCode = 403
  constructor() {
    super('Platform credentials are managed by the platform and cannot be edited here.')
    this.name = 'PlatformCredentialsManagedError'
  }
}

let _dbSource: DbCredentialSource | undefined
const _controlPlaneSource = new CloudCredentialSource()
let _envSource: EnvCredentialSource | undefined

function dbSource(): DbCredentialSource {
  return (_dbSource ??= new DbCredentialSource())
}

/** The active source for *integration* credentials, per config.platformCredentialsSource. */
function activeSource(): CredentialSource {
  if (config.platformCredentialsSource === 'control-plane') return _controlPlaneSource
  if (config.platformCredentialsSource === 'env') {
    return (_envSource ??= new EnvCredentialSource())
  }
  return dbSource()
}

// Social-login / SSO credentials (auth_*) share this table but are a separate
// concern: they are per-workspace, DB-managed (the control plane seeds auth_sso), and
// the env source has no knowledge of them. They are ALWAYS DB-backed regardless of
// PLATFORM_CREDENTIALS_SOURCE — the env switch governs only the 24 integrations.
function isAuthCredentialType(integrationType: string): boolean {
  return integrationType.startsWith(AUTH_CREDENTIAL_PREFIX)
}

async function sourceForType(
  integrationType: string,
  executor?: Pick<typeof db, 'query'>
): Promise<CredentialSource> {
  return (await arePlatformCredentialsManaged(integrationType))
    ? activeSource()
    : executor
      ? new DbCredentialSource(executor)
      : dbSource()
}

/** Only complete provider-specific environment credentials lock the settings UI. */
export async function arePlatformCredentialsManaged(integrationType?: string): Promise<boolean> {
  if (integrationType && config.platformCredentialsSource === 'control-plane')
    return Object.hasOwn(CLOUD_INTEGRATION_FIELDS, integrationType)
  if (
    !integrationType ||
    isAuthCredentialType(integrationType) ||
    config.platformCredentialsSource !== 'env'
  )
    return false
  const credentials = await activeSource().get(integrationType)
  if (!credentials) return false
  const { getIntegration } = await import('@/lib/server/integrations')
  const fields = getIntegration(integrationType)?.platformCredentials ?? []
  return (
    fields.length > 0 &&
    fields
      .filter((field) => field.required !== false)
      .every((field) => !!credentials[field.key]?.trim())
  )
}

/**
 * Save (upsert) platform credentials for an integration type.
 * Encrypts all credential values before storing. Refused in managed-cloud mode.
 */
export async function savePlatformCredentials({
  integrationType,
  credentials,
  principalId,
}: SavePlatformCredentialsInput): Promise<void> {
  if (await arePlatformCredentialsManaged(integrationType))
    throw new PlatformCredentialsManagedError()

  const encrypted = encryptPlatformCredentials(credentials)
  const now = new Date()

  // Bump auth_config_version atomically with the credential write —
  // platform_credentials is an input to createAuth() (OAuth provider
  // registration consults it), so other pods must see "auth instance
  // is stale" on their next request.
  const { bumpAuthConfigVersionInTx } = await import('@/lib/server/auth/config-version')
  const { resetAuth } = await import('@/lib/server/auth')
  await db.transaction(async (tx) => {
    await tx
      .insert(integrationPlatformCredentials)
      .values({
        id: generateId('platform_cred'),
        integrationType,
        secrets: encrypted,
        configuredByPrincipalId: principalId,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [integrationPlatformCredentials.integrationType],
        set: {
          secrets: encrypted,
          configuredByPrincipalId: principalId,
          updatedAt: now,
        },
      })
    await bumpAuthConfigVersionInTx(tx)
  })
  resetAuth()
  // One Redis round-trip drops both keys (WORKSPACE_SETTINGS for the
  // version-check fallback, PLATFORM_INTEGRATION_TYPES for the cached
  // configured-types Set hit by getRegisteredAuthProviders).
  await cacheDel(
    CACHE_KEYS.WORKSPACE_SETTINGS,
    CACHE_KEYS.PLATFORM_INTEGRATION_TYPES,
    // The registered-provider list gates on the configured-types Set (a saved
    // credential is what flips a provider to "registered"), so drop it too.
    CACHE_KEYS.REGISTERED_AUTH_PROVIDERS,
    // The plan limits count registered sign-in providers the same way.
    CACHE_KEYS.PLAN_LIMITS_INPUTS
  )
}

/**
 * Get decrypted platform credentials for an integration type.
 * Returns null if not configured.
 *
 * Intentionally NOT cached — the returned value contains decrypted OAuth
 * client secrets / bot tokens, and Redis snapshots / replication shouldn't
 * carry plaintext credentials.
 */
export async function getPlatformCredentials(
  integrationType: string,
  executor?: Pick<typeof db, 'query'>
): Promise<Record<string, string> | null> {
  return (await sourceForType(integrationType, executor)).get(integrationType)
}

/**
 * Check if platform credentials exist for an integration type.
 * Lightweight check — no decryption.
 */
export async function hasPlatformCredentials(integrationType: string): Promise<boolean> {
  return (await sourceForType(integrationType)).has(integrationType)
}

/**
 * Get the set of integration types that have platform credentials configured.
 *
 * Cached: hot dependency of getWorkspaceSettings, runs on every settings cache
 * miss. Only the integration-type *names* are cached (no secret material),
 * and save/delete flows invalidate the key.
 */
export async function getConfiguredIntegrationTypes(): Promise<Set<string>> {
  // Deduped per request: several bootstrap/auth callers (getRegisteredAuthProviders
  // alone hits it twice) invoke this within one request, and even the cached path
  // costs a Redis round-trip. memoizePerRequest shares one computation across all
  // callers in the same request and transparently no-ops outside a request scope.
  return memoizePerRequest('platform-cred:configured-types', computeConfiguredIntegrationTypes)
}

async function computeConfiguredIntegrationTypes(): Promise<Set<string>> {
  // env mode: derive from the pod's current env on every call. There is no write
  // path to invalidate a Redis entry in env mode, so caching would serve a stale set
  // for up to the TTL after OpenBao/ESO changes the managed credentials (e.g. an empty
  // list from before a provider was added, or a removed one). The cost is an env scan
  // plus one auth_* DB lookup — cheap, and already gated by the getWorkspaceSettings
  // cache upstream.
  if (
    config.platformCredentialsSource === 'env' ||
    config.platformCredentialsSource === 'control-plane'
  ) {
    const types = await activeSource().listConfigured()
    // auth_* credentials are always DB-backed (the env source can't enumerate them);
    // union them in so SSO / social-login registration still resolves.
    const dbTypes = await dbSource().listConfigured()
    for (const t of dbTypes) {
      if (
        !types.includes(t) &&
        !(
          config.platformCredentialsSource === 'control-plane' &&
          Object.hasOwn(CLOUD_INTEGRATION_FIELDS, t)
        )
      )
        types.push(t)
    }
    return new Set(types)
  }

  // db mode (self-host): unchanged. The DB set only changes via save/delete, which
  // invalidate this cache key.
  const cached = await cacheGet<string[]>(CACHE_KEYS.PLATFORM_INTEGRATION_TYPES)
  if (cached) return new Set(cached)
  const types = await dbSource().listConfigured()
  await cacheSet(CACHE_KEYS.PLATFORM_INTEGRATION_TYPES, types, 3600)
  return new Set(types)
}

/**
 * Delete platform credentials for an integration type. Refused in managed-cloud mode.
 *
 * `beforeCommit` runs last inside the delete's transaction, once the version
 * bump has locked the settings row, and is told whether a row was deleted.
 * Throwing from it keeps the credentials.
 */
export async function deletePlatformCredentials(
  integrationType: string,
  options: { beforeCommit?: (tx: Transaction, removed: boolean) => Promise<unknown> } = {}
): Promise<void> {
  if (await arePlatformCredentialsManaged(integrationType))
    throw new PlatformCredentialsManagedError()

  const { bumpAuthConfigVersionInTx } = await import('@/lib/server/auth/config-version')
  const { resetAuth } = await import('@/lib/server/auth')
  await db.transaction(async (tx) => {
    const removed = await tx
      .delete(integrationPlatformCredentials)
      .where(eq(integrationPlatformCredentials.integrationType, integrationType))
      .returning({ id: integrationPlatformCredentials.id })
    await bumpAuthConfigVersionInTx(tx)
    await options.beforeCommit?.(tx, removed.length > 0)
  })
  resetAuth()
  await cacheDel(
    CACHE_KEYS.WORKSPACE_SETTINGS,
    CACHE_KEYS.PLATFORM_INTEGRATION_TYPES,
    // The registered-provider list gates on the configured-types Set (a saved
    // credential is what flips a provider to "registered"), so drop it too.
    CACHE_KEYS.REGISTERED_AUTH_PROVIDERS,
    // The plan limits count registered sign-in providers the same way.
    CACHE_KEYS.PLAN_LIMITS_INPUTS
  )
}
