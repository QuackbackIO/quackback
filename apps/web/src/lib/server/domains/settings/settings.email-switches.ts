/**
 * Workspace email switches: a workspace can turn off any email whose purpose
 * is switchable (packages/email/src/purposes.ts, mode `switch`). Off means no
 * email for that purpose to anyone in the workspace; in-app notices carry on.
 * A locked purpose (always, workflow, personal, on request) never reads this.
 *
 * Storage: a sparse `emailSettings.off` map in the `settings.metadata` bag, a
 * key per purpose turned off (missing = on), so no migration. Four purposes
 * had a switch before this one and keep their own storage, read and written
 * through the adapters below:
 *
 * - changelog.new_entry: changelog settings `emailsDisabled` (inverted)
 * - status.incident_or_maintenance: status settings `emailsDisabled` (inverted)
 * - feedback.moderation_decision: portal config `moderationDefault.emailDecisions`
 * - support.automatic_reply: the email auto-ack setting, off by default
 */
import {
  EMAIL_PURPOSES,
  getEmailPurpose,
  isEmailPurposeId,
  onUnreadableEmailSwitch,
  type EmailPurposeAudience,
  type EmailPurposeId,
  type EmailPurposeMode,
  type EmailPurposeModule,
} from '@quackback/email/purposes'
import { db, eq, principal, user, type Transaction } from '@/lib/server/db'
import { logger } from '@/lib/server/logger'
import type { Actor } from '@/lib/server/policy/types'
import {
  recordAuditEvent,
  recordAuditEventInTransaction,
  type AuditActor,
  type RecordAuditEventInput,
} from '@/lib/server/audit/log'
import { ForbiddenError, LockedError, NotFoundError } from '@/lib/shared/errors'
import type { PermissionKey } from '@/lib/shared/permissions'
import {
  EMAIL_SWITCH_READ_PERMISSIONS,
  emailSwitchWritePermissions,
} from '@/lib/shared/email-switch-permissions'
import {
  deriveFromSettingsCached,
  parsePortalConfig,
  readSettingsRow,
  writeLockedSettings,
  writeMetadataKey,
  type SettingsRecord,
  type SettingsWriteOptions,
} from './settings.helpers'
import { resolveChangelogSettings, updateChangelogSettings } from './settings.changelog'
import { resolveStatusSettings, updateStatusSettings } from './settings.status'
import { resolveEmailAutoAck, updateEmailAutoAck } from './settings.email-auto-ack'
import type { ModerationDefault } from './settings.types'

const log = logger.child({ component: 'settings-email-switches' })

/** Key inside the `settings.metadata` JSON bag. */
export const METADATA_KEY = 'emailSettings'

/** The parts of the settings row a switch is stored in. */
type SwitchSource = Pick<SettingsRecord, 'metadata' | 'portalConfig'>

interface SwitchAdapter {
  read: (row: SwitchSource) => boolean
  /** Writes through `options.executor`, the transaction holding the row lock. */
  write: (on: boolean, options: SettingsWriteOptions) => Promise<unknown>
}

/** The four switches that keep the storage they had before this one. */
const ADAPTERS: Partial<Record<EmailPurposeId, SwitchAdapter>> = {
  'changelog.new_entry': {
    read: (row) => !resolveChangelogSettings(row.metadata).emailsDisabled,
    write: (on, options) => updateChangelogSettings({ emailsDisabled: !on }, options),
  },
  'status.incident_or_maintenance': {
    read: (row) => !resolveStatusSettings(row.metadata).emailsDisabled,
    write: (on, options) => updateStatusSettings({ emailsDisabled: !on }, options),
  },
  'feedback.moderation_decision': {
    // On unless explicitly off, as the moderation target builder reads it.
    read: (row) => parsePortalConfig(row.portalConfig).moderationDefault?.emailDecisions !== false,
    // A partial moderation default: the portal config write merges it over the
    // stored one, so the approval rule and content holds stay as they are.
    write: (on, options) =>
      import('./settings.service').then(({ updatePortalConfig }) =>
        updatePortalConfig(
          { moderationDefault: { emailDecisions: on } as ModerationDefault },
          options
        )
      ),
  },
  'support.automatic_reply': {
    // Off until a workspace turns it on.
    read: (row) => resolveEmailAutoAck(row.metadata).enabled,
    write: (on, options) => updateEmailAutoAck({ enabled: on }, options),
  },
}

/** Whether a purpose keeps its switch somewhere other than `emailSettings.off`. */
export function hasEmailSwitchAdapter(id: EmailPurposeId): boolean {
  return id in ADAPTERS
}

