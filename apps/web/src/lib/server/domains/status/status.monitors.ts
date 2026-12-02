/**
 * Creating, editing, pausing and deleting monitors (status components).
 *
 * A monitor is Manual (a person sets its status) or checked: HTTP(S) or
 * Keyword, checked by the prober, or Heartbeat, checked by its pings
 * (status.heartbeat.ts). Its settings are resolved in
 * status.monitor-config.ts; this module reads what that needs, applies the
 * plan limits and writes the row.
 *
 * - **Check changes** reset the monitor in the same transaction
 *   (`resetMonitorForCheckChange`): Pending, a new `config_revision`, and an
 *   open Not posted downtime closed.
 * - **Manual to checked**: `manual_status` stays (a paused monitor shows it,
 *   and so does the monitor if it is switched back); `published_check_state`
 *   starts empty, so the line reads Operational until a Down is posted.
 *   Counts toward `maxStatusMonitors`.
 * - **Checked to manual**: the check is reset and `published_check_state`
 *   and `paused_at` are cleared, so the line shows `manual_status` again.
 *   The stored check and secrets are kept, so switching back restores them.
 * - **Pause** stops the check like a check change (the open Not posted
 *   downtime closes as paused) and the line shows `manual_status`. Resume
 *   leaves the monitor Pending until its next checks.
 * - **Delete** is soft and stops the check the same way.
 * - **Heartbeat**: becoming one issues a ping token, returned once as
 *   `pingUrl`; switching away forgets it. Resuming forgets the last ping, so
 *   the monitor waits for a new one.
 *
 * - **Publish mode and escalation window** edits move an open Not posted
 *   incident's posting time (`reschedulePost`), unless a person snoozed it;
 *   unhiding a monitor mid-outage gives it the minimum hold.
 *
 * Locks, the order every monitor path takes (status.monitor.ts): the
 * monitor's state row, then its open downtime, then the component (read
 * under its lock to decide the write), then, in a check reset, the source
 * rows. A Post (status.monitor-post.ts) takes the same first two in the same
 * order, so an edit and a Post serialise on the state row and never wait on
 * each other crosswise; every write still retries on a deadlock. Reads on
 * the global `db` (limits, sources) happen before the transaction opens.
 * Each write ends with `onMonitorConfigChanged` on its transaction.
 */
import { enqueueMonitorRegistrySync } from './status-monitor-registry-sync-queue'
import { reloadProberWorkspace } from './prober'
import { afterCommit, SINGLE_WORKSPACE_KEY } from '@/lib/server/workspaces/after-commit'
import { getCurrentWorkspace } from '@/lib/server/workspaces/workspace-context'
import type { StatusComponentId } from '@quackback/ids'
import {
  and,
  db,
  eq,
  isNull,
  ne,
  sql,
  statusComponents,
  statusMonitorState,
  type Transaction,
} from '@/lib/server/db'
import { invalidatePlanLimits } from '@/lib/server/domains/plan-limits/plan-limits.cache'
import { getTierLimits } from '@/lib/server/domains/settings/tier-limits.service'
import { enforceCountLimit } from '@/lib/server/domains/settings/tier-enforce'
import { statusMonitorLimitError } from '@/lib/server/domains/settings/status-monitor-limits'
import { OSS_TIER_LIMITS, type TierLimits } from '@/lib/server/domains/settings/tier-limits.types'
import { logger } from '@/lib/server/logger'
import { componentReadFilter } from '@/lib/server/policy/status'
import { ConflictError, NotFoundError, ValidationError } from '@/lib/shared/errors'
import type { MonitorCheckInput } from '@/lib/shared/status-monitor-config'
import { assertTrimmedName, nextPosition, retryOnDeadlock } from '@/lib/server/utils'
import {
  NEW_MONITOR_SETTINGS,
  heartbeatGraceSeconds,
  isCheckedType,
  resolveMonitorSettings,
  type MonitorSettingsEdit,
  type ResolvedMonitorSettings,
} from './status.monitor-config'
import { lockMonitorState, lockOpenDowntime, resetMonitorForCheckChange } from './status.monitor'
import { reschedulePost } from './status.monitor-downtime'
import { clearHeartbeatToken, heartbeatPingUrl, issueHeartbeatToken } from './status.heartbeat'
import {
  singleDatabaseSourceRegistry,
  type MonitorSource,
  type MonitorSourceRegistry,
} from './status.monitor-sources'
import {
  decodeCheckSecrets,
  encodeCheckSecrets,
  type CheckSecrets,
} from './prober/prober-assignments'
import { recompute } from './status.recompute'
import type {
  CreateStatusComponentInput,
  StatusComponentRow,
  UpdateStatusComponentInput,
} from './status.types'

