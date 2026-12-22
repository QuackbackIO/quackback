import type { AuthContext } from '@/lib/server/functions/auth-helpers'
import { isTeamMember } from '@/lib/shared/roles'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { canExportWorkspace } from '@/lib/shared/workspace-export-access'
import { accessGrantLevel } from '@/lib/shared/api-key-scopes'
import { personalKeyExpiresAt, type ApiKeyRefusal } from '@/lib/shared/api-key-refusal'
import type { PersonalKeyRequest } from '@/lib/shared/personal-key-request'
import { toApiKeyRefusal } from './api-key-refusal'
import { apiKeyAuditView } from './api-key-audit'
import { logger } from '@/lib/server/logger'
import { ForbiddenError } from '@/lib/shared/errors'

const log = logger.child({ component: 'personal-api-keys' })
const NOT_A_TEAMMATE = 'Access denied: Not a team member'

export async function personalKeysAllowed(): Promise<boolean> {
  const { getDeveloperConfig } = await import('@/lib/server/domains/settings/settings.service')
  // The terminal may return minutes after the approval page loaded.
  // Policy at issuance is authoritative even if a cache still holds the old row.
  return (await getDeveloperConfig('fresh')).personalApiKeysEnabled === true
}

export async function canGrantBilling(permissions: readonly string[] | undefined) {
  if (!permissions?.includes(PERMISSIONS.BILLING_MANAGE)) return false
  const { getCloudConfig } = await import('@/lib/server/domains/settings/cloud/cloud.service')
  const cloud = await getCloudConfig()
  return cloud.enabled && !!cloud.plan
}

// The settings page and CLI device approvals share the same policy and grant ceiling.
export async function checkPersonalGrant(
  auth: AuthContext,
  data: PersonalKeyRequest
): Promise<ApiKeyRefusal | null> {
  if (!isTeamMember(auth.principal.role)) throw new ForbiddenError('FORBIDDEN', NOT_A_TEAMMATE)
  if (
    data.scopes.some((s) => s.endsWith(':billing')) &&
    !(await canGrantBilling(auth.permissions))
  ) {
    throw new ForbiddenError(
      'FORBIDDEN',
      'Billing access requires billing.manage and Quackback Cloud'
    )
  }
  if (
    data.scopes.some((s) => s.endsWith(':exports')) &&
    !canExportWorkspace(auth.permissions ?? [])
  )
    throw new ForbiddenError(
      'FORBIDDEN',
      'Workspace exports require access to every included data type'
    )
  const level = accessGrantLevel(auth.permissions ?? [])
  if (
    (data.scopes.includes('write:access') && level !== 'readWrite') ||
    (data.scopes.includes('read:access') && !level)
  )
    throw new ForbiddenError(
      'FORBIDDEN',
      'Access management requires the corresponding teammate permission'
    )
  if (!(await personalKeysAllowed())) {
    log.info('personal api key refused: policy off')
    return {
      ok: false,
      code: 'POLICY_OFF',
      message: 'Your admin has turned off new personal keys.',
    } satisfies ApiKeyRefusal
  }

  return null
}

export async function issuePersonalKey(auth: AuthContext, data: PersonalKeyRequest) {
  const refusal = await checkPersonalGrant(auth, data)
  if (refusal) return refusal
  const { createApiKey } = await import('@/lib/server/domains/api-keys/api-key.service')
  try {
    const result = await createApiKey(
      {
        name: data.name,
        scopes: data.scopes,
        kind: 'personal',
        expiresAt: personalKeyExpiresAt(data.expiry),
      },
      auth.principal.id
    )
    const { recordAdminChange } = await import('@/lib/server/audit/admin-change')
    await recordAdminChange(auth, {
      event: 'api_key.created',
      target: { type: 'api_key', id: result.apiKey.id },
      after: apiKeyAuditView(result.apiKey),
      metadata: { kind: 'personal' },
    })
    log.info({ api_key_id: result.apiKey.id }, 'personal api key created')
    return { ok: true as const, ...result }
  } catch (error) {
    const refusal = toApiKeyRefusal(error)
    if (!refusal) throw error
    log.info({ code: refusal.code }, 'personal api key refused')
    return refusal
  }
}
