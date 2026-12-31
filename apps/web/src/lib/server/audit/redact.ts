/**
 * What an audit row may show of a value that can carry a secret. Pure, so a
 * server function module can import it without the database stack.
 */

/** The host of a URL, or null for anything that does not parse as one. */
export function urlHost(value: string | null | undefined): string | null {
  if (!value) return null
  try {
    return new URL(value).host || null
  } catch {
    return null
  }
}

/**
 * A notification destination as an audit row may show it. Some integrations
 * address a destination by its delivery URL, which is a credential, so a URL
 * is reduced to its host; a plain channel id is kept.
 */
export function auditableDestination(channelId: string): string {
  return urlHost(channelId) ?? channelId
}

/** The keys an input set, sorted: which fields changed, without their values. */
export function changedFields(input: Record<string, unknown>): string[] {
  return Object.keys(input)
    .filter((key) => input[key] !== undefined)
    .sort()
}
