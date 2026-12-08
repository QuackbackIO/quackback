/**
 * How the stored `auditLogRetentionDays` resolves to the window the daily
 * prune applies. Anything that is not a whole number of days keeps every row,
 * because a pruned audit row cannot be brought back.
 */
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_AUDIT_RETENTION_DAYS,
  MIN_AUDIT_RETENTION_DAYS,
  resolveAuditLogRetentionDays,
} from '../settings.audit-retention'

const stored = (value: unknown) => JSON.stringify({ auditLogRetentionDays: value })

describe('resolveAuditLogRetentionDays', () => {
  it('defaults to a year, with a 30 day floor', () => {
    expect(DEFAULT_AUDIT_RETENTION_DAYS).toBe(365)
    expect(MIN_AUDIT_RETENTION_DAYS).toBe(30)
  })

  it('is the default when nothing is stored or the key is absent or null', () => {
    expect(resolveAuditLogRetentionDays(null)).toBe(365)
    expect(resolveAuditLogRetentionDays('')).toBe(365)
    expect(resolveAuditLogRetentionDays('null')).toBe(365)
    expect(resolveAuditLogRetentionDays(JSON.stringify({ other: 1 }))).toBe(365)
    expect(resolveAuditLogRetentionDays(stored(null))).toBe(365)
  })

  it('is the stored number of days', () => {
    expect(resolveAuditLogRetentionDays(stored(90))).toBe(90)
    expect(resolveAuditLogRetentionDays(stored(3650))).toBe(3650)
  })

  it('keeps every row at 0', () => {
    expect(resolveAuditLogRetentionDays(stored(0))).toBe(0)
  })

  it('raises a window below the floor to the floor', () => {
    expect(resolveAuditLogRetentionDays(stored(1))).toBe(30)
    expect(resolveAuditLogRetentionDays(stored(29))).toBe(30)
    expect(resolveAuditLogRetentionDays(stored(30))).toBe(30)
  })

  it('keeps every row when the stored value is not a whole number of days', () => {
    for (const value of ['90', -5, 12.5, {}, [], true]) {
      expect(resolveAuditLogRetentionDays(stored(value)), JSON.stringify(value)).toBe(0)
    }
  })

  it('keeps every row when the metadata is not a JSON object', () => {
    expect(resolveAuditLogRetentionDays('not json')).toBe(0)
    expect(resolveAuditLogRetentionDays('[1]')).toBe(0)
    expect(resolveAuditLogRetentionDays('7')).toBe(0)
  })
})
