/**
 * Keeping a pooled workspace's line in the monitoring index current.
 *
 * Pooled probers find their workspaces in the registry database's
 * `cp_workspace_monitoring` (`prober/prober-registry.ts`) rather than by
 * opening each workspace's database. Every monitor create, edit, pause or
 * delete calls `enqueueMonitorRegistrySync` on its own transaction, so the job
 * exists exactly when the change commits. The job counts the workspace's
 * monitors as they are when it runs, writes the counts and bumps
 * `config_revision`, and within one index refresh (15 s) the prober holding
 * that workspace reloads it.
 *
 * Counting at run time rather than at enqueue makes a retry, or two jobs for
 * one burst of edits, converge on the same row. The queue runs one job at a
 * time per process. Two worker replicas can still interleave: a job that
 * counted before a second edit committed can write after that edit's own job,
 * leaving the counts one edit behind until the next change. The revision still
 * moves on each write, so the prober reloads the workspace either way.
 *
 * A single-database deployment has no index: the prober reads the app
 * database directly, so nothing is enqueued and the handler does nothing.
 */
import { and, db, inArray, isNull, sql, statusComponents } from '@/lib/server/db'
import { enqueueJob, type JobSqlExecutor } from '@/lib/server/jobs/job-queue'
import { TerminalJobError } from '@/lib/server/jobs/definitions'
import { isPooledTenancy } from '@/lib/server/workspaces/mode'
import { getCurrentWorkspace } from '@/lib/server/workspaces/workspace-context'
import { componentReadFilter } from '@/lib/server/policy/status'
import { DEFAULT_INTERVAL_SECONDS, PROBED_CHECK_TYPES } from './prober/prober-assignments'
import { writeWorkspaceMonitoring, type WorkspaceMonitoringCounts } from './prober/prober-registry'

export const MONITOR_REGISTRY_SYNC_QUEUE = 'monitor-registry-sync'

/** Attempts per job: a registry blip must not lose the revision bump. */
export const MONITOR_REGISTRY_SYNC_ATTEMPTS = 5

/**
 * Queue a monitoring index update on the caller's transaction. Call it from
 * every monitor create, edit, pause or delete. No-op on a single database.
 */
export async function enqueueMonitorRegistrySync(tx: JobSqlExecutor): Promise<void> {
  if (!isPooledTenancy()) return
  await enqueueJob({
    queue: MONITOR_REGISTRY_SYNC_QUEUE,
    executor: tx,
    maxAttempts: MONITOR_REGISTRY_SYNC_ATTEMPTS,
  })
}

/** This workspace's monitors, as the index records them. Paused and deleted ones do not count. */
export async function countWorkspaceMonitors(): Promise<WorkspaceMonitoringCounts> {
  const probed = inArray(statusComponents.checkType, [...PROBED_CHECK_TYPES])
  const [row] = await db
    .select({
      checked: sql<number>`count(*) filter (where ${probed})`.mapWith(Number),
      heartbeat:
        sql<number>`count(*) filter (where ${statusComponents.checkType} = 'heartbeat')`.mapWith(
          Number
        ),
      minInterval: sql<number | null>`min(coalesce(${statusComponents.intervalSeconds},
        ${sql.raw(String(DEFAULT_INTERVAL_SECONDS))})) filter (where ${probed})`,
    })
    .from(statusComponents)
    .where(and(isNull(statusComponents.pausedAt), componentReadFilter('team')))
  return {
    checkedCount: row?.checked ?? 0,
    heartbeatCount: row?.heartbeat ?? 0,
    minIntervalSeconds: row?.minInterval ?? null,
  }
}

export async function runMonitorRegistrySync(): Promise<void> {
  if (!isPooledTenancy()) return
  const workspaceKey = getCurrentWorkspace()?.workspaceKey
  if (!workspaceKey) throw new TerminalJobError('monitor-registry-sync ran outside a workspace')
  await writeWorkspaceMonitoring(workspaceKey, await countWorkspaceMonitors())
}
