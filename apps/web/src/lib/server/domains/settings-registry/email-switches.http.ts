/**
 * The REST face of the workspace email switches: how an API key becomes the
 * caller the switches act for. A key holds a permission when its authority
 * grants it and, for a scoped key, it holds the scope that permission maps to
 * (apiKeyHolds), so a key without write:changelog cannot turn off the
 * changelog email whatever its creator may do.
 */
import { apiKeyHolds, type ApiAuthContext } from '@/lib/server/domains/api/auth'
import { assertSettingsScope, settingsCallerFromApiAuth } from './http'
import {
  emailSwitchAuditActor,
  type EmailSwitchCaller,
} from '@/lib/server/domains/settings/settings.email-switches'

export async function emailSwitchCallerFromApiAuth(
  auth: ApiAuthContext,
  scope: 'read:settings' | 'write:settings'
): Promise<EmailSwitchCaller> {
  assertSettingsScope(auth, scope)
  return {
    holds: (permission) => apiKeyHolds(auth, permission),
    reads: (permission) => auth.permissions.has(permission),
    // Only a change is audited, so only a write looks up who is making it.
    auditActor:
      scope === 'write:settings'
        ? await emailSwitchAuditActor(settingsCallerFromApiAuth(auth).actor)
        : {},
  }
}
