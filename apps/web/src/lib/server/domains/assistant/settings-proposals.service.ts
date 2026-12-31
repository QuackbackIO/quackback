import {
  AREAS,
  requireAreaPermission,
  areaValues,
  assertWorkspaceNameWritable,
} from './settings-proposals.areas'
export { getSettingsForActor } from './settings-proposals.areas'
import {
  JSON_COLUMNS,
  SCALAR_COLUMNS,
  equal,
  at,
  put,
  leaves,
  columnValue,
  settingsStorageEffects,
  type SettingsApplyReceipt,
  type SettingsStorageColumn,
} from './settings-proposals.storage'
export type { SettingsApplyReceipt } from './settings-proposals.storage'
import type { BrandingConfig } from '@/lib/server/domains/settings/settings.types'
import { PICKED_KEYS } from '@/lib/shared/theme/base'
import { assertNotManaged } from '@/lib/server/config-file/managed-guard'
import { officeHoursScheduleSchema } from '@/lib/shared/office-hours'
import { db, eq, settings, type Database, type Transaction } from '@/lib/server/db'
import type { Actor } from '@/lib/server/policy/types'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { NotFoundError, ValidationError } from '@/lib/shared/errors'
import {
  settingsChangeInputSchema,
  settingsPatchSchemas,
  settingsProposalSchema,
  selectSettingsChanges,
  type SettingsEffect,
  type SettingsArea,
  type SettingsChange,
  type SettingsChangeInput,
  type SettingsProposal,
} from '@/lib/shared/assistant/settings-proposals'
import {
  saveLogoKey,
  updateBrandingConfig,
  updateWorkspaceName,
} from '@/lib/server/domains/settings/settings.media'
import {
  updateHelpCenterConfig,
  updateFeatureFlags,
} from '@/lib/server/domains/settings/settings.service'
import { updateWidgetConfig } from '@/lib/server/domains/settings/settings.widget'
import { updateOfficeHoursSchedule } from '@/lib/server/domains/settings/settings.office-hours'
import {
  updateDefaultSlaPolicySettings,
  validateDefaultPolicy,
} from '@/lib/server/domains/settings/settings.sla-default'
import { updateEmailAutoAck } from '@/lib/server/domains/settings/settings.email-auto-ack'
import { updateConversationRouting } from '@/lib/server/domains/settings/settings.conversation-routing'
import {
  updateWorkflowAbandonedAutoCloseSettings,
  updateWorkflowCloseSpamSettings,
} from '@/lib/server/domains/settings/settings.workflows'
import {
  updateStatusSettings,
  validateStatusSegments,
} from '@/lib/server/domains/settings/settings.status'
import { updateChangelogSettings } from '@/lib/server/domains/settings/settings.changelog'
import { writeLanguagesArea } from '@/lib/server/domains/settings/settings.languages-area'
import { switchesForFirstLanguage } from '@/lib/server/domains/settings/supported-languages.write'
import {
  deepMerge,
  parseJsonOrNull,
  requireSettings,
} from '@/lib/server/domains/settings/settings.helpers'

import { getS3Object, getPublicUrlOrNull } from '@/lib/server/storage/s3'
import { activationEffects } from './settings-proposals.effects'
export { messengerEffects } from './settings-proposals.effects'

export type { SettingsChangeInput, SettingsProposal }
export async function prepareSettingsChanges(
  actor: Actor,
  inputs: SettingsChangeInput[],
  executor: Database | Transaction = db
): Promise<SettingsProposal> {
  if (inputs.length === 0 || inputs.length > 20)
    throw new ValidationError('INVALID_SETTINGS_PROPOSAL', 'Choose at least one change.')
  const row = await requireSettings(executor)
  const changes = new Map<string, SettingsChange>()
  for (const input of inputs) {
    const { area, patch: asked } = settingsChangeInputSchema.parse(input)
    await requireAreaPermission(actor, area, executor)
    if (area === 'default_sla') await validateDefaultPolicy(asked.policyId, executor)
    if (area === 'status') await validateStatusSegments(asked.allowedSegmentIds, executor)
    if (area === 'portal') assertWorkspaceNameWritable(row)
    const before = areaValues(row, area)
    const patch =
      area === 'languages' ? { ...switchesForFirstLanguage(row, asked), ...asked } : asked
    for (const entry of leaves(patch)) {
      const previous = at(before, entry.path) ?? null
      const id = `${area}.${entry.path.join('.')}`
      if (equal(previous, entry.value)) {
        changes.delete(id)
        continue
      }
      const effects = activationEffects(row, id, entry.value === true)
      changes.set(id, {
        id,
        area,
        path: entry.path,
        before: previous,
        after: entry.value,
        settingsHref: AREAS[area].href,
        ...(effects ? { effects } : {}),
      })
    }
  }
  if (changes.size === 0)
    throw new ValidationError('SETTINGS_ALREADY_MATCH', 'These settings already match.')
  return settingsProposalSchema.parse({
    kind: 'settings',
    version: 1,
    changes: [...changes.values()],
  })
}
const DEFAULT_LANGUAGE = 'languages.defaultLanguage'

