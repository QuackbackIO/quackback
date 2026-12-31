/**
 * Default SLA policy (settings family).
 *
 * Storage: rides in the generic `settings.metadata` JSON bag (no dedicated
 * column, no migration), same as the workflows abandoned-auto-close family.
 * Reads default at read time (`DEFAULT_SLA_POLICY_SETTINGS`, no policy) so a
 * workspace that never touched it starts conversations without a stamp.
 */
import { isTypeId } from '@quackback/ids'
import { logger } from '@/lib/server/logger'
import { ValidationError } from '@/lib/shared/errors'
import {
  DEFAULT_SLA_POLICY_SETTINGS,
  defaultSlaPolicySchema,
  type DefaultSlaPolicySettings,
  type UpdateDefaultSlaPolicyInput,
} from '@/lib/shared/sla/default-policy'
import type { Database, Transaction } from '@/lib/server/db'
import {
  type SettingsWriteOptions,
  wrapDbError,
  writeMetadataKey,
  requireSettingsCached,
} from './settings.helpers'

export type { DefaultSlaPolicySettings, UpdateDefaultSlaPolicyInput }

const log = logger.child({ component: 'settings-sla-default' })

/** Key inside the `settings.metadata` JSON bag. */
const METADATA_KEY = 'defaultSlaPolicy'

export function resolveDefaultSlaPolicy(metadataJson: string | null): DefaultSlaPolicySettings {
  if (!metadataJson) return DEFAULT_SLA_POLICY_SETTINGS
  try {
    const meta = JSON.parse(metadataJson) as Record<string, unknown>
    const parsed = defaultSlaPolicySchema.safeParse(meta[METADATA_KEY])
    return parsed.success ? parsed.data : DEFAULT_SLA_POLICY_SETTINGS
  } catch {
    return DEFAULT_SLA_POLICY_SETTINGS
  }
}

export async function getDefaultSlaPolicySettings(
  tx?: Transaction
): Promise<DefaultSlaPolicySettings> {
  try {
    const org = tx ? await tx.query.settings.findFirst() : await requireSettingsCached()
    return resolveDefaultSlaPolicy(org?.metadata ?? null)
  } catch (error) {
    log.error({ err: error }, 'get default SLA policy settings failed')
    wrapDbError('fetch default SLA policy settings', error)
  }
}

export async function validateDefaultPolicy(
  policyId: string | null,
  executor?: Database | Transaction
) {
  if (policyId === null) return
  const { getSlaPolicy } = await import('@/lib/server/domains/sla/sla-policy.service')
  if (!isTypeId(policyId, 'sla_policy') || !(await getSlaPolicy(policyId, executor))) {
    throw new ValidationError('SLA_POLICY_NOT_FOUND', 'Choose a live SLA policy')
  }
}

export async function updateDefaultSlaPolicySettings(
  input: UpdateDefaultSlaPolicyInput,
  options: SettingsWriteOptions = {}
): Promise<DefaultSlaPolicySettings> {
  log.info(input, 'update default SLA policy settings')
  try {
    const validated = defaultSlaPolicySchema.parse(input)
    await validateDefaultPolicy(validated.policyId, options.executor)
    await writeMetadataKey(METADATA_KEY, validated, options)
    return validated
  } catch (error) {
    log.error({ err: error }, 'update default SLA policy settings failed')
    wrapDbError('update default SLA policy settings', error)
  }
}
