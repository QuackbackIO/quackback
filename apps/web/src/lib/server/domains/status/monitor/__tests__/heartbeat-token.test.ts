/**
 * Heartbeat ping tokens: the monitor's id plus a 128-bit secret, stored only
 * as a SHA-256 hash, and parsed strictly so a malformed token never reaches
 * the database.
 */
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { createId, type StatusComponentId } from '@quackback/ids'
import {
  HEARTBEAT_PING_PATH,
  generateHeartbeatToken,
  hashHeartbeatToken,
  parseHeartbeatToken,
} from '../heartbeat-token'

const id = createId('status_component') as StatusComponentId

describe('heartbeat tokens', () => {
  it('carries the monitor id and a fresh 128-bit secret, hashed with SHA-256', () => {
    const a = generateHeartbeatToken(id)
    const b = generateHeartbeatToken(id)
    expect(a.token).toMatch(/^[0-9a-f]{64}$/)
    expect(a.token).not.toBe(b.token)
    expect(a.hash).toBe(createHash('sha256').update(a.token).digest('hex'))
    expect(hashHeartbeatToken(a.token)).toBe(a.hash)
    expect(parseHeartbeatToken(a.token)).toEqual({ componentId: id, hash: a.hash })
  })

  it('refuses anything that is not exactly the token shape', () => {
    const { token } = generateHeartbeatToken(id)
    for (const bad of [
      '',
      token.slice(1),
      `${token}0`,
      token.toUpperCase(),
      `${token.slice(0, 63)}g`,
      `../${token.slice(3)}`,
      ' '.repeat(64),
      'x'.repeat(10_000),
    ]) {
      expect(parseHeartbeatToken(bad)).toBeNull()
    }
  })

  it('pings at one path under the REST API', () => {
    expect(HEARTBEAT_PING_PATH).toBe('/api/v1/status/heartbeat/')
  })
})
