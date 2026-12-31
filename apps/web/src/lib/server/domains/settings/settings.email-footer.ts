/**
 * The workspace email footer: one plain text shown at the bottom of every
 * email, above the unsubscribe and preference lines.
 *
 * Storage: `emailSettings.footer` in the `settings.metadata` bag, beside the
 * email switches (settings.email-switches.ts), so no migration. Missing means
 * no footer. Emails read it through the branding resolver at send time.
 */
import { logger } from '@/lib/server/logger'
import { recordAuditEvent } from '@/lib/server/audit/log'
import { ForbiddenError, ValidationError } from '@/lib/shared/errors'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { EMAIL_FOOTER_MAX_LENGTH, normalizeEmailFooter } from '@/lib/shared/email-footer'
import { readSettingsRow, writeLockedSettings, writeMetadataKey } from './settings.helpers'
import {
  METADATA_KEY,
  storedEmailSettings,
  type EmailSwitchCaller,
} from './settings.email-switches'

const log = logger.child({ component: 'settings-email-footer' })

export interface EmailFooter {
  /** The footer text, `''` when the workspace has none. */
  footer: string
}

/** The footer stored in a settings row's metadata, `''` when there is none. */
export function resolveEmailFooter(metadataJson: string | null): string {
  const footer = storedEmailSettings(metadataJson).footer
  return typeof footer === 'string' ? footer : ''
}

function assertMayManage(has: (permission: typeof PERMISSIONS.SETTINGS_MANAGE) => boolean) {
  if (!has(PERMISSIONS.SETTINGS_MANAGE))
    throw new ForbiddenError(
      'FORBIDDEN',
      `Requires the '${PERMISSIONS.SETTINGS_MANAGE}' permission`
    )
}

/** The footer. Needs settings.manage. */
export async function getEmailFooter(caller: EmailSwitchCaller): Promise<EmailFooter> {
  assertMayManage(caller.reads ?? caller.holds)
  return { footer: resolveEmailFooter((await readSettingsRow('cached')).metadata) }
}

/**
 * Set the footer; an empty one removes it. Refuses a caller without
 * settings.manage and text over the cap, and records a change in the audit log
 * (saving the text it already has changes and records nothing).
 */
export async function setEmailFooter(
  caller: EmailSwitchCaller,
  input: { footer: string }
): Promise<EmailFooter> {
  assertMayManage(caller.holds)
  if (typeof input.footer !== 'string')
    throw new ValidationError('EMAIL_FOOTER_INVALID', 'The footer must be text')
  const footer = normalizeEmailFooter(input.footer)
  if (footer.length > EMAIL_FOOTER_MAX_LENGTH)
    throw new ValidationError(
      'EMAIL_FOOTER_TOO_LONG',
      `The footer is ${footer.length} characters; the most is ${EMAIL_FOOTER_MAX_LENGTH}`
    )

  // The text this change starts from is read under the row lock, so two
  // identical saves at once change and audit it once.
  const before = await writeLockedSettings({}, async (tx, row) => {
    const current = resolveEmailFooter(row.metadata)
    if (current === footer) return null
    log.info({ length: footer.length }, 'set email footer')
    await writeMetadataKey(
      METADATA_KEY,
      (stored) => {
        const { footer: _previous, ...rest } = storedEmailSettings(stored)
        return footer ? { ...rest, footer } : rest
      },
      { executor: tx }
    )
    return current
  })

  if (before !== null)
    await recordAuditEvent({
      event: 'email.footer.changed',
      actor: caller.auditActor,
      headers: caller.headers,
      target: { type: 'email_footer', id: 'workspace' },
      before: { footer: before },
      after: { footer },
    })
  return { footer }
}
