/**
 * Whether this process's prober is refusing to start, kept apart from the
 * prober itself so the readiness probe can report it without loading the
 * prober. Informational only: monitor checks stopping must never take the web
 * tier out of rotation.
 */

/** The registry tables a pooled prober found missing at its last preflight; null otherwise. */
let refusedTables: readonly string[] | null = null

export function setProberRefused(missing: readonly string[] | null): void {
  refusedTables = missing
}

/** `'refused'` while the prober will not start for want of registry tables. */
export function proberStatus(): 'refused' | null {
  return refusedTables === null ? null : 'refused'
}