const log = logger.child({ component: 'status-monitors' })

type ComponentRecord = typeof statusComponents.$inferSelect

export interface MonitorWriteDeps {
  limits?: () => Promise<TierLimits>
  registry?: MonitorSourceRegistry
}

/**
 * Called on the transaction of every write that changes what or whether a
 * monitor is checked (create, edit, pause, resume, delete), after the row is
 * written, so the prober can be told to read the workspace again.
 */
export async function onMonitorConfigChanged(
  tx: Transaction,
  _componentId: StatusComponentId
): Promise<void> {
  await enqueueMonitorRegistrySync(tx)
  // A prober in this process reads the workspace again once the write
  // commits, so a pause or an edit stops the old check at once (one still
  // running is discarded). A prober elsewhere reads it on its next reload.
  const workspaceKey = getCurrentWorkspace()?.workspaceKey ?? SINGLE_WORKSPACE_KEY
  await afterCommit(() => {
    reloadProberWorkspace(workspaceKey).catch((err) =>
      log.warn({ err }, 'could not reload the prober after a monitor change')
    )
  })
}

function openSecrets(row: Pick<ComponentRecord, 'id' | 'checkSecretsEnc'>): CheckSecrets | null {
  if (!row.checkSecretsEnc) return null
  try {
    return decodeCheckSecrets(row.checkSecretsEnc)
  } catch (err) {
    log.error({ err, componentId: row.id }, 'monitor secrets could not be opened')
    return null
  }
}

export function toComponentRow(row: ComponentRecord): StatusComponentRow {
  const heartbeat = row.checkType === 'heartbeat'
  // A heartbeat's config holds only its grace period, returned on its own;
  // an HTTP check kept from before a switch to Heartbeat is not shown.
  const { graceSeconds: _grace, ...check } = row.checkConfig ?? {}
  return {
    id: row.id,
    groupId: row.groupId,
    name: row.name,
    description: row.description,
    status: row.status,
    position: row.position,
    showUptime: row.showUptime,
    segmentIds: row.segmentIds,
    checkType: row.checkType,
    visibility: row.visibility,
    publicName: row.publicName,
    pausedAt: row.pausedAt,
    intervalSeconds: row.intervalSeconds,
    publishMode: row.publishMode,
    downStatus: row.downStatus,
    escalationMinutes: row.escalationMinutes,
    slowThresholdMs: row.slowThresholdMs,
    slowAsDegraded: row.slowAsDegraded,
    checkSources: row.checkSources,
    downQuorum: row.downQuorum,
    downAlertRecipients: row.downAlertRecipients,
    upAlertRecipients: row.upAlertRecipients,
    checkConfig:
      !heartbeat && row.checkConfig
        ? {
            ...(check as MonitorCheckInput),
            secretHeaderNames: (openSecrets(row)?.headers ?? []).map((h) => h.name),
          }
        : null,
    graceSeconds: heartbeat ? heartbeatGraceSeconds(row) : null,
  }
}

function withPingUrl(row: StatusComponentRow, token: string | null): StatusComponentRow {
  return token ? { ...row, pingUrl: heartbeatPingUrl(token) } : row
}

function validateName(name: string): string {
  return assertTrimmedName(
    name,
    {
      required: 'Component name is required',
      tooLong: 'Component name must not exceed 200 characters',
    },
    200
  )
}

/** Checked monitors (every type but manual), hidden and paused ones included. */
async function countCheckedMonitors(tx: Transaction): Promise<number> {
  const [row] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(statusComponents)
    .where(and(ne(statusComponents.checkType, 'manual'), componentReadFilter('team')))
  return row?.count ?? 0
}

async function assertMonitorRoom(tx: Transaction, limits: TierLimits): Promise<void> {
  const error = statusMonitorLimitError(await countCheckedMonitors(tx), limits)
  if (error) throw error
}

