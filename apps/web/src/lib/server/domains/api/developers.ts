import type { z } from 'zod'
import { getBaseUrl } from '@/lib/server/config'
import { recordAuditEvent } from '@/lib/server/audit/log'
import {
  authProviderCallbackPath,
  getAllAuthProviders,
  getAuthProviderByProviderId,
} from '@/lib/server/auth/auth-providers'
import { ValidationError, ForbiddenError } from '@/lib/shared/errors'
import { getDeveloperConfig, updateDeveloperConfig } from '../settings/settings.service'
import { saveLoginCredentials, removeLoginCredentials } from '../settings/login-credentials'
import {
  getConfiguredIntegrationTypes,
  arePlatformCredentialsManaged,
} from '../platform-credentials/platform-credential.service'
import { ensureWidgetSecret, regenerateWidgetSecret } from '../settings/settings.widget'
import {
  mintWidgetInstallCode,
  WIDGET_INSTALL_CODE_MAX_USES,
  WIDGET_INSTALL_CODE_TTL_SECONDS,
} from '../settings/widget-install-pairing'
import { apiKeyAuditActor, type ApiAuthContext } from './auth'
import type * as contract from './developers-contract'

function publicConfig({
  mcpEnabled,
  oauthDynamicClientRegistrationEnabled,
}: Awaited<ReturnType<typeof getDeveloperConfig>>) {
  return { mcpEnabled, oauthDynamicClientRegistrationEnabled }
}
export async function developerConfig() {
  return publicConfig(await getDeveloperConfig())
}
export async function updateDeveloper(input: z.infer<typeof contract.developerPatch>) {
  return publicConfig(await updateDeveloperConfig(input))
}
export async function keyPolicy() {
  return { enabled: (await getDeveloperConfig()).personalApiKeysEnabled }
}
export async function setKeyPolicy(
  auth: ApiAuthContext,
  input: z.infer<typeof contract.personalKeyPolicy>,
  headers: Headers
) {
  const { personalApiKeysEnabled } = await updateDeveloperConfig({
    personalApiKeysEnabled: input.enabled,
  })
  await recordAuditEvent({
    actor: apiKeyAuditActor(auth),
    headers,
    event: 'api_key.personal_policy.changed',
    target: { type: 'settings' },
    after: { personalApiKeysEnabled },
  })
  return { enabled: personalApiKeysEnabled }
}

export async function oauthProviders() {
  const configured = await getConfiguredIntegrationTypes()
  return Promise.all(
    getAllAuthProviders()
      .filter((p) => !p.type)
      .map(async (p) => ({
        provider: p.id,
        name: p.name,
        configured: configured.has(p.credentialType),
        managed: await arePlatformCredentialsManaged(p.credentialType),
        callbackPath: authProviderCallbackPath(p.id),
        fields: p.platformCredentials.map((f) => ({
          key: f.key,
          sensitive: f.sensitive === true,
          required: f.key === 'clientId' || f.key === 'clientSecret',
        })),
      }))
  )
}
async function editableSocial(id: string) {
  const provider = getAuthProviderByProviderId(id)
  if (!provider || provider.type)
    throw new ValidationError('UNKNOWN_AUTH_PROVIDER', 'Choose a built-in social sign-in provider.')
  if (await arePlatformCredentialsManaged(provider.credentialType))
    throw new ForbiddenError(
      'MANAGED_CREDENTIALS',
      'Sign-in credentials are controlled by the platform.'
    )
  return provider
}
export async function saveOAuth(
  auth: ApiAuthContext,
  input: z.infer<typeof contract.socialCredentials>,
  headers: Headers
) {
  const provider = await editableSocial(input.provider)
  if (!auth.scopePrincipalId) throw new ForbiddenError('FORBIDDEN', 'A personal key is required.')
  if (
    Object.keys(input.credentials).some(
      (key) => !provider.platformCredentials.some((field) => field.key === key)
    )
  )
    throw new ValidationError('VALIDATION_ERROR', 'This field is not used by this provider.')
  const credentials: Record<string, string> = {}
  for (const [key, value] of Object.entries(input.credentials)) if (value) credentials[key] = value
  return saveLoginCredentials(
    { credentialType: provider.credentialType, credentials },
    auth.scopePrincipalId,
    (change) => recordAuditEvent({ ...change, actor: apiKeyAuditActor(auth), headers })
  )
}
export async function removeOAuth(
  auth: ApiAuthContext,
  input: z.infer<typeof contract.socialProvider>,
  headers: Headers
) {
  const { credentialType } = await editableSocial(input.provider)
  return removeLoginCredentials({ credentialType }, (change) =>
    recordAuditEvent({ ...change, actor: apiKeyAuditActor(auth), headers })
  )
}

function widgetLocations() {
  const instanceUrl = getBaseUrl().replace(/\/+$/, '')
  return { instanceUrl, sdkUrl: instanceUrl + '/api/widget/sdk.js' }
}
export async function pairWidget() {
  const { code } = await mintWidgetInstallCode()
  return {
    ...widgetLocations(),
    code,
    expiresInSeconds: WIDGET_INSTALL_CODE_TTL_SECONDS,
    maxUses: WIDGET_INSTALL_CODE_MAX_USES,
  }
}
export async function widgetSecret() {
  return { ...widgetLocations(), signingSecret: await ensureWidgetSecret() }
}
export async function rotateWidget() {
  return { ...widgetLocations(), signingSecret: await regenerateWidgetSecret() }
}
