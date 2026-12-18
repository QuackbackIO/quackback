/**
 * Monitor transitions: a source's verdict in, the monitor's state out.
 *
 * Each source (a prober location, a heartbeat) applies its own thresholds and
 * retries and writes only when its verdict flips, through
 * `recordSourceVerdict`. That one transaction fences the writer by epoch,
 * stores the verdict, runs the quorum evaluator (status.quorum.ts) under the
 * monitor's row lock and, when the monitor's state changes, opens or closes
 * its downtime (status.monitor-downtime.ts) and writes a team event. A Down
 * here never reaches the public page: posting is a separate step that runs
 * later.
 *
 * Lock order, the same for every path that touches a monitor:
 * `status_monitor_state`, then the monitor's source rows, then the downtime,
 * then the incident, then components in id order. Two verdicts for one
 * monitor therefore serialise on the monitor row, and a deadlock between
 * paths can only come from a path that breaks the order.
 *
 * The prober's flush (status.monitor-rollups.ts) locks the source's claim
 * row FOR UPDATE before anything else, and every verdict takes it FOR SHARE
 * first, so a flush and a verdict for one source never interleave. Its key
 * share on components only waits for a component's hard delete.
 */
import type { StatusComponentId, StatusMonitorDowntimeId } from '@quackback/ids'
import {
  and,
  db,
  eq,
  inArray,
  isNull,
  sql,
  statusComponents,
  statusMonitorDowntimes,
  statusMonitorProberClaims,
  statusMonitorSourceState,
  statusMonitorState,
  type StatusCheckSample,
  type StatusDowntimeEndReason,
  type Transaction,
} from '@/lib/server/db'
import { logger } from '@/lib/server/logger'
import { NotFoundError } from '@/lib/shared/errors'
import { componentReadFilter } from '@/lib/server/policy/status'
import { evaluateQuorum } from './status.quorum'
import { enqueueMonitorRegistrySync } from './status-monitor-registry-sync-queue'
import { goDown, goUp, type MonitorRow } from './status.monitor-downtime'
import { isHeldByMaintenance, pingedSinceHold, storeHeartbeatUp } from './status.maintenance-hold'
import {
  assignedSourceIds,
  countsUpVote,
  isSourceAvailable,
  monitorLocationCap,
  monitorSourceRegistry,
  pushSourceOf,
  type MonitorSourceRegistry,
  type SourceAvailability,
} from './status.monitor-sources'

export { MIN_HOLD_MS, RESUME_WINDOW_MS, computePostAt } from './status.monitor-downtime'

const log = logger.child({ component: 'status-monitor' })

export interface RecordSourceVerdictInput {
  /** The workspace the caller's scope is open on; null on a single-workspace install. For logs. */
  workspace: string | null
  componentId: StatusComponentId
  sourceId: string
  verdict: 'up' | 'down'
  /** The writer's epoch for this source; a write whose epoch is not the claimed one does nothing. */
  epoch: number
  /** The monitor's `config_revision` the verdict was checked against. */
  configRevision: number
  /** When the source saw its verdict flip. */
  observedAt: Date
  /** The first failed check of the failing run; null for an Up. */
  firstFailedAt: Date | null
  rootCause: string | null
  sample: StatusCheckSample | null
  /** Every source's availability now, by source id. A source left out is unavailable. */
  availability: Readonly<Record<string, SourceAvailability>>
  /**
   * A heartbeat verdict: the `last_ping_at` it was judged on. A ping stored
   * since makes the verdict stale, so a miss never lands just after a ping.
   */
  lastPingAt?: Date | null
}

export type RecordSourceVerdictResult =
  | {
      written: false
      /**
       * - `stale_epoch`: another writer owns the source, or the claim is not stamped.
       * - `stale_config`: the verdict is for a check that has since changed.
       * - `not_monitored`: no live, unpaused checked monitor with this id.
       * - `source_not_assigned`: the monitor is not checked from this source.
       * - `stale_ping`: a ping arrived after the heartbeat verdict was judged.
       *
       * The verdict is not stored and nothing is announced. The monitor's
       * state row may be created as Pending if it had none.
       */
      reason:
        'stale_epoch' | 'stale_config' | 'not_monitored' | 'source_not_assigned' | 'stale_ping'
    }
  | {
      written: true
      /** The monitor's new state, or null when the verdict did not change it. */
      transition: 'down' | 'up' | null
      /** The downtime opened, resumed, reused or closed by the transition. */
      downtimeId: StatusMonitorDowntimeId | null
    }

