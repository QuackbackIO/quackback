/** Every widget signing secret starts with this. */
export const WIDGET_SECRET_PREFIX = 'wgt_'

/**
 * True when a stored `settings.widget_secret` value is the signing secret
 * itself. Any other non-empty value is sealed and has to be opened with the
 * install's key before it can sign or verify anything.
 *
 * A sealed value is three base64url parts joined by dots, and base64url can
 * spell `wgt_`, so the prefix alone does not settle it. A plain secret never
 * contains a dot.
 */
export function isPlainWidgetSecret(stored: string): boolean {
  return stored.startsWith(WIDGET_SECRET_PREFIX) && !stored.includes('.')
}
