/**
 * Heartbeat ping tokens.
 *
 * A token is the monitor's id (its UUID as 32 hex characters) followed by a
 * 128-bit random secret (32 hex characters): 64 lowercase hex characters in
 * all, safe in a URL path. Only its SHA-256 hash is stored
 * (`status_monitor_state.heartbeat_token_hash`), so the ping URL is shown
 * once, when it is issued, and a new one replaces it.
 *
 * Parsing is strict and needs no database, so a malformed token is refused
 * before any read.
 */
import { createHash, randomBytes } from 'node:crypto'
import { fromUuid, toUuid, type StatusComponentId } from '@quackback/ids'

/** Where pings land; the token follows. */
export const HEARTBEAT_PING_PATH = '/api/v1/status/heartbeat/'

const TOKEN_PATTERN = /^[0-9a-f]{64}$/

export function hashHeartbeatToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

/** A new token for the monitor, and the hash to store. */
export function generateHeartbeatToken(componentId: StatusComponentId): {
  token: string
  hash: string
} {
  const token = toUuid(componentId).replaceAll('-', '') + randomBytes(16).toString('hex')
  return { token, hash: hashHeartbeatToken(token) }
}

/** The monitor a token names and its hash, or null when it is not a token. */
export function parseHeartbeatToken(
  raw: string
): { componentId: StatusComponentId; hash: string } | null {
  if (raw.length !== 64 || !TOKEN_PATTERN.test(raw)) return null
  const hex = raw.slice(0, 32)
  const uuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  try {
    return {
      componentId: fromUuid('status_component', uuid) as StatusComponentId,
      hash: hashHeartbeatToken(raw),
    }
  } catch {
    return null
  }
}
