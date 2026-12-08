/** How long after the last such token the Install page keeps saying so. */
export const TOKEN_EXPIRY_NOTICE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000

/**
 * True when an identity token without a sound expiry was accepted recently
 * enough to be worth telling the admin about. `at` is the ISO time the last
 * one was accepted.
 */
export function isRecentTokenExpiryWarning(
  warning: { at: string } | null | undefined,
  now: Date = new Date()
): boolean {
  const at = Date.parse(warning?.at ?? '')
  if (!Number.isFinite(at)) return false
  return now.getTime() - at < TOKEN_EXPIRY_NOTICE_WINDOW_MS
}
