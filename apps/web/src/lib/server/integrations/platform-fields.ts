import { ValidationError } from '@/lib/shared/errors'

export async function validatePlatformFields(
  data: { integrationType: string; credentials: Record<string, string> },
  strict = false
) {
  const { assertTierFeature } = await import('@/lib/server/domains/settings/tier-enforce')
  await assertTierFeature('integrations', 'Integrations')

  // Validate required fields against the integration definition
  const { getIntegration } = await import('@/lib/server/integrations')
  const definition = getIntegration(data.integrationType)
  if (!definition) {
    throw new ValidationError(
      'UNKNOWN_INTEGRATION_TYPE',
      `Unknown integration type: ${data.integrationType}`
    )
  }

  for (const field of definition.platformCredentials) {
    if (field.required === false) continue
    if (!data.credentials[field.key]?.trim()) {
      throw new ValidationError('VALIDATION_ERROR', `${field.label} is required`)
    }
  }

  // Strip any extra keys not defined in platformCredentials. Optional
  // fields that are blank are dropped so an omitted instance URL keeps
  // the gitlab.com default rather than storing an empty string.
  const allowedKeys = new Set(definition.platformCredentials.map((f) => f.key))
  const cleaned: Record<string, string> = {}
  for (const [key, value] of Object.entries(data.credentials)) {
    if (!allowedKeys.has(key)) {
      if (strict)
        throw new ValidationError(
          'VALIDATION_ERROR',
          'Unknown credential field. Check the provider field names.'
        )
      continue
    }
    const trimmed = value.trim()
    if (!trimmed) continue
    cleaned[key] = trimmed
  }

  // SSRF defense: any URL the server will later fetch (e.g. a self-hosted
  // GitLab instance) must not resolve to internal infrastructure. Validate
  // at save so a poisoned URL is never stored — same guard as auth-provider
  // URL fields.
  const { checkUrlSafety } = await import('@/lib/server/content/ssrf-guard')
  for (const field of definition.platformCredentials) {
    if (!field.url) continue
    const value = cleaned[field.key]
    if (!value) continue
    const verdict = await checkUrlSafety(value)
    if (!verdict.safe) {
      throw new ValidationError(
        'CREDENTIAL_URL_NOT_PUBLIC',
        `${field.label} must be a valid public URL`
      )
    }
  }

  return cleaned
}