const monitorColumns = {
  id: statusComponents.id,
  name: statusComponents.name,
  publicName: statusComponents.publicName,
  publishMode: statusComponents.publishMode,
  checkType: statusComponents.checkType,
  checkSources: statusComponents.checkSources,
  downQuorum: statusComponents.downQuorum,
  escalationMinutes: statusComponents.escalationMinutes,
  configRevision: statusComponents.configRevision,
  firstUpAt: statusComponents.firstUpAt,
  pausedAt: statusComponents.pausedAt,
  groupId: statusComponents.groupId,
  visibility: statusComponents.visibility,
}

async function readMonitor(
  executor: typeof db | Transaction,
  componentId: StatusComponentId
): Promise<MonitorRow | null> {
  const [row] = await executor
    .select(monitorColumns)
    .from(statusComponents)
    .where(and(eq(statusComponents.id, componentId), componentReadFilter('team')))
  if (!row || row.checkType === 'manual' || row.pausedAt) return null
  return row
}

/**
 * Insert the monitor's state row if it has none, then lock it. The first lock
 * in the monitor lock order, so an edit takes it before the component row.
 */
export async function lockMonitorState(tx: Transaction, componentId: StatusComponentId) {
  await tx.insert(statusMonitorState).values({ componentId }).onConflictDoNothing()
  const [state] = await tx
    .select()
    .from(statusMonitorState)
    .where(eq(statusMonitorState.componentId, componentId))
    .for('update')
  return state
}

/**
 * Lock the monitor's open downtime, if it has one: the second lock in the
 * monitor lock order. An edit takes it right after the state row, so an
 * edit and a Post, which lock the same two rows in the same order, never
 * wait on each other crosswise.
 */
export async function lockOpenDowntime(tx: Transaction, componentId: StatusComponentId) {
  const [row] = await tx
    .select()
    .from(statusMonitorDowntimes)
    .where(
      and(
        eq(statusMonitorDowntimes.componentId, componentId),
        isNull(statusMonitorDowntimes.endedAt)
      )
    )
    .for('update')
  return row ?? null
}

/**
 * Record one source's verdict on one monitor and apply the monitor-level
 * transition it causes, in one transaction.
 *
 * 1. The source's claim row is read with a share lock and must carry this
 *    epoch, so a stale owner writes nothing and a new owner's claim waits
 *    for this write to finish.
 * 2. The monitor's state row is locked (lock order above), and the monitor
 *    re-read under it: a check edited since the verdict was taken writes
 *    nothing.
 * 3. The source row is upserted. A re-asserted verdict keeps when it first
 *    flipped and the earliest first failure.
 * 4. The quorum over the assigned sources decides Down, Up or unchanged.
 * 5. Down opens a Not posted downtime, resumes one that recovered within
 *    `RESUME_WINDOW_MS`, or reuses one still open. Up closes the open one
 *    (it stays Not posted, so it lands in History) and stamps the monitor's
 *    first Up. Either writes its team event on the same transaction.
 *
 * The caller holds the workspace's scope. The source registry is read before
 * the transaction opens.
 *
 * Availability gates votes but never changes a monitor's state on its own, so
 * a source that becomes available again (a new lease, a closed breaker)
 * re-sends its current verdict, Up as well as Down, for its monitors.
 */