async function assertPublicLineRoom(tx: Transaction, limits: TierLimits): Promise<void> {
  await enforceCountLimit({
    limit: limits.maxStatusComponents,
    name: 'maxStatusComponents',
    friendly: 'status components',
    currentCount: async () => {
      const [row] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(statusComponents)
        .where(componentReadFilter('public'))
      return row?.count ?? 0
    },
  })
}

/** The limits and sources a monitor edit is checked against, read only when it needs them. */
async function readContext(
  needed: { limits: boolean; sources: boolean },
  deps: MonitorWriteDeps
): Promise<{ limits: TierLimits; sources: MonitorSource[] }> {
  const [limits, sources] = await Promise.all([
    needed.limits ? (deps.limits ?? (() => getTierLimits()))() : OSS_TIER_LIMITS,
    needed.sources ? (deps.registry ?? singleDatabaseSourceRegistry).listSources() : [],
  ])
  return { limits, sources }
}

function sealed(secrets: ResolvedMonitorSettings['secrets']): string | null | undefined {
  if (secrets === undefined) return undefined
  return secrets && (secrets.headers?.length ?? 0) > 0 ? encodeCheckSecrets(secrets) : null
}

/** A checked monitor's status comes from its check; it is not set by hand. */
function monitorControlled(): ConflictError {
  return new ConflictError(
    'MONITOR_CONTROLLED',
    "This monitor's status comes from its check, so it can't be set by hand."
  )
}

/**
 * Create a monitor. The public line cap (`maxStatusComponents`) is the
 * caller's to check (a hidden monitor is not a public line); a checked
 * monitor is refused here when the plan has no room for it.
 */
export async function createStatusComponent(
  input: CreateStatusComponentInput,
  deps: MonitorWriteDeps = {}
): Promise<StatusComponentRow> {
  const name = validateName(input.name)
  const edit: MonitorSettingsEdit = { ...input.monitor, segmentIds: input.segmentIds }
  const checked = isCheckedType(edit.checkType ?? 'manual')
  if (checked && input.status && input.status !== 'operational') throw monitorControlled()
  const [ctx, position] = await Promise.all([
    readContext({ limits: checked, sources: checked }, deps),
    nextPosition(statusComponents, statusComponents.position),
  ])
  const resolved = resolveMonitorSettings(NEW_MONITOR_SETTINGS, edit, {
    ...ctx,
    storedSecrets: null,
  })
  const checkSecretsEnc = sealed(resolved.secrets) ?? null

  // The status it is created at is the one a person set (manual_status), and
  // the page shows it through recompute. A service created at operational has
  // nothing to record: uptime starts from operational. Created at any other
  // status, it records that status as a change from operational, like the
  // same status set a moment later, so its uptime bar and webhooks see it.
  // One transaction, so the service never exists without them.
  const component = await retryOnDeadlock(() =>
    db.transaction(async (tx) => {
      if (resolved.checked) await assertMonitorRoom(tx, ctx.limits)
      const [created] = await tx
        .insert(statusComponents)
        .values({
          name,
          description: input.description ?? null,
          groupId: input.groupId ?? null,
          status: 'operational',
          manualStatus: input.status ?? 'operational',
          showUptime: input.showUptime ?? true,
          position,
          ...resolved.values,
          checkSecretsEnc,
        })
        .returning()
      const token =
        resolved.values.checkType === 'heartbeat' ? await issueHeartbeatToken(tx, created.id) : null
      await recompute(created.id, tx, { source: input.source ?? 'manual' })
      await onMonitorConfigChanged(tx, created.id)
      return { row: await readComponent(tx, created.id), token }
    })
  )

  await invalidatePlanLimits()
  return withPingUrl(toComponentRow(component.row), component.token)
}

async function findComponentOrThrow(id: StatusComponentId): Promise<ComponentRecord> {
  const [existing] = await db
    .select()
    .from(statusComponents)
    .where(and(eq(statusComponents.id, id), componentReadFilter('team')))
  if (!existing) throw componentNotFound(id)
  return existing
}

function componentNotFound(id: StatusComponentId): NotFoundError {
  return new NotFoundError('STATUS_COMPONENT_NOT_FOUND', `Status component ${id} not found`)
}

