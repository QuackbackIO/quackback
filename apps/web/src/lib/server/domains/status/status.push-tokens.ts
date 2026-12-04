/**
 * This process's set of push monitor tokens (`PushTokenSet`): heartbeat pings
 * and inbound alerts ask it before any lookup, and the places that issue a
 * token tell it once the token is committed.
 */
import {
  and,
  db,
  eq,
  inArray,
  isNotNull,
  statusComponents,
  statusMonitorState,
} from '@/lib/server/db'
import { logger } from '@/lib/server/logger'
import { componentReadFilter } from '@/lib/server/policy/status'
import { getCurrentWorkspace } from '@/lib/server/workspaces/workspace-context'
import { hashHeartbeatToken } from './monitor/heartbeat-token'
import { PushTokenSet, type TokenAnswer } from './monitor/push-token-set'

const log = logger.child({ component: 'status-push-tokens' })

async function loadPushTokenHashes(): Promise<string[]> {
  const rows = await db
    .select({ hash: statusMonitorState.heartbeatTokenHash })
    .from(statusMonitorState)
    .innerJoin(statusComponents, eq(statusComponents.id, statusMonitorState.componentId))
    .where(
      and(
        isNotNull(statusMonitorState.heartbeatTokenHash),
        inArray(statusComponents.checkType, ['heartbeat', 'inbound']),
        componentReadFilter('team')
      )
    )
  return rows.flatMap((r) => (r.hash ? [r.hash] : []))
}

const pushTokens = new PushTokenSet(loadPushTokenHashes, (err) =>
  log.warn({ err }, 'push token set could not be read; keeping the one held')
)

function workspaceKey(): string {
  return getCurrentWorkspace()?.workspaceKey ?? ''
}

/**
 * Whether the token hash names a push monitor of the current workspace, as
 * far as this process can tell now; `unsure` asks the sender to try again.
 */
export function checkPushToken(hash: string, now: number): Promise<TokenAnswer> {
  return pushTokens.has(workspaceKey(), hash, now)
}

/** A push token issued by this process, once its write has committed. */
export function rememberPushToken(token: string): void {
  pushTokens.add(workspaceKey(), hashHeartbeatToken(token))
}

/** Test seam: forget every workspace's tokens. */
export function __resetPushTokensForTests(): void {
  pushTokens.clear()
}
