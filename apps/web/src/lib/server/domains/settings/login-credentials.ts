import type { PrincipalId } from '@quackback/ids'
import type { AdminChange } from '@/lib/server/audit/admin-change'
import { ValidationError } from '@/lib/shared/errors'
import { savePlatformCredentials } from '@/lib/server/domains/platform-credentials/platform-credential.service'

type Audit = (change: AdminChange) => Promise<void>

export async function removeLoginCredentials(data: { credentialType: string }, audit: Audit) {
  const { getAuthProvider } = await import('@/lib/server/auth/auth-providers')
  const provider = getAuthProvider(data.credentialType)
  if (!provider) {
    throw new ValidationError(
      'UNKNOWN_AUTH_PROVIDER',
      `Unknown auth provider: ${data.credentialType}`
    )
  }

  // The credentials go and the method is turned off in one transaction,
  // judged by the sign-in method guard under the settings row lock against
  // the providers and credentials as they stand then. That holds whether
  // the method reads as on or off here: a save turning it on may commit
  // first. A refusal (LAST_SIGN_IN_METHOD) keeps the credentials.
  const { signInMethodGuard } = await import('@/lib/server/auth/sign-in-method-availability')
  const { removeSignInProviderCredentials } =
    await import('@/lib/server/domains/settings/settings.service')
  const guard = await signInMethodGuard('removeCredentials')
  const { wasEnabled } = await removeSignInProviderCredentials(
    { providerId: provider.id, credentialType: data.credentialType },
    {
      assertMerged: (merged, lockedTx) =>
        guard((merged.oauth ?? {}) as Record<string, boolean | undefined>, lockedTx),
    }
  )

  await audit({
    event: 'auth_provider.credentials.deleted',
    target: { type: 'auth_provider', id: provider.id },
    metadata: {
      credentialType: data.credentialType,
      signInMethodDisabled: wasEnabled,
    },
  })

  return { success: true }
}

export async function saveLoginCredentials(
  data: { credentialType: string; credentials: Record<string, string> },
  principalId: PrincipalId,
  audit: Audit
) {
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
    principalId,
  })

  // Reset auth instance so it picks up the new provider config
  const { resetAuth } = await import('@/lib/server/auth/index')
  resetAuth()

  await audit({
    event: 'auth_provider.credentials.saved',
    target: { type: 'auth_provider', id: provider.id },
    // Which fields were saved, never what they hold.
    metadata: { credentialType: data.credentialType, fields: Object.keys(cleaned).sort() },
  })

  return { success: true }
}