/**
 * The stored theme without the colours kept as picked for those a patch
 * sets: the patch's colour is the one picked now, and a kept one beside it
 * would be drawn in its place.
 */
export function withoutPicksSetBy(stored: BrandingConfig, patch: BrandingConfig): BrandingConfig {
  const out: BrandingConfig = { ...stored }
  for (const mode of ['light', 'dark'] as const) {
    const side = stored[mode]
    const set = patch[mode]
    if (!side || !set) continue
    const next: Record<string, unknown> = { ...side }
    for (const [key, picked] of Object.entries(PICKED_KEYS)) {
      const value = (set as Record<string, unknown>)[key]
      if (value !== undefined && value !== next[key] && !(picked in set)) delete next[picked]
    }
    out[mode] = next as BrandingConfig[typeof mode]
  }
  return out
}

async function writeArea(
  tx: Transaction,
  area: SettingsArea,
  patch: Record<string, unknown>,
  effects: ReadonlySet<SettingsEffect>,
  unchanged: Record<string, unknown>
) {
  const options = { executor: tx }
  switch (area) {
    case 'branding': {
      const { logoKey, ...configPatch } = patch
      // Only the patch is validated: the stored config keeps whatever the
      // branding page saved, including values the model may not propose.
      if (Object.keys(configPatch).length > 0) {
        const row = await requireSettings(tx)
        const brandingPatch = settingsPatchSchemas.branding.parse(configPatch) as BrandingConfig
        await updateBrandingConfig(
          deepMerge(
            withoutPicksSetBy(
              parseJsonOrNull<BrandingConfig>(row.brandingConfig) ?? {},
              brandingPatch
            ),
            brandingPatch
          ),
          options
        )
      }
      if (logoKey !== undefined) {
        await verifyRehostedLogoKey(logoKey)
        await saveLogoKey(logoKey as string, options)
      }
      break
    }
    case 'portal': {
      const data = settingsPatchSchemas.portal.parse(patch)
      if (data.displayName !== undefined) await updateWorkspaceName(data.displayName, options)
      break
    }
    case 'messenger': {
      const { enabled, welcomeMessage } = settingsPatchSchemas.messenger.parse(patch)
      if (enabled === true && effects.has('supportInbox'))
        await updateFeatureFlags({ supportInbox: true }, options)
      await updateWidgetConfig(
        {
          ...(enabled !== undefined ? { tabs: { messenger: enabled } } : {}),
          ...(enabled === true && effects.has('widget') ? { enabled: true } : {}),
          ...(welcomeMessage !== undefined ? { messenger: { welcomeMessage } } : {}),
        },
        options
      )
      break
    }
    case 'modules':
      await updateFeatureFlags(settingsPatchSchemas.modules.parse(patch), options)
      break
    case 'office_hours':
      await updateOfficeHoursSchedule(
        officeHoursScheduleSchema.parse({
          ...areaValues(await requireSettings(tx), area),
          ...settingsPatchSchemas.office_hours.parse(patch),
        }),
        options
      )
      break
    case 'routing':
      await updateConversationRouting(
        { ...settingsPatchSchemas.routing.parse(patch), strategy: 'auto_assign_active' },
        options
      )
      break
    case 'email_ack':
      await updateEmailAutoAck(settingsPatchSchemas.email_ack.parse(patch), options)
      break
    case 'auto_close':
      await updateWorkflowAbandonedAutoCloseSettings(
        settingsPatchSchemas.auto_close.parse(patch),
        options
      )
      break
    case 'close_spam':
      await updateWorkflowCloseSpamSettings(settingsPatchSchemas.close_spam.parse(patch), options)
      break
    case 'default_sla':
      await updateDefaultSlaPolicySettings(settingsPatchSchemas.default_sla.parse(patch), options)
      break
    case 'status':
      await updateStatusSettings(settingsPatchSchemas.status.parse(patch), options)
      break
    case 'changelog':
      await updateChangelogSettings(settingsPatchSchemas.changelog.parse(patch), options)
      break
    case 'help_center':
      await updateHelpCenterConfig(settingsPatchSchemas.help_center.parse(patch), options)
      break
    case 'languages':
      await writeLanguagesArea(tx, settingsPatchSchemas.languages.parse({ ...unchanged, ...patch }))
      break
  }
}
/** The permissions a caller needs to make, or undo, one change. */
async function requireChangePermissions(
  tx: Transaction,
  actor: Actor,
  change: Pick<SettingsChange, 'area' | 'path'>
): Promise<void> {
  await requireAreaPermission(
    actor,
    change.area,
    tx,
    change.area === 'branding' && change.path[0] === 'logoKey'
      ? PERMISSIONS.SETTINGS_MANAGE
      : AREAS[change.area].permission
  )
}
export async function applySettingsChangesInTransaction(
  tx: Transaction,
  actor: Actor,
  input: SettingsProposal,
  selectedChangeIds: string[],
  /** Fields sent with the value they hold: a translation kept off as a language is added. */
  unchanged: Record<string, unknown> = {}
): Promise<SettingsApplyReceipt> {
  const proposal = settingsProposalSchema.parse(input)
  const selected = selectSettingsChanges(proposal, selectedChangeIds)
  const [before] = await tx.select().from(settings).limit(1).for('update')
  if (!before) throw new NotFoundError('SETTINGS_NOT_FOUND', 'Settings not found')
  const patches = new Map<SettingsArea, Record<string, unknown>>()
  for (const change of selected) {
    await requireChangePermissions(tx, actor, change)
    if (change.area === 'portal') assertWorkspaceNameWritable(before)
    if (
      !equal(at(areaValues(before, change.area), change.path) ?? null, change.before) ||
      !equal(activationEffects(before, change.id, change.after === true), change.effects)
    )
      throw new ValidationError('SETTINGS_CHANGED', 'These settings changed. Ask Copilot again.')
    const patch = patches.get(change.area) ?? {}
    put(patch, change.path, change.after)
    patches.set(change.area, patch)
  }
  if (patches.get('modules')?.supportInbox === false && patches.get('messenger')?.enabled === true)
    throw new ValidationError(
      'INVALID_SETTINGS_PROPOSAL',
      'Choose matching Messenger and Support settings.'
    )
  const effects = new Set(selected.flatMap((change) => change.effects ?? []))
  // Validate every selected area before the first write.
  for (const [area, patch] of patches) {
    if (area === 'branding' && 'logoKey' in patch) {
      const { logoKey, ...configPatch } = patch
      await verifyRehostedLogoKey(logoKey)
      settingsPatchSchemas.branding.parse(configPatch)
    } else if (area === 'office_hours')
      officeHoursScheduleSchema.parse({
        ...areaValues(before, area),
        ...settingsPatchSchemas.office_hours.parse(patch),
      })
    else settingsPatchSchemas[area].parse(patch)
  }
  for (const [area, patch] of patches) await writeArea(tx, area, patch, effects, unchanged)
  const after = await requireSettings(tx)
  return {
    kind: 'settings',
    version: 1,
    changes: selected,
    // A new default language moves help center content, which restoring the
    // settings columns cannot move back: that change is made again instead.
    storageEffects: selected.some((change) => change.id === DEFAULT_LANGUAGE)
      ? []
      : settingsStorageEffects(before, after),
    appliedAt: new Date().toISOString(),
  }
}
export async function undoSettingsChangesInTransaction(
  tx: Transaction,
  actor: Actor,
  receipt: SettingsApplyReceipt
): Promise<void> {
  if (receipt.kind !== 'settings' || receipt.version !== 1 || receipt.storageEffects.length === 0)
    throw new ValidationError('INVALID_SETTINGS_UNDO', 'This change cannot be undone.')
  // Undoing a change writes the same settings as making it, so it asks for
  // the same permissions.
  for (const change of receipt.changes) await requireChangePermissions(tx, actor, change)
  const [row] = await tx.select().from(settings).limit(1).for('update')
  if (!row) throw new NotFoundError('SETTINGS_NOT_FOUND', 'Settings not found')
  if (receipt.storageEffects.some((effect) => effect.column === 'name'))
    assertWorkspaceNameWritable(row)
  const values = new Map<SettingsStorageColumn, unknown>()
  for (const effect of receipt.storageEffects) {
    if (![...JSON_COLUMNS, ...SCALAR_COLUMNS].includes(effect.column))
      throw new ValidationError('INVALID_SETTINGS_UNDO', 'This change cannot be undone.')
    const current = columnValue(row, effect.column)
    const value = effect.path.length === 0 ? current : at(current, effect.path)
    if (
      !equal(value ?? null, effect.after) ||
      (effect.path.length > 0 && (value !== undefined) !== effect.afterPresent)
    )
      throw new ValidationError(
        'SETTINGS_UNDO_CONFLICT',
        'These settings changed since Apply. Undo is unavailable.'
      )
    if (!values.has(effect.column)) values.set(effect.column, structuredClone(current))
  }
  for (const effect of receipt.storageEffects) {
    if (effect.path.length === 0) values.set(effect.column, effect.before)
    else
      put(
        values.get(effect.column) as Record<string, unknown>,
        effect.path,
        effect.before,
        effect.beforePresent
      )
  }
  if (values.has('name')) await assertNotManaged('workspace.name', tx)
  if (values.has('brandingConfig')) {
    const restored = (values.get('brandingConfig') ?? {}) as BrandingConfig
    if (restored.light !== undefined || restored.dark !== undefined) {
      const { assertTierFeature } = await import('@/lib/server/domains/settings/tier-enforce')
      await assertTierFeature('customColors', 'Custom colours', tx)
    }
  }
  const patch: Partial<typeof settings.$inferInsert> = {}
  for (const [column, value] of values)
    Object.assign(patch, {
      [column]: (JSON_COLUMNS as readonly string[]).includes(column)
        ? value === null
          ? null
          : JSON.stringify(value)
        : value,
    })
  await tx.update(settings).set(patch).where(eq(settings.id, row.id))
}

