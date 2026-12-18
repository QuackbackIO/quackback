/**
 * A monitor row as the team reads it (`StatusComponentRow`): what it checks
 * with no secret in it, the names of its secret headers, a Heartbeat's grace
 * period and an Inbound alert's mapping, and the push URL a write issued.
 */
import { statusComponents } from '@/lib/server/db'
import { logger } from '@/lib/server/logger'
import type { MonitorCheckInput } from '@/lib/shared/status-monitor-config'
import { decodeCheckSecrets, type CheckSecrets } from './prober/prober-assignments'
import { heartbeatPingUrl } from './status.heartbeat'
import { inboundMappingOf, inboundWebhookUrl } from './status.inbound-alert'
import { heartbeatGraceSeconds, monitorHttpOrigin } from './status.monitor-config'
import type { StatusComponentRow } from './status.types'

const log = logger.child({ component: 'status-monitors' })

type ComponentRecord = typeof statusComponents.$inferSelect

export function openSecrets(
  row: Pick<ComponentRecord, 'id' | 'checkSecretsEnc'>
): CheckSecrets | null {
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
  const inbound = row.checkType === 'inbound'
  // A heartbeat's config holds only its grace period and an inbound alert
  // monitor's only its mapping, each returned on its own; an HTTP check kept
  // from before a switch is not shown.
  const { graceSeconds, inbound: _mapping, ...check } = row.checkConfig ?? {}
  const mapping = inbound ? inboundMappingOf(row.checkConfig) : null
  const secrets = openSecrets(row)
  const secretHeaderNames = (secrets?.headers ?? []).map((h) => h.name)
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
    showResponseTime: row.showResponseTime,
    checkSources: row.checkSources,
    downQuorum: row.downQuorum,
    downAlertRecipients: row.downAlertRecipients,
    upAlertRecipients: row.upAlertRecipients,
    checkConfig:
      !heartbeat && !inbound && row.checkConfig
        ? {
            ...(check as MonitorCheckInput),
            secretHeaderNames,
          }
        : null,
    // The previous URL, path, query, body and secret values stay off the push
    // monitor. Its editor needs the origin and names to test the same request
    // that saving a switch back to HTTP would run.
    ...((heartbeat || inbound) && secretHeaderNames.length > 0
      ? { retainedHttpAuth: { origin: monitorHttpOrigin(check), secretHeaderNames } }
      : {}),
    graceSeconds: heartbeat ? heartbeatGraceSeconds(row) : null,
    ...(heartbeat ? { automaticGrace: graceSeconds == null } : {}),
    inboundAlert: mapping
      ? { ...mapping, hasSigningSecret: Boolean(secrets?.signingSecret) }
      : null,
  }
}

/** The row with the push URL a write issued: a Heartbeat's ping URL or an Inbound alert's webhook URL. */
export function withPushUrl(row: StatusComponentRow, token: string | null): StatusComponentRow {
  if (!token) return row
  return row.checkType === 'inbound'
    ? { ...row, webhookUrl: inboundWebhookUrl(token) }
    : { ...row, pingUrl: heartbeatPingUrl(token) }
}