/** The stored `emailSettings` object, every key kept, or an empty one. */
export function storedEmailSettings(metadataJson: string | null): Record<string, unknown> {
  if (!metadataJson) return {}
  try {
    const meta = JSON.parse(metadataJson) as Record<string, unknown> | null
    const value = meta?.[METADATA_KEY]
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

/** The ids stored as off, as stored (an id this version does not know is kept). */
function storedOff(metadataJson: string | null): Record<string, true> {
  const off = storedEmailSettings(metadataJson).off
  if (!off || typeof off !== 'object' || Array.isArray(off)) return {}
  return Object.fromEntries(
    Object.entries(off as Record<string, unknown>).filter(([, value]) => value === true)
  ) as Record<string, true>
}

/**
 * Whether each purpose is on, from the settings row. A locked purpose is
 * always on; an adapted one reads its own storage and never `off`.
 */
export function resolveEmailSwitches(row: SwitchSource): Record<EmailPurposeId, boolean> {
  const off = storedOff(row.metadata)
  return Object.fromEntries(
    EMAIL_PURPOSES.map((purpose) => {
      if (purpose.mode !== 'switch') return [purpose.id, true]
      const adapter = ADAPTERS[purpose.id]
      return [purpose.id, adapter ? adapter.read(row) : off[purpose.id] !== true]
    })
  ) as Record<EmailPurposeId, boolean>
}

/** A workspace that has no settings row yet: every default. */
const defaultSwitches = () => resolveEmailSwitches({ metadata: null, portalConfig: null })

/**
 * Whether a workspace sends email for a purpose. A purpose that is not
 * switchable (or a send with none, a raw email) is always on and reads
 * nothing. Reads the cached settings row. When the read fails (logged), the
 * purpose's default decides (the automatic reply stays off), and a subscriber
 * broadcast throws a retryable error so its job waits instead of guessing.
 */
export async function isEmailPurposeOn(id: EmailPurposeId | null | undefined): Promise<boolean> {
  if (!id || !isEmailPurposeId(id) || getEmailPurpose(id).mode !== 'switch') return true
  try {
    const switches = await deriveFromSettingsCached('emailSwitches', resolveEmailSwitches)
    return (switches ?? defaultSwitches())[id]
  } catch (err) {
    log.warn({ err, purpose: id }, 'email switch read failed; using its default')
    return onUnreadableEmailSwitch(id, err)
  }
}

// ============================================================================
// Reading and changing the switches
// ============================================================================

/** Who is asking, and how they are named on the audit row. */
export interface EmailSwitchCaller {
  /** Whether the caller holds a permission (a key: the permission and its scope). */
  holds: (permission: PermissionKey) => boolean
  /** Whether the caller holds a permission for reading the list. A key reads
   *  with its read scope, so this ignores the write scope a permission maps
   *  to. Defaults to `holds`. */
  reads?: (permission: PermissionKey) => boolean
  auditActor: AuditActor
  headers?: Headers
}

export interface EmailSwitch {
  id: EmailPurposeId
  module: EmailPurposeModule
  audience: EmailPurposeAudience
  mode: EmailPurposeMode
  on: boolean
  /** Whether this caller may turn it on or off. Never for a locked purpose. */
  canChange: boolean
}

function toSwitch(id: EmailPurposeId, on: boolean, holds: EmailSwitchCaller['holds']): EmailSwitch {
  const purpose = getEmailPurpose(id)
  return {
    id,
    module: purpose.module,
    audience: purpose.audience,
    mode: purpose.mode,
    on,
    canChange: emailSwitchWritePermissions(id).some(holds),
  }
}

/** Every email purpose with whether it is on and whether the caller may change it. */
export async function listEmailSwitches(caller: EmailSwitchCaller): Promise<EmailSwitch[]> {
  if (!EMAIL_SWITCH_READ_PERMISSIONS.some(caller.reads ?? caller.holds))
    throw new ForbiddenError(
      'FORBIDDEN',
      `Requires one of the '${EMAIL_SWITCH_READ_PERMISSIONS.join("', '")}' permissions`
    )
  const switches = resolveEmailSwitches(await readSettingsRow('cached'))
  return EMAIL_PURPOSES.map((p) => toSwitch(p.id, switches[p.id], caller.holds))
}

/**
 * Turn one purpose on or off for the whole workspace. Refuses an unknown or
 * locked purpose and a caller without the purpose's permission. A change is
 * audited; asking for the state it already has changes and records nothing.
 */
export async function setEmailPurposeOn(
  caller: EmailSwitchCaller,
  input: { purposeId: string; on: boolean }
): Promise<EmailSwitch> {
  const { purposeId, on } = input
  if (!isEmailPurposeId(purposeId))
    throw new NotFoundError('EMAIL_PURPOSE_NOT_FOUND', `Email '${purposeId}' not found`)
  const purpose = getEmailPurpose(purposeId)
  if (purpose.mode !== 'switch')
    throw new LockedError(
      'EMAIL_PURPOSE_LOCKED',
      `The '${purposeId}' email cannot be turned off (${purpose.mode.replace('_', ' ')})`
    )
  const allowed = emailSwitchWritePermissions(purposeId)
  if (!allowed.some(caller.holds))
    throw new ForbiddenError('FORBIDDEN', `Requires the '${allowed.join("' or '")}' permission`)

  // The state this change starts from is read under the row lock, so two
  // identical changes at once change and audit it once.
  const changed = await writeLockedSettings({}, async (tx, row) => {
    if (resolveEmailSwitches(row)[purposeId] === on) return false
    log.info({ purpose: purposeId, on }, 'set email switch')
    const options = { executor: tx }
    const adapter = ADAPTERS[purposeId]
    if (adapter) {
      await adapter.write(on, options)
    } else {
      await writeMetadataKey(
        METADATA_KEY,
        (stored) => {
          const off = storedOff(stored)
          if (on) delete off[purposeId]
          else off[purposeId] = true
          return { ...storedEmailSettings(stored), off }
        },
        options
      )
    }
    return true
  })

  if (changed) await recordEmailSwitchChange(caller, purposeId, !on, on)
  return toSwitch(purposeId, on, caller.holds)
}

/** The audit event of one email switch turned on or off. */
function emailSwitchAuditEvent(
  caller: Pick<EmailSwitchCaller, 'auditActor' | 'headers'>,
  purposeId: EmailPurposeId,
  before: boolean,
  after: boolean
): RecordAuditEventInput {
  return {
    event: 'email.switch.changed',
    actor: caller.auditActor,
    headers: caller.headers,
    target: { type: 'email_purpose', id: purposeId },
    before: { on: before },
    after: { on: after },
    metadata: { module: getEmailPurpose(purposeId).module },
  }
}

/** Audit one email switch turned on or off. */
async function recordEmailSwitchChange(
  caller: Pick<EmailSwitchCaller, 'auditActor' | 'headers'>,
  purposeId: EmailPurposeId,
  before: boolean,
  after: boolean
): Promise<void> {
  await recordAuditEvent(emailSwitchAuditEvent(caller, purposeId, before, after))
}

/** The switchable emails whose on or off differs between two settings rows. */
function changedSwitches(
  before: SwitchSource,
  after: SwitchSource
): { id: EmailPurposeId; before: boolean; after: boolean }[] {
  const was = resolveEmailSwitches(before)
  const now = resolveEmailSwitches(after)
  return EMAIL_PURPOSES.filter((p) => p.mode === 'switch' && was[p.id] !== now[p.id]).map((p) => ({
    id: p.id,
    before: was[p.id],
    after: now[p.id],
  }))
}

/**
 * Audit, inside a settings write's transaction, each email that write turned
 * on or off (a settings area change through the REST API or MCP, or its
 * undo), as the Emails tab does. A write that leaves every email as it was
 * audits nothing.
 */
export async function recordEmailSwitchChangesInTransaction(
  tx: Transaction,
  caller: Pick<EmailSwitchCaller, 'auditActor' | 'headers'>,
  before: SwitchSource,
  after: SwitchSource
): Promise<void> {
  for (const change of changedSwitches(before, after)) {
    await recordAuditEventInTransaction(
      tx,
      emailSwitchAuditEvent(caller, change.id, change.before, change.after)
    )
  }
}

/**
 * Run a module settings card's save and audit each of `purposeIds` whose email
 * it turned on or off, as the Emails tab does. A save that leaves the email as
 * it was audits nothing here.
 */
export async function withEmailSwitchAudit<T>(
  caller: Pick<EmailSwitchCaller, 'auditActor' | 'headers'>,
  purposeIds: readonly EmailPurposeId[],
  write: () => Promise<T>
): Promise<T> {
  const before = resolveEmailSwitches(await readSettingsRow('fresh'))
  const result = await write()
  const after = resolveEmailSwitches(await readSettingsRow('fresh'))
  for (const id of purposeIds) {
    if (before[id] !== after[id]) await recordEmailSwitchChange(caller, id, before[id], after[id])
  }
  return result
}

/**
 * The audit name of a teammate or key acting through the REST API or MCP: the
 * person a personal key acts for, or the workspace key itself.
 */
export async function emailSwitchAuditActor(actor: Actor): Promise<AuditActor> {
  const [person] = actor.principalId
    ? await db
        .select({ userId: principal.userId, email: user.email })
        .from(principal)
        .leftJoin(user, eq(principal.userId, user.id))
        .where(eq(principal.id, actor.principalId))
        .limit(1)
    : []
  return {
    userId: person?.userId ?? null,
    email: person?.email ?? null,
    role: actor.role,
    type: actor.principalType === 'service' ? 'service' : 'user',
  }
}