export async function recordSourceVerdict(
  input: RecordSourceVerdictInput,
  registry: MonitorSourceRegistry = monitorSourceRegistry()
): Promise<RecordSourceVerdictResult> {
  // A cheap check before any write, so a verdict for a component that is not
  // a checked monitor leaves no row behind.
  const before = await readMonitor(db, input.componentId)
  if (!before) return { written: false, reason: 'not_monitored' }
  // A push-checked monitor is checked by its push source alone, whatever the registry lists.
  const sources = pushSourceOf(before.checkType) ? [] : await registry.listSources()
  const maxLocations = await monitorLocationCap(sources)

  const result = await db.transaction(async (tx): Promise<RecordSourceVerdictResult> => {
    const [claim] = await tx
      .select({ epoch: statusMonitorProberClaims.proberEpoch })
      .from(statusMonitorProberClaims)
      .where(eq(statusMonitorProberClaims.sourceId, input.sourceId))
      .for('share')
    if (!claim || claim.epoch !== input.epoch) return { written: false, reason: 'stale_epoch' }

    const state = await lockMonitorState(tx, input.componentId)
    const monitor = await readMonitor(tx, input.componentId)
    if (!state || !monitor) return { written: false, reason: 'not_monitored' }
    if (monitor.configRevision !== input.configRevision) {
      return { written: false, reason: 'stale_config' }
    }
    const push = pushSourceOf(monitor.checkType)
    const assigned = push ? [push] : assignedSourceIds(monitor.checkSources, sources, maxLocations)
    if (!assigned.includes(input.sourceId)) {
      return { written: false, reason: 'source_not_assigned' }
    }
    if (
      input.lastPingAt !== undefined &&
      (state.lastPingAt?.getTime() ?? null) !== (input.lastPingAt?.getTime() ?? null)
    ) {
      return { written: false, reason: 'stale_ping' }
    }

    await upsertSourceVerdict(tx, input)

    const stored = await tx
      .select({
        sourceId: statusMonitorSourceState.sourceId,
        verdict: statusMonitorSourceState.verdict,
        firstFailedAt: statusMonitorSourceState.firstFailedAt,
      })
      .from(statusMonitorSourceState)
      .where(
        and(
          eq(statusMonitorSourceState.componentId, input.componentId),
          inArray(statusMonitorSourceState.sourceId, assigned)
        )
      )
    const bySource = new Map(stored.map((row) => [row.sourceId, row]))
    const quorum = evaluateQuorum(
      assigned.map((sourceId) => ({
        sourceId,
        verdict: bySource.get(sourceId)?.verdict ?? null,
        available: isSourceAvailable(input.availability[sourceId]),
        countsUp: countsUpVote(input.availability[sourceId]),
      })),
      push ? null : monitor.downQuorum
    )

    const now = new Date()
    if (quorum.outcome === 'down' && state.state !== 'down') {
      // Maintenance holds the Down back: no downtime and no alert until the
      // hold lifts (`releaseMaintenanceHold`).
      if (await isHeldByMaintenance(tx, input.componentId, now)) {
        if (!state.maintenanceHeldAt) await setMaintenanceHeld(tx, input.componentId, now)
        // Kept as the source's last error, the root cause the Down opens with.
        if (input.rootCause) {
          await tx
            .update(statusMonitorSourceState)
            .set({ lastError: input.rootCause })
            .where(
              and(
                eq(statusMonitorSourceState.componentId, input.componentId),
                eq(statusMonitorSourceState.sourceId, input.sourceId)
              )
            )
        }
        return { written: true, transition: null, downtimeId: null }
      }
      const firstFailures = quorum.downSourceIds
        .map((id) => bySource.get(id)?.firstFailedAt)
        .filter((d): d is Date => d instanceof Date)
        .map((d) => d.getTime())
      // Never after the confirmation, whatever a source's clock said. A Down
      // maintenance held back starts when the hold lifted, so no part of the
      // window counts as down.
      const startedAt = state.maintenanceHeldAt
        ? now
        : new Date(Math.min(now.getTime(), ...firstFailures))
      const downtimeId = await goDown(tx, {
        monitor,
        quorum,
        startedAt,
        now,
        rootCause: input.rootCause,
        sample: input.sample,
      })
      return { written: true, transition: 'down', downtimeId }
    }
    if (quorum.outcome === 'up' && state.state !== 'up') {
      const downtimeId = await goUp(tx, { monitor, quorum, previousState: state.state, now })
      return { written: true, transition: 'up', downtimeId }
    }
    if (quorum.outcome === 'up' && state.maintenanceHeldAt) {
      await setMaintenanceHeld(tx, input.componentId, null)
    }
    return { written: true, transition: null, downtimeId: null }
  })

  if (result.written && result.transition) {
    log.info(
      {
        workspace: input.workspace,
        componentId: input.componentId,
        sourceId: input.sourceId,
        transition: result.transition,
        downtimeId: result.downtimeId,
      },
      'monitor state changed'
    )
  } else if (!result.written) {
    log.debug(
      {
        workspace: input.workspace,
        componentId: input.componentId,
        sourceId: input.sourceId,
        reason: result.reason,
      },
      'source verdict not written'
    )
  }
  return result
}