/** Lock the component (after the monitor state, when held) and read it. */
async function lockComponent(tx: Transaction, id: StatusComponentId): Promise<ComponentRecord> {
  const [locked] = await tx
    .select()
    .from(statusComponents)
    .where(and(eq(statusComponents.id, id), componentReadFilter('team')))
    .for('no key update')
  if (!locked) throw componentNotFound(id)
  return locked
}

/** The component as the transaction's writes left it. */
async function readComponent(tx: Transaction, id: StatusComponentId): Promise<ComponentRecord> {
  const [row] = await tx
    .select()
    .from(statusComponents)
    .where(and(eq(statusComponents.id, id), componentReadFilter('team')))
  if (!row) throw componentNotFound(id)
  return row
}

function changedWhileSaving(): ConflictError {
  return new ConflictError(
    'STATUS_MONITOR_CHANGED',
    'This monitor changed while it was being saved. Try again.'
  )
}

/**
 * Edit a monitor: its details, its settings and its check. See the module
 * comment for what a type switch does. A hidden monitor made visible must fit
 * the public line cap; a manual monitor made checked must fit
 * `maxStatusMonitors`.
 */
export async function updateStatusComponent(
  id: StatusComponentId,
  input: UpdateStatusComponentInput,
  deps: MonitorWriteDeps = {}
): Promise<StatusComponentRow> {
  const before = await findComponentOrThrow(id)
  const name = input.name === undefined ? undefined : validateName(input.name)
  const edit: MonitorSettingsEdit = { ...input.monitor, segmentIds: input.segmentIds }
  const monitorWrite =
    isCheckedType(before.checkType) || isCheckedType(edit.checkType ?? before.checkType)
  const unhides =
    before.visibility === 'hidden' && edit.visibility !== undefined && edit.visibility !== 'hidden'
  const ctx = await readContext({ limits: monitorWrite || unhides, sources: monitorWrite }, deps)

  const { row, resolved, token } = await retryOnDeadlock(() =>
    db.transaction(async (tx) => {
      let open: Awaited<ReturnType<typeof lockOpenDowntime>> | null = null
      if (monitorWrite) {
        await lockMonitorState(tx, id)
        open = await lockOpenDowntime(tx, id)
      }
      const locked = await lockComponent(tx, id)
      if (!monitorWrite && isCheckedType(locked.checkType)) throw changedWhileSaving()

      const resolved = resolveMonitorSettings(locked, edit, {
        ...ctx,
        storedSecrets: openSecrets(locked),
      })
      const switched = resolved.checked !== resolved.wasChecked
      if (resolved.checked && !resolved.wasChecked) await assertMonitorRoom(tx, ctx.limits)
      if (locked.visibility === 'hidden' && resolved.values.visibility !== 'hidden') {
        await assertPublicLineRoom(tx, ctx.limits)
      }
      if (resolved.checkChanged) {
        await resetMonitorForCheckChange(id, tx)
      } else if (open?.state === 'not_posted') {
        await reschedulePost(tx, open, locked, resolved.values)
      }
      const toHeartbeat = resolved.values.checkType === 'heartbeat'
      const token =
        toHeartbeat && locked.checkType !== 'heartbeat' ? await issueHeartbeatToken(tx, id) : null
      if (!toHeartbeat && locked.checkType === 'heartbeat') await clearHeartbeatToken(tx, id)

      await tx
        .update(statusComponents)
        .set({
          ...(name !== undefined && { name }),
          ...(input.description !== undefined && { description: input.description }),
          ...(input.groupId !== undefined && { groupId: input.groupId }),
          ...(input.showUptime !== undefined && { showUptime: input.showUptime }),
          ...resolved.values,
          ...(resolved.secrets !== undefined && { checkSecretsEnc: sealed(resolved.secrets) }),
          ...(switched && { publishedCheckState: null, pausedAt: null }),
          updatedAt: new Date(),
        })
        .where(eq(statusComponents.id, id))
      await recompute(id, tx, { source: input.source ?? 'manual' })
      await onMonitorConfigChanged(tx, id)
      return { row: await readComponent(tx, id), resolved, token }
    })
  )

  if (
    resolved.checked !== resolved.wasChecked ||
    before.visibility !== resolved.values.visibility
  ) {
    await invalidatePlanLimits()
  }
  return withPingUrl(toComponentRow(row), token)
}

