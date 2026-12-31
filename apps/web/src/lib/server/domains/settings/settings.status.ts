/**
 * Status page settings family (Status Product Spec §3): enablement, the
 * page visibility ladder (public / authenticated / segments), and the
 * email switches. Portal chrome lives in Portal → Navigation. The page
 * publishes from the Status toggle on Settings → General.
 *
 * Storage: like changelog and office-hours settings, these ride in the
 * generic `settings.metadata` JSON bag (no dedicated column, no migration).
 * Reads default at read time so a workspace that never customized them still
 * resolves the full default set.
 */
import {
  DEFAULT_STATUS_SETTINGS,
  statusSettingsSchema,
  type StatusSettings,
  type UpdateStatusSettingsInput,
} from '@/lib/shared/status-settings'
import { isValidTypeId, type SegmentId } from '@quackback/ids'
import {
  and,
  db,
  inArray,
  isNull,
  segments,
  type Database,
  type Transaction,
} from '@/lib/server/db'
import { ValidationError } from '@/lib/shared/errors'
import { logger } from '@/lib/server/logger'
import {
  wrapDbError,
  writeMetadataKey,
  requireSettingsCached,
  type SettingsWriteOptions,
} from './settings.helpers'

export { DEFAULT_STATUS_SETTINGS }
export type { StatusSettings, UpdateStatusSettingsInput }

const log = logger.child({ component: 'settings-status' })

/** Key inside the `settings.metadata` JSON bag. */
const METADATA_KEY = 'statusSettings'

/** Resolve status settings from the stored settings row's metadata bag. */
export function resolveStatusSettings(metadataJson: string | null): StatusSettings {
  if (!metadataJson) return DEFAULT_STATUS_SETTINGS
  try {
    const meta = JSON.parse(metadataJson) as Record<string, unknown>
    const parsed = statusSettingsSchema.safeParse(meta[METADATA_KEY])
    return { ...DEFAULT_STATUS_SETTINGS, ...(parsed.success ? parsed.data : {}) }
  } catch {
    return DEFAULT_STATUS_SETTINGS
  }
}

export async function getStatusSettings(): Promise<StatusSettings> {
  try {
    const org = await requireSettingsCached()
    return resolveStatusSettings(org.metadata)
  } catch (error) {
    log.error({ err: error }, 'get status settings failed')
    wrapDbError('fetch status settings', error)
  }
}

/** Empty lists are allowed. In segment mode an empty list keeps the page private. */
export async function validateStatusSegments(
  ids?: string[],
  executor: Database | Transaction = db
) {
  if (!ids?.length) return
  if (ids.length > 500 || ids.some((value) => !isValidTypeId(value, 'segment')))
    throw new ValidationError('VALIDATION_ERROR', 'Choose up to 500 workspace segments.')
  const found = await executor
    .select({ id: segments.id })
    .from(segments)
    .where(and(inArray(segments.id, ids as SegmentId[]), isNull(segments.deletedAt)))
  if (found.length !== ids.length)
    throw new ValidationError(
      'VALIDATION_ERROR',
      'Choose distinct active segments from this workspace.'
    )
}

export async function updateStatusSettings(
  input: UpdateStatusSettingsInput,
  options: SettingsWriteOptions = {}
): Promise<StatusSettings> {
  await validateStatusSegments(input.allowedSegmentIds, options.executor)
  log.info('update status settings')
  try {
    const validated = statusSettingsSchema.parse(input)
    return await writeMetadataKey(
      METADATA_KEY,
      (stored) => ({
        ...resolveStatusSettings(stored),
        ...validated,
      }),
      options
    )
  } catch (error) {
    log.error({ err: error }, 'update status settings failed')
    wrapDbError('update status settings', error)
  }
}
