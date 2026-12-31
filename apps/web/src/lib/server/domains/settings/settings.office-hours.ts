/**
 * Office-hours settings family: the ONE workspace weekly schedule.
 *
 * Its own module per the settings-growth rule. The client-safe type + resolver
 * live in `@/lib/shared/office-hours`; this module owns the write-time zod schema
 * and persistence.
 *
 * Storage: no dedicated column exists and Phase 1 ships without a migration, so
 * the schedule rides in the generic `settings.metadata` JSON bag (the same
 * no-new-table pattern the instance-id telemetry uses). Reads default to 24/7
 * when the key is absent. Holiday dates ride on the schedule itself (the
 * `holidays` key the clock engine skips); per-team schedules remain out of
 * scope for this object.
 */
import { z } from 'zod'
import { logger } from '@/lib/server/logger'
import {
  DEFAULT_OFFICE_HOURS_SCHEDULE,
  officeHoursIntervalSchema,
  officeHoursScheduleSchema,
  officeHoursScheduleFromLegacyDays,
  parseHm,
} from '@/lib/shared/office-hours'
import type { Transaction } from '@/lib/server/db'
import type { OfficeHoursSchedule, OfficeHoursScheduleInput } from '@/lib/shared/office-hours'
import {
  wrapDbError,
  writeMetadataKey,
  requireSettings,
  requireSettingsCached,
  type SettingsWriteOptions,
} from './settings.helpers'

export { DEFAULT_OFFICE_HOURS_SCHEDULE, officeHoursIntervalSchema, officeHoursScheduleSchema }
export type { OfficeHoursSchedule, OfficeHoursScheduleInput }

const log = logger.child({ component: 'settings-office-hours' })

/** Key inside the `settings.metadata` JSON bag where the schedule is stored. */
const METADATA_KEY = 'officeHours'

/**
 * Resolve the schedule from the stored settings row.
 *
 * Precedence:
 *  1. An explicit `officeHours` key in the `metadata` bag (canonical) — even a
 *     disabled one wins, since it means an admin saved through the new page.
 *  2. Read-time fallback: no metadata key yet but the released
 *     `widgetConfig.messenger.officeHours` is present and enabled — convert it so
 *     upgraders keep their configured hours. Not written back; the next explicit
 *     save through the admin page persists canonically.
 *  3. Default 24/7.
 */
export function resolveOfficeHoursSchedule(
  metadataJson: string | null,
  widgetConfigJson: string | null,
  strict = false
): OfficeHoursSchedule {
  if (metadataJson) {
    try {
      const meta = JSON.parse(metadataJson) as Record<string, unknown>
      if (METADATA_KEY in meta) {
        if (strict) return officeHoursScheduleSchema.parse(meta[METADATA_KEY])
        const parsed = officeHoursScheduleSchema.safeParse(meta[METADATA_KEY])
        return parsed.success ? parsed.data : DEFAULT_OFFICE_HOURS_SCHEDULE
      }
    } catch (error) {
      if (strict) throw error
      // Fall through to the legacy fallback / default on unparseable metadata.
    }
  }
  const legacy = readLegacyOfficeHours(widgetConfigJson, strict)
  if (legacy?.enabled) return officeHoursScheduleFromLegacyDays(legacy)
  return DEFAULT_OFFICE_HOURS_SCHEDULE
}

// The legacy converter silently drops unreadable days. An opening SLA
// cannot treat a broken schedule as round-the-clock availability.
const legacyTime = z.string().refine((value) => Number.isFinite(parseHm(value)))
const legacyHours = z.discriminatedUnion('enabled', [
  z.object({ enabled: z.literal(false) }),
  z.object({
    enabled: z.literal(true),
    timezone: officeHoursScheduleSchema.shape.timezone.optional(),
    days: z
      .array(
        z
          .union([
            z.object({ enabled: z.literal(false) }),
            z.object({ enabled: z.literal(true), start: legacyTime, end: legacyTime }),
          ])
          .nullable()
      )
      .max(7),
  }),
])

/** Pull the released `messenger.officeHours` blob out of raw widget-config JSON. */
function readLegacyOfficeHours(
  widgetConfigJson: string | null,
  strict: boolean
): Parameters<typeof officeHoursScheduleFromLegacyDays>[0] {
  if (!widgetConfigJson) return null
  try {
    const wc = JSON.parse(widgetConfigJson) as { messenger?: { officeHours?: unknown } }
    const oh = wc?.messenger?.officeHours
    if (strict && oh !== undefined) return legacyHours.parse(oh)
    return oh && typeof oh === 'object'
      ? (oh as Parameters<typeof officeHoursScheduleFromLegacyDays>[0])
      : null
  } catch (error) {
    if (strict) throw error
    return null
  }
}

export async function getOpeningOfficeHoursSchedule(tx: Transaction) {
  const org = await requireSettings(tx)
  try {
    return resolveOfficeHoursSchedule(org.metadata, org.widgetConfig, true)
  } catch {
    return null
  }
}

export async function getOfficeHoursSchedule(tx?: Transaction): Promise<OfficeHoursSchedule> {
  try {
    const org = tx ? await requireSettings(tx) : await requireSettingsCached()
    return resolveOfficeHoursSchedule(org.metadata, org.widgetConfig)
  } catch (error) {
    log.error({ err: error }, 'get office hours failed')
    wrapDbError('fetch office hours', error)
  }
}

/**
 * Persist the schedule into the shared `settings.metadata` bag (sibling keys —
 * e.g. the telemetry instance id — survive the read-modify-write).
 */
export async function updateOfficeHoursSchedule(
  input: OfficeHoursScheduleInput,
  options: SettingsWriteOptions = {}
): Promise<OfficeHoursSchedule> {
  log.info('update office hours')
  try {
    const validated = officeHoursScheduleSchema.parse(input)
    await writeMetadataKey(METADATA_KEY, validated, options)
    return validated
  } catch (error) {
    log.error({ err: error }, 'update office hours failed')
    wrapDbError('update office hours', error)
  }
}