/**
 * Pause or resume a checked monitor. Paused, it is not checked, its Not
 * posted downtime closes, and its line shows `manual_status`; paused time is
 * not counted as up or down. Resuming needs room under `maxStatusMonitors`
 * (a plan that shrank since keeps it paused), and the monitor stays Pending
 * until its next checks.
 */
export async function setStatusMonitorPaused(
  id: StatusComponentId,
  paused: boolean,
  source: 'manual' | 'api' = 'manual',
  deps: MonitorWriteDeps = {}
): Promise<StatusComponentRow> {
  const before = await findComponentOrThrow(id)
  const notChecked = () =>
    new ValidationError('VALIDATION_ERROR', 'A manual monitor has no check to pause.')
  if (!isCheckedType(before.checkType)) throw notChecked()
  const { limits } = await readContext({ limits: !paused, sources: false }, deps)

  const row = await retryOnDeadlock(() =>
    db.transaction(async (tx) => {
      await lockMonitorState(tx, id)
      await lockOpenDowntime(tx, id)
      const locked = await lockComponent(tx, id)
      if (!isCheckedType(locked.checkType)) throw notChecked()
      if (paused === (locked.pausedAt !== null)) return locked

      if (paused) {
        await resetMonitorForCheckChange(id, tx, 'paused')
      } else {
        // This monitor is among those counted, so room means fewer than the cap without it.
        const error = statusMonitorLimitError((await countCheckedMonitors(tx)) - 1, limits)
        if (error) throw error
        // Pings while paused are stored; a resumed heartbeat waits for a new one.
        await tx
          .update(statusMonitorState)
          .set({ lastPingAt: null })
          .where(eq(statusMonitorState.componentId, id))
      }
      await tx
        .update(statusComponents)
        .set({ pausedAt: paused ? new Date() : null, updatedAt: new Date() })
        .where(eq(statusComponents.id, id))
      await recompute(id, tx, { source })
      await onMonitorConfigChanged(tx, id)
      return readComponent(tx, id)
    })
  )
  return toComponentRow(row)
}

/** Soft delete — keeps incident history (affected-component links) readable.
 *  Lifecycle writes skip a deleted component (recompute), and
 *  the admin incident detail and templates leave it out, so an open incident
 *  that used it still resolves, and the editor stops resubmitting it. A
 *  checked monitor's check stops as for a pause. */
export async function deleteStatusComponent(id: StatusComponentId): Promise<void> {
  const before = await findComponentOrThrow(id)
  await retryOnDeadlock(() =>
    db.transaction(async (tx) => {
      const checked = isCheckedType(before.checkType)
      if (checked) {
        await lockMonitorState(tx, id)
        await lockOpenDowntime(tx, id)
      }
      const locked = await lockComponent(tx, id)
      if (!checked && isCheckedType(locked.checkType)) throw changedWhileSaving()
      if (checked) await resetMonitorForCheckChange(id, tx, 'deleted')
      await tx
        .update(statusComponents)
        .set({ deletedAt: new Date() })
        .where(and(eq(statusComponents.id, id), isNull(statusComponents.deletedAt)))
      await onMonitorConfigChanged(tx, id)
    })
  )
  await invalidatePlanLimits()
}

/**
 * A monitor's stored secret headers, for Test now on its edit form, when
 * `url` is on the same site (origin) as its stored check. Another site gets
 * none: secrets go only where they were entered for.
 */
export async function findStatusMonitorSecrets(
  id: StatusComponentId,
  url: string
): Promise<{ name: string; value: string }[]> {
  const row = await findComponentOrThrow(id)
  const stored = row.checkConfig?.url
  if (typeof stored !== 'string') return []
  try {
    if (new URL(stored).origin !== new URL(url).origin) return []
  } catch {
    return []
  }
  return openSecrets(row)?.headers ?? []
}

/** One live monitor for the team, or null. */
export async function findStatusComponentRow(
  id: StatusComponentId
): Promise<StatusComponentRow | null> {
  const [row] = await db
    .select()
    .from(statusComponents)
    .where(and(eq(statusComponents.id, id), componentReadFilter('team')))
  return row ? toComponentRow(row) : null
}
