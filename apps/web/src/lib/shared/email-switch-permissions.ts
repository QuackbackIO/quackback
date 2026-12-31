/**
 * Who may turn a workspace email on or off.
 *
 * Each switchable email is changed by the permission that runs the product it
 * belongs to, and settings.manage changes any of them. Pure and client-safe:
 * the server enforces it, and the admin UI reads it to show which switches the
 * viewer can change.
 */
import {
  EMAIL_PURPOSES,
  type EmailPurposeId,
  type EmailPurposeModule,
} from '@quackback/email/purposes'
import { PERMISSIONS, type PermissionKey } from './permissions'

/** The permission that runs each module's emails. Locked modules have none. */
const MODULE_PERMISSION: Partial<Record<EmailPurposeModule, PermissionKey>> = {
  feedback: PERMISSIONS.BOARD_MANAGE,
  support: PERMISSIONS.CHANNEL_ACCOUNT_MANAGE,
  tickets: PERMISSIONS.CHANNEL_ACCOUNT_MANAGE,
  changelog: PERMISSIONS.CHANGELOG_MANAGE,
  status: PERMISSIONS.STATUS_PAGE_MANAGE,
}

/** A purpose whose own settings page is guarded by another permission. */
const PURPOSE_PERMISSION: Partial<Record<EmailPurposeId, PermissionKey>> = {
  // Settings > Moderation owns this switch.
  'feedback.moderation_decision': PERMISSIONS.SETTINGS_MODERATION,
}

/**
 * The permissions any one of which changes a purpose's switch: settings.manage
 * and the purpose's own. Empty for a purpose no workspace can turn off.
 */
export function emailSwitchWritePermissions(purposeId: EmailPurposeId): readonly PermissionKey[] {
  const purpose = EMAIL_PURPOSES.find((p) => p.id === purposeId)
  if (!purpose || purpose.mode !== 'switch') return []
  const own = PURPOSE_PERMISSION[purposeId] ?? MODULE_PERMISSION[purpose.module]
  return own ? [PERMISSIONS.SETTINGS_MANAGE, own] : [PERMISSIONS.SETTINGS_MANAGE]
}

/** Who may read the list of switches: anyone who can change at least one. */
export const EMAIL_SWITCH_READ_PERMISSIONS: readonly PermissionKey[] = [
  ...new Set(
    EMAIL_PURPOSES.filter((p) => p.mode === 'switch').flatMap((p) =>
      emailSwitchWritePermissions(p.id)
    )
  ),
]