async function setMaintenanceHeld(
  tx: Transaction,
  componentId: StatusComponentId,
  heldAt: Date | null
): Promise<void> {
  await tx
    .update(statusMonitorState)
    .set({ maintenanceHeldAt: heldAt, updatedAt: new Date() })
    .where(eq(statusMonitorState.componentId, componentId))
}

/**
 * Open the Down maintenance held back on a monitor, once nothing holds it
 * any more: a Not posted incident starting now, under the monitor's publish
 * mode, as if the Down were confirmed at this moment. Sources write only when
 * their verdict flips, so nothing else would re-send it. The quorum is read
 * from the stored verdicts; a monitor that recovered, was paused, deleted or
 * edited since, or is already Down, only has its mark cleared. A heartbeat
 * with a ping stored after the hold counts as recovered.
 */
export async function releaseMaintenanceHold(
  componentId: StatusComponentId,
  registry: MonitorSourceRegistry = monitorSourceRegistry()
): Promise<'opened' | 'cleared' | 'held' | 'none'> {
  const before = await readMonitor(db, componentId)
  const sources = before && !pushSourceOf(before.checkType) ? await registry.listSources() : []
  const maxLocations = await monitorLocationCap(sources)
  return db.transaction(async (tx) => {
    const [state] = await tx
      .select()
      .from(statusMonitorState)
      .where(eq(statusMonitorState.componentId, componentId))
      .for('update')
    if (!state?.maintenanceHeldAt) return 'none'
    const now = new Date()
    if (await isHeldByMaintenance(tx, componentId, now)) return 'held'

    const monitor = await readMonitor(tx, componentId)
    if (!monitor || state.state === 'down') {
      await setMaintenanceHeld(tx, componentId, null)
      return 'cleared'
    }
    const push = pushSourceOf(monitor.checkType)
    // A heartbeat pinged since the miss was held has recovered, even while
    // the ping's own Up verdict is still on its way: its Up is stored here
    // in place of the held Down, so no Down opens.
    if (push && pingedSinceHold(push, state.lastPingAt, state.maintenanceHeldAt)) {
      await storeHeartbeatUp(tx, componentId, now)
      await setMaintenanceHeld(tx, componentId, null)
      return 'cleared'
    }
    const assigned = push ? [push] : assignedSourceIds(monitor.checkSources, sources, maxLocations)
    const stored = await tx
      .select({
        sourceId: statusMonitorSourceState.sourceId,
        verdict: statusMonitorSourceState.verdict,
        lastError: statusMonitorSourceState.lastError,
      })
      .from(statusMonitorSourceState)
      .where(
        and(
          eq(statusMonitorSourceState.componentId, componentId),
          inArray(statusMonitorSourceState.sourceId, assigned)
        )
      )
    const bySource = new Map(stored.map((row) => [row.sourceId, row]))
    const quorum = evaluateQuorum(
      assigned.map((sourceId) => ({
        sourceId,
        verdict: bySource.get(sourceId)?.verdict ?? null,
        available: true,
      })),
      push ? null : monitor.downQuorum
    )
    if (quorum.outcome !== 'down') {
      await setMaintenanceHeld(tx, componentId, null)
      return 'cleared'
    }
    const rootCause =
      quorum.downSourceIds.map((id) => bySource.get(id)?.lastError).find((e) => !!e) ?? null
    await goDown(tx, { monitor, quorum, startedAt: now, now, rootCause, sample: null })
    return 'opened'
  })
}

