import type { ApiKey } from './api-key.types'

/**
 * An API key as an audit row shows it: what it is and what it may do. The key
 * itself is never included; the prefix is the public part a person sees in the
 * list.
 */
export function apiKeyAuditView(key: ApiKey) {
  return {
    name: key.name,
    kind: key.kind,
    keyPrefix: key.keyPrefix,
    scopes: key.scopes,
    expiresAt: key.expiresAt ? new Date(key.expiresAt).toISOString() : null,
  }
}