async function verifyRehostedLogoKey(key: unknown): Promise<void> {
  if (
    typeof key !== 'string' ||
    !/^logos\/[a-zA-Z0-9_./-]+$/.test(key) ||
    key.includes('..') ||
    key.length > 512
  )
    throw new ValidationError('INVALID_BRANDING_LOGO', 'Choose a workspace logo in settings.')
  const stored = await getS3Object(key, 'bytes=0-0')
  await stored.body.cancel()
  if (!/^image\/(?:png|jpeg|webp|gif|avif|x-icon|svg\+xml)$/i.test(stored.contentType))
    throw new ValidationError('INVALID_BRANDING_LOGO', 'Choose an image for the workspace logo.')
}

/** Only the server website fetcher prepares rehosted logos; model patches omit keys. */
export async function prepareRehostedBrandingLogoChange(
  actor: Actor,
  key: string,
  executor: Database | Transaction = db
): Promise<SettingsProposal> {
  await requireAreaPermission(actor, 'branding', executor, PERMISSIONS.SETTINGS_MANAGE)
  await verifyRehostedLogoKey(key)
  const row = await requireSettings(executor)
  if (row.logoKey === key)
    throw new ValidationError('SETTINGS_ALREADY_MATCH', 'These settings already match.')
  return settingsProposalSchema.parse({
    kind: 'settings',
    version: 1,
    changes: [
      {
        id: 'branding.logoKey',
        area: 'branding',
        path: ['logoKey'],
        before: row.logoKey,
        after: key,
        beforePreview: getPublicUrlOrNull(row.logoKey),
        afterPreview: getPublicUrlOrNull(key),
        settingsHref: AREAS.branding.href,
      },
    ],
  })
}