async function upsertSourceVerdict(tx: Transaction, input: RecordSourceVerdictInput) {
  const firstFailedAt = input.verdict === 'down' ? (input.firstFailedAt ?? input.observedAt) : null
  const existing = statusMonitorSourceState
  await tx
    .insert(statusMonitorSourceState)
    .values({
      componentId: input.componentId,
      sourceId: input.sourceId,
      verdict: input.verdict,
      verdictChangedAt: input.observedAt,
      firstFailedAt,
    })
    .onConflictDoUpdate({
      target: [existing.componentId, existing.sourceId],
      set: {
        verdict: sql`excluded.verdict`,
        // A re-asserted verdict keeps when it first flipped.
        verdictChangedAt: sql`CASE WHEN ${existing.verdict} = excluded.verdict
          THEN ${existing.verdictChangedAt} ELSE excluded.verdict_changed_at END`,
        // A re-asserted Down keeps its earliest first failure; Up clears it.
        firstFailedAt: sql`CASE
          WHEN excluded.verdict <> 'down' THEN NULL
          WHEN ${existing.verdict} = 'down'
            THEN LEAST(${existing.firstFailedAt}, excluded.first_failed_at)
          ELSE excluded.first_failed_at END`,
      },
    })
}

/**
 * What a monitor checks changed (URL, method, expected codes, keyword,
 * headers, type): bump `config_revision`, set the monitor Pending, forget
 * every source's verdict, a heartbeat's last ping and an inbound alert
 * monitor's last alert, clear the First Up
 * stamp, and close an open Not
 * posted downtime as "check changed". A posted downtime stays open; its
 * incident is the team's to resolve. On a pooled deployment it also queues
 * the monitoring index update (`enqueueMonitorRegistrySync`), so the prober
 * holding this workspace reloads it.
 *
 * Pausing and deleting a monitor stop its check the same way, closing the
 * downtime with their own `endReason`. A verdict taken before any of these
 * is for an old revision and writes nothing.
 *
 * Runs on the edit's transaction and must come before the edit writes the
 * component row, so the edit keeps the lock order (monitor state first,
 * components last).
 */
export async function resetMonitorForCheckChange(
  componentId: StatusComponentId,
  tx: Transaction,
  endReason: StatusDowntimeEndReason = 'check_changed'
): Promise<{ configRevision: number; closedDowntimeId: StatusMonitorDowntimeId | null }> {
  const now = new Date()
  await lockMonitorState(tx, componentId)
  await tx
    .update(statusMonitorState)
    .set({
      state: 'pending',
      stateChangedAt: now,
      confirmedAt: null,
      quorumRequired: null,
      quorumTotal: null,
      quorumSourceIds: [],
      // A heartbeat waits for its first ping again, an inbound alert monitor
      // for its first alert.
      lastPingAt: null,
      maintenanceHeldAt: null,
      lastAlertAt: null,
      lastAlertVerdict: null,
      lastAlertId: null,
      updatedAt: now,
    })
    .where(eq(statusMonitorState.componentId, componentId))

  await tx
    .update(statusMonitorSourceState)
    .set({
      verdict: 'unknown',
      verdictChangedAt: now,
      firstFailedAt: null,
      consecutiveFailures: 0,
      consecutivePasses: 0,
    })
    .where(eq(statusMonitorSourceState.componentId, componentId))

  const [closed] = await tx
    .update(statusMonitorDowntimes)
    .set({ endedAt: now, endReason, updatedAt: now })
    .where(
      and(
        eq(statusMonitorDowntimes.componentId, componentId),
        isNull(statusMonitorDowntimes.endedAt),
        eq(statusMonitorDowntimes.state, 'not_posted')
      )
    )
    .returning({ id: statusMonitorDowntimes.id })

  const [bumped] = await tx
    .update(statusComponents)
    .set({
      configRevision: sql`${statusComponents.configRevision} + 1`,
      firstUpAt: null,
    })
    .where(eq(statusComponents.id, componentId))
    .returning({ configRevision: statusComponents.configRevision })
  if (!bumped) {
    throw new NotFoundError(
      'STATUS_COMPONENT_NOT_FOUND',
      `Status component ${componentId} not found`
    )
  }
  await enqueueMonitorRegistrySync(tx)

  return { configRevision: bumped.configRevision, closedDowntimeId: closed?.id ?? null }
}
