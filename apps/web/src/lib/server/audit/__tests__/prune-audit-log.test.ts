/**
 * `pruneAuditLog` retention sweep.
 *
 * Runs once a day to drop audit_log rows older than the workspace's
 * `auditLogRetentionDays` window. `0` or any non-positive value is a no-op so
 * operators can keep history forever, and a window that cannot be read
 * deletes nothing.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockExecute = vi.fn()
const mockRetentionDays = vi.fn()

vi.mock('@/lib/server/db', () => ({
  db: { execute: (...a: unknown[]) => mockExecute(...a) },
}))

vi.mock('@/lib/server/domains/settings/settings.audit-retention', () => ({
  getAuditLogRetentionDays: () => mockRetentionDays(),
}))

const { pruneAuditLog } = await import('../log')

/** The interval the DELETE was sent with, e.g. `30 days`. */
function deletedOlderThan(): string | undefined {
  const query = mockExecute.mock.calls[0]?.[0] as { queryChunks: unknown[] }
  return query.queryChunks.find((c): c is string => typeof c === 'string' && / days$/.test(c))
}

beforeEach(() => {
  vi.clearAllMocks()
  mockExecute.mockResolvedValue({ count: 0 })
  mockRetentionDays.mockResolvedValue(365)
})

describe('pruneAuditLog', () => {
  it('deletes rows older than the workspace window', async () => {
    mockRetentionDays.mockResolvedValue(90)
    mockExecute.mockResolvedValue({ count: 7 })
    const deleted = await pruneAuditLog()
    expect(deleted).toBe(7)
    expect(mockExecute).toHaveBeenCalledTimes(1)
    expect(deletedOlderThan()).toBe('90 days')
  })

  it('deletes nothing when the workspace window is 0', async () => {
    mockRetentionDays.mockResolvedValue(0)
    expect(await pruneAuditLog()).toBe(0)
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('rejects without deleting when the window cannot be read', async () => {
    mockRetentionDays.mockRejectedValue(new Error('settings read failed'))
    await expect(pruneAuditLog()).rejects.toThrow('settings read failed')
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('takes an explicit retentionDays over the workspace window', async () => {
    mockRetentionDays.mockResolvedValue(0)
    mockExecute.mockResolvedValue({ count: 12 })
    const deleted = await pruneAuditLog({ retentionDays: 30 })
    expect(deleted).toBe(12)
    expect(deletedOlderThan()).toBe('30 days')
    expect(mockRetentionDays).not.toHaveBeenCalled()
  })

  it('short-circuits to 0 without hitting the DB when retentionDays=0', async () => {
    const deleted = await pruneAuditLog({ retentionDays: 0 })
    expect(deleted).toBe(0)
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('short-circuits to 0 when retentionDays is negative', async () => {
    const deleted = await pruneAuditLog({ retentionDays: -1 })
    expect(deleted).toBe(0)
    expect(mockExecute).not.toHaveBeenCalled()
  })

  it('falls back to result.length when result.count is undefined', async () => {
    mockExecute.mockResolvedValue({ length: 3 })
    const deleted = await pruneAuditLog()
    expect(deleted).toBe(3)
  })

  it('returns 0 when neither count nor length is exposed (defensive)', async () => {
    mockExecute.mockResolvedValue({})
    const deleted = await pruneAuditLog()
    expect(deleted).toBe(0)
  })
})
