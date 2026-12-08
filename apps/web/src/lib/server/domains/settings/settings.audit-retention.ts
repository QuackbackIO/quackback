/**
 * Audit-log retention window (settings family).
 *
 * Storage: `auditLogRetentionDays` in the generic `settings.metadata` JSON bag
 * (no dedicated column, no migration). A whole number of days:
 *   - absent or null: {@link DEFAULT_AUDIT_RETENTION_DAYS}
 *   - 0: keep every row
 *   - 1 and up: that many days, never fewer than
 *     {@link MIN_AUDIT_RETENTION_DAYS}
 *
 * The value decides what the daily prune deletes, and a deleted audit row
 * cannot be brought back. So anything stored that is not a whole number of
 * days resolves to "keep every row" rather than to a guess, and the row is
 * read fresh rather than from the settings cache.
 */
import { NotFoundError } from '@/lib/shared/errors'
import { logger } from '@/lib/server/logger'
import { readSettingsRow } from './settings.helpers'

const log = logger.child({ component: 'settings-audit-retention' })

/** Key inside the `settings.metadata` JSON bag. */
const METADATA_KEY = 'auditLogRetentionDays'

/** One year, the window when a workspace has not chosen one. */
export const DEFAULT_AUDIT_RETENTION_DAYS = 365

/** The shortest window a workspace can choose, short of keeping everything. */
export const MIN_AUDIT_RETENTION_DAYS = 30

/** Keep every row. */
export const KEEP_AUDIT_LOG_FOREVER = 0

export function resolveAuditLogRetentionDays(metadataJson: string | null): number {
  if (!metadataJson || metadataJson.trim() === '') return DEFAULT_AUDIT_RETENTION_DAYS

  let bag: unknown
  try {
    bag = JSON.parse(metadataJson)
  } catch {
    log.warn('settings metadata unreadable; audit log rows are kept')
    return KEEP_AUDIT_LOG_FOREVER
  }
  if (bag === null) return DEFAULT_AUDIT_RETENTION_DAYS
  if (typeof bag !== 'object' || Array.isArray(bag)) {
    log.warn('settings metadata unreadable; audit log rows are kept')
    return KEEP_AUDIT_LOG_FOREVER
  }
  const stored = (bag as Record<string, unknown>)[METADATA_KEY]
  // A cleared value is the same as one never set.
  if (stored === undefined || stored === null) return DEFAULT_AUDIT_RETENTION_DAYS
  if (typeof stored !== 'number' || !Number.isInteger(stored) || stored < 0) {
    log.warn(
      { stored_type: typeof stored },
      'auditLogRetentionDays is not a whole number of days; audit log rows are kept'
    )
    return KEEP_AUDIT_LOG_FOREVER
  }
  if (stored === KEEP_AUDIT_LOG_FOREVER) return KEEP_AUDIT_LOG_FOREVER
  return Math.max(stored, MIN_AUDIT_RETENTION_DAYS)
}

/**
 * The window the daily prune applies. A workspace with no settings row has
 * chosen nothing, so it gets the default. A failed read throws: the caller
 * skips the run rather than prune on an assumed window.
 */
export async function getAuditLogRetentionDays(): Promise<number> {
  let metadata: string | null
  try {
    metadata = (await readSettingsRow('fresh')).metadata
  } catch (error) {
    if (error instanceof NotFoundError) return DEFAULT_AUDIT_RETENTION_DAYS
    throw error
  }
  return resolveAuditLogRetentionDays(metadata)
}
