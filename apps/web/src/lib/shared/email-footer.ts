/**
 * The workspace's email footer: one plain text shown at the bottom of every
 * email, above the unsubscribe and preference lines. Pure and client-safe: the
 * server stores and applies it, the Sender tab reads the cap.
 */

/** The longest footer, in characters, line breaks included. */
export const EMAIL_FOOTER_MAX_LENGTH = 300

/**
 * A footer as stored: line breaks as `\n`, control characters (other than a
 * tab and line breaks) dropped, surrounding blank space trimmed. Markup and
 * links stay as typed; emails draw the text escaped and never link it.
 */
export function normalizeEmailFooter(raw: string): string {
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '')
    .trim()
}
