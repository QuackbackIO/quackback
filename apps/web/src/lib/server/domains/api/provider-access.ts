import type { z } from 'zod'
import { ConflictError, ForbiddenError, ValidationError } from '@/lib/shared/errors'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { db, eq, integrations } from '@/lib/server/db'
import { recordAuditEvent } from '@/lib/server/audit/log'
import { getIntegration } from '@/lib/server/integrations'
import { saveIntegration } from '@/lib/server/integrations/save'
import { installationRevision } from '@/lib/server/integrations/sync/identity'
import { validatePlatformFields } from '@/lib/server/integrations/platform-fields'
import * as verification from '@/lib/server/integrations/direct-connection'
import * as credentials from '../platform-credentials/platform-credential.service'
import { assertTierFeature } from '../settings/tier-enforce'
import { continuedPermissions, keyInitiator } from '../api-keys/continued-authority'
import { apiKeyAuditActor, assertApiPermissions, type ApiAuthContext } from './auth'
import { active, checkEvents, checkSync } from './integrations'
import { validatedQuery } from './query'
import {
  providerRequest,
  type directConnection,
  type appCredentials,
} from './provider-access-contract'

type Direct = z.infer<typeof directConnection>
export function verifyConnection(input: Direct) {
  switch (input.provider) {
    case 'make':
    case 'zapier':
    case 'n8n':
      return verification.verifyWebhook(input.provider, input)
    case 'ntfy':
      return verification.verifyNtfy(input)
    case 'azure_devops':
      return verification.verifyAzureDevOps(input)
    case 'stripe':
      return verification.verifyStripe(input)
    case 'shortcut':
      return verification.verifyShortcut(input)
    case 'freshdesk':
      return verification.verifyFreshdesk(input)
    case 'segment':
      return {
        secrets: {
          incomingSecret: input.incomingSecret,
          ...(input.writeKey ? { writeKey: input.writeKey } : {}),
        },
        config: { outgoingEnabled: input.outgoingEnabled },
      }
  }
}

export async function connectProvider(auth: ApiAuthContext, input: Direct) {
  const who = keyInitiator(auth.apiKey)
  await assertTierFeature('integrations', 'Integrations')
  const { provider, revision } = input
  const row = await db.query.integrations.findFirst({
    where: eq(integrations.integrationType, provider),
    with: { eventMappings: true },
  })
  const expectedInstallation = row ? installationRevision(row) : null
  if (expectedInstallation !== (revision ?? null))
    throw new ConflictError(
      'INTEGRATION_RECONNECTED',
      'Review the current integration first. Include its revision when reconnecting.'
    )
  const events = row ? active(row) : []
  const extra =
    provider === 'segment' ? [PERMISSIONS.PEOPLE_MANAGE, PERMISSIONS.SEGMENT_MANAGE] : []
  assertApiPermissions(auth, extra)
  checkEvents(auth, events)
  if (row) checkSync(auth, row.config)
  let verified: Awaited<ReturnType<typeof verifyConnection>>
  try {
    verified = await verifyConnection(input)
  } catch (error) {
    if (error instanceof ValidationError) throw error
    throw new ValidationError(
      'CONNECTION_TEST_FAILED',
      'Connection verification failed. Check the destination and credentials.'
    )
  }
  const permissions = await continuedPermissions(who, [
    'write:feedback',
    'write:settings',
    'write:access',
  ])
  if (!permissions?.has(PERMISSIONS.INTEGRATION_MANAGE) || extra.some((p) => !permissions.has(p)))
    throw new ForbiddenError('FORBIDDEN', 'Integration permissions changed during verification.')
  checkEvents({ ...auth, permissions }, events)
  if (row) checkSync({ ...auth, permissions }, row.config)
  const id = await saveIntegration(provider, {
    ...verified,
    principalId: auth.principalId,
    expectedInstallation,
  })
  return { id, provider, connected: true }
}

type App = z.infer<typeof providerRequest>
async function fields(provider: string) {
  const definition = getIntegration(provider)
  if (!definition?.platformCredentials.length)
    throw new ValidationError(
      'VALIDATION_ERROR',
      'Choose an integration with configurable OAuth credentials.'
    )
  return {
    provider,
    managed: await credentials.arePlatformCredentialsManaged(provider),
    fields: definition.platformCredentials.map((f) => ({
      key: f.key,
      label: f.label,
      sensitive: f.sensitive,
      required: f.required !== false,
      url: f.url ?? false,
    })),
  }
}
export async function appConfiguration(url: URL) {
  const { provider } = validatedQuery(url, providerRequest)
  return {
    ...(await fields(provider)),
    configured: await credentials.hasPlatformCredentials(provider),
  }
}

async function configure(
  auth: ApiAuthContext,
  headers: Headers,
  provider: string,
  values?: Record<string, string>
) {
  if ((await fields(provider)).managed)
    throw new ForbiddenError('FORBIDDEN', 'These credentials are managed by the platform.')
  let saved: string[] = []
  try {
    if (values) {
      const cleaned = await validatePlatformFields(
        { integrationType: provider, credentials: values },
        true
      )
      saved = Object.keys(cleaned).sort()
      await credentials.savePlatformCredentials({
        integrationType: provider,
        credentials: cleaned,
        principalId: auth.principalId,
      })
    } else {
      await credentials.deletePlatformCredentials(provider)
    }
  } catch (error) {
    if (error instanceof credentials.PlatformCredentialsManagedError)
      throw new ForbiddenError('FORBIDDEN', 'These credentials are managed by the platform.')
    throw error
  }
  await recordAuditEvent({
    event: values ? 'platform_credentials.saved' : 'platform_credentials.deleted',
    actor: apiKeyAuditActor(auth),
    headers,
    target: { type: 'integration_credentials', id: provider },
    metadata: { integrationType: provider, fields: saved },
  })
  return { provider, configured: !!values, fields: saved }
}
export function setAppCredentials(
  auth: ApiAuthContext,
  input: z.infer<typeof appCredentials>,
  headers: Headers
) {
  return configure(auth, headers, input.provider, input.credentials)
}
export function removeAppCredentials(auth: ApiAuthContext, input: App, headers: Headers) {
  return configure(auth, headers, input.provider)
}
