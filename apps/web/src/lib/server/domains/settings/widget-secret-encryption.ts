/**
 * The widget signing secret as stored in `settings.widget_secret`.
 *
 * The column holds one of two forms:
 *
 * - Plain: `wgt_` followed by hex. No dots.
 * - Sealed: the `encryption.ts` wire format, three base64url parts joined by
 *   dots, under the `widget-secret` purpose.
 *
 * The two cannot be confused. A plain secret never contains a dot and a sealed
 * value always contains two, so the form is read from the value itself and no
 * marker column is needed. Readers accept both forms.
 */
import { decrypt, encrypt } from '@/lib/server/encryption'
import { InternalError } from '@/lib/shared/errors'
import { isPlainWidgetSecret } from '@/lib/shared/widget/stored-secret'

const PURPOSE = 'widget-secret'

/** Shown to an admin when the stored secret cannot be opened. */
export const WIDGET_SECRET_UNREADABLE_MESSAGE =
  'The widget signing secret could not be read. Regenerate it under Settings, Widget, Install, ' +
  'then put the new secret in your app.'

/**
 * The stored secret cannot be opened with this install's key. Regenerating the
 * secret is the fix: it replaces the stored value and does not read the old one.
 */
export class WidgetSecretUnreadableError extends InternalError {
  constructor(cause?: unknown) {
    super('WIDGET_SECRET_UNREADABLE', WIDGET_SECRET_UNREADABLE_MESSAGE, cause)
    this.name = 'WidgetSecretUnreadableError'
  }
}

/** Seal a widget signing secret for storage. */
export function encryptWidgetSecret(secret: string): string {
  return encrypt(secret, PURPOSE)
}

/**
 * The signing secret for a stored value, whichever form it is stored in.
 * Throws {@link WidgetSecretUnreadableError} when a sealed value does not open.
 */
export function readStoredWidgetSecret(stored: string): string {
  if (isPlainWidgetSecret(stored)) return stored
  try {
    return decrypt(stored, PURPOSE)
  } catch (err) {
    throw new WidgetSecretUnreadableError(err)
  }
}
