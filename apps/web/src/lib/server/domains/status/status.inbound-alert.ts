/**
 * Inbound alert monitors: another tool POSTs a JSON alert to the monitor's
 * webhook URL, and the monitor's field mapping
 * (`lib/shared/status-inbound-alert.ts`) reads it as Down or Up.
 *
 * - **Deliveries** (`acceptInboundAlert`, web), in this order: a malformed
 *   token is refused before anything else, and so is a token whose hash is
 *   not in this process's set of push tokens (`status.push-tokens.ts`),
 *   without a read (`throttled`, not `unknown`, while the set cannot rule it
 *   out yet); a sender of many tokens that name no monitor is answered
 *   `throttled` (`UnknownTokenLimiter`); the monitor is read by token hash; each
 *   token spends from an in-memory rate budget, and a delivery over it is
 *   refused (never swallowed), so the sender retries; then the body is read
 *   up to `MAX_INBOUND_ALERT_BYTES`, the signature checked when the monitor
 *   asks for one, the body parsed and mapped. A state the mapping does not
 *   know is ignored.
 * - **Verdicts** go through `recordSourceVerdict` from the `inbound` push
 *   source, available while ingest is alive (`status.ingest-liveness.ts`), so
 *   the monitor is always 1 of 1 and a Down opens a Not posted incident like
 *   any other.
 * - **The last alert** (`last_alert_at`, its verdict and alert id) is stamped
 *   on the monitor's state row under its lock for every accepted alert. A
 *   repeat (same alert id, same verdict, the monitor already in that state)
 *   only moves `last_alert_at`. A paused monitor's alerts are stamped and
 *   nothing else.
 * - **Posting**: there is nothing to check again, so the unattended post
 *   guard's fresh check is "still alerting" (`inboundFreshCheck`): no Up since
 *   the Down, and the last Down alert no older than the monitor's staleness
 *   window (default 30 minutes). An older one holds the post and tells the
 *   team once; the sweep tries again each minute, so a new Down alert lets it
 *   post.
 * - **Stored**: only the root cause (the mapped message, capped) and a
 *   redacted excerpt of at most 1 KiB with a Down. Never the raw body or the
 *   token.
 * - **Tokens** share the heartbeat token's shape and column
 *   (`issueHeartbeatToken`): issued when a monitor becomes an Inbound alert
 *   monitor and on rotate, and shown once as the webhook URL.
 */
import type { StatusComponentId } from '@quackback/ids'
import {
  and,
  db,
  eq,
  statusComponents,
  statusMonitorState,
  type StatusCheckSample,
} from '@/lib/server/db'
import { getBaseUrl } from '@/lib/server/config'
import { logger } from '@/lib/server/logger'
import { ROOT_CAUSE_MESSAGES } from '@/lib/shared/status-root-cause'
import { componentReadFilter } from '@/lib/server/policy/status'
import { getCurrentWorkspace } from '@/lib/server/workspaces/workspace-context'
import { NotFoundError } from '@/lib/shared/errors'
import {
  DEFAULT_INBOUND_STALE_MINUTES,
  MAX_INBOUND_ALERT_BYTES,
  inboundAlertMappingSchema,
  type InboundAlertMapping,
} from '@/lib/shared/status-inbound-alert'
import { parseHeartbeatToken } from './monitor/heartbeat-token'
import {
  InboundRateBudget,
  UnknownTokenLimiter,
  inboundTimestampFresh,
  inboundAlertExcerpt,
  mapInboundAlert,
  verifyInboundSignature,
} from './monitor/inbound-alert'
import { decodeCheckSecrets } from './prober/prober-assignments'
import { issueHeartbeatToken } from './status.heartbeat'
import { lockMonitorState, recordSourceVerdict } from './status.monitor'
import { __resetPushTokensForTests, checkPushToken, rememberPushToken } from './status.push-tokens'
import type { FreshCheckOutcome } from './status.monitor-guard'
import { INBOUND_SOURCE_ID, PUSH_EPOCH } from './status.monitor-sources'

const log = logger.child({ component: 'status-inbound-alert' })

/** Where alerts land; the token follows. */
export const INBOUND_ALERT_PATH = '/api/v1/status/inbound/'

export function inboundWebhookUrl(token: string): string {
  return `${getBaseUrl()}${INBOUND_ALERT_PATH}${token}`
}

/** The webhook URL with its token hidden, for the monitor page and samples. */
export function maskedInboundWebhookUrl(): string {
  return `${inboundWebhookUrl('')}••••••••`
}

const budget = new InboundRateBudget()
const unknownTokens = new UnknownTokenLimiter()

/** Test seam: refill every token's budget. */
export function __resetInboundAlertBudgetForTests(): void {
  budget.clear()
  unknownTokens.clear()
  __resetPushTokensForTests()
}

/** Push-source availability while ingest is alive: this alert reached us. */
const PUSH_ALIVE = { [INBOUND_SOURCE_ID]: { kind: 'push', ingestAlive: true } } as const

/** The monitor's mapping from its stored config, or null when it has none. */
export function inboundMappingOf(
  checkConfig: Record<string, unknown> | null
): InboundAlertMapping | null {
  const parsed = inboundAlertMappingSchema.safeParse(checkConfig?.inbound)
  return parsed.success ? parsed.data : null
}

/** How old the last Down alert may be for an unattended post, in ms. */
export function inboundStaleMs(checkConfig: Record<string, unknown> | null): number {
  return (inboundMappingOf(checkConfig)?.staleMinutes ?? DEFAULT_INBOUND_STALE_MINUTES) * 60_000
}

/**
 * - `accepted`: mapped to Down or Up and stored (`duplicate` when it only
 *   repeated the last alert).
 * - `ignored`: well formed and signed, but its state is in neither list.
 * - `unknown`: a malformed token, or one that names no live Inbound alert
 *   monitor (including a rotated-out one).
 * - `throttled`: send it again later: over the token's rate budget, from a
 *   sender of many tokens that name no monitor, or a token not in this
 *   process's set that it cannot read again yet (so a token issued by another
 *   process a moment ago is never answered `unknown`).
 * - `too_large`: the body is over `MAX_INBOUND_ALERT_BYTES`.
 * - `unauthorized`: the monitor wants a signature and this one is missing
 *   or wrong.
 * - `invalid`: the body is not JSON.
 */
export type InboundAlertOutcome =
  | { kind: 'accepted'; verdict: 'down' | 'up'; duplicate: boolean }
  | { kind: 'ignored' | 'unknown' | 'throttled' | 'too_large' | 'unauthorized' | 'invalid' }

export interface InboundAlertRequest {
  token: string
  /** Read the body, or null when it is longer than `maxBytes`. */
  readBody: (maxBytes: number) => Promise<Uint8Array | null>
  /** A request header by name, or null. */
  header: (name: string) => string | null
  /** The sender's address, as the rate limiter reads it. */
  clientIp?: string
}

/**
 * Deliveries for one monitor are handled one at a time in this process, so
 * a Down and the Up that follows it are stamped and judged in the order
 * they arrived.
 */
const inFlight = new Map<string, Promise<unknown>>()

function oneAtATime<T>(key: string, work: () => Promise<T>): Promise<T> {
  const previous = inFlight.get(key) ?? Promise.resolve()
  const next = previous.then(work, work)
  const settled = next.catch(() => undefined)
  inFlight.set(key, settled)
  void settled.then(() => {
    if (inFlight.get(key) === settled) inFlight.delete(key)
  })
  return next
}

function workspaceKey(): string | null {
  return getCurrentWorkspace()?.workspaceKey ?? null
}

/** Accept one delivery to an Inbound alert monitor's webhook URL. */
export async function acceptInboundAlert(
  request: InboundAlertRequest,
  now: () => Date = () => new Date()
): Promise<InboundAlertOutcome> {
  const parsed = parseHeartbeatToken(request.token)
  if (!parsed) return { kind: 'unknown' }
  const key = `${workspaceKey() ?? ''}:${parsed.hash}`
  const at = now().getTime()
  // A known token past its budget is refused before any read, and so is one
  // not in this process's set of push tokens.
  if (budget.knows(key) && !budget.has(key, at)) return { kind: 'throttled' }
  const miss = (): InboundAlertOutcome => ({
    kind: unknownTokens.miss(request.clientIp ?? 'unknown', at) ? 'unknown' : 'throttled',
  })
  const answer = await checkPushToken(parsed.hash, at)
  if (answer === 'unsure') return { kind: 'throttled' }
  if (answer === 'unknown') return miss()

  // The token first: a body is read only for a monitor that takes one.
  const [monitor] = await db
    .select({
      checkConfig: statusComponents.checkConfig,
      checkSecretsEnc: statusComponents.checkSecretsEnc,
    })
    .from(statusComponents)
    .innerJoin(statusMonitorState, eq(statusMonitorState.componentId, statusComponents.id))
    .where(
      and(
        eq(statusComponents.id, parsed.componentId),
        eq(statusMonitorState.heartbeatTokenHash, parsed.hash),
        eq(statusComponents.checkType, 'inbound'),
        componentReadFilter('team')
      )
    )
  if (!monitor) return miss()
  if (!budget.take(key, at)) return { kind: 'throttled' }

  const raw = await request.readBody(MAX_INBOUND_ALERT_BYTES)
  if (!raw) return { kind: 'too_large' }

  const mapping = inboundMappingOf(monitor.checkConfig)
  if (!mapping) {
    log.warn({ componentId: parsed.componentId }, 'inbound alert monitor has no field mapping')
    return { kind: 'ignored' }
  }

  if (mapping.signatureHeader) {
    let secret: string | undefined
    try {
      secret = monitor.checkSecretsEnc
        ? decodeCheckSecrets(monitor.checkSecretsEnc).signingSecret
        : undefined
    } catch (err) {
      log.error(
        { err, componentId: parsed.componentId },
        'inbound alert secret could not be opened'
      )
    }
    // A signed timestamp, when the monitor wants one, is checked first and
    // signed with the body, so an old delivery sent again is refused once it
    // is past the tolerance.
    const timestamp = mapping.timestampHeader
      ? request.header(mapping.timestampHeader)?.trim()
      : undefined
    if (mapping.timestampHeader && !inboundTimestampFresh(timestamp ?? null, at)) {
      return { kind: 'unauthorized' }
    }
    // No secret to check against refuses every delivery: never unsigned by accident.
    if (
      !secret ||
      !verifyInboundSignature(raw, secret, request.header(mapping.signatureHeader), timestamp)
    ) {
      return { kind: 'unauthorized' }
    }
  }

  let body: unknown
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw))
  } catch {
    return { kind: 'invalid' }
  }
  const alert = mapInboundAlert(body, mapping)
  if (!alert) return { kind: 'ignored' }

  return oneAtATime(`${workspaceKey() ?? ''}:${parsed.componentId}`, () =>
    record(parsed.componentId, alert, body, now())
  )
}

async function record(
  componentId: StatusComponentId,
  alert: NonNullable<ReturnType<typeof mapInboundAlert>>,
  body: unknown,
  at: Date
): Promise<InboundAlertOutcome> {
  const stamped = await db.transaction(async (tx) => {
    const state = await lockMonitorState(tx, componentId)
    const [component] = await tx
      .select({
        checkType: statusComponents.checkType,
        configRevision: statusComponents.configRevision,
        pausedAt: statusComponents.pausedAt,
      })
      .from(statusComponents)
      .where(and(eq(statusComponents.id, componentId), componentReadFilter('team')))
    if (!state || component?.checkType !== 'inbound') return null
    const duplicate =
      alert.alertId !== null &&
      state.lastAlertId === alert.alertId &&
      state.lastAlertVerdict === alert.verdict &&
      state.state === alert.verdict
    await tx
      .update(statusMonitorState)
      .set({
        lastAlertAt: at,
        lastAlertVerdict: alert.verdict,
        lastAlertId: alert.alertId,
        updatedAt: at,
      })
      .where(eq(statusMonitorState.componentId, componentId))
    return { duplicate, component }
  })
  if (!stamped) return { kind: 'unknown' }
  const { duplicate, component } = stamped
  if (duplicate || component.pausedAt) {
    return { kind: 'accepted', verdict: alert.verdict, duplicate }
  }

  const down = alert.verdict === 'down'
  const sample: StatusCheckSample | null = down
    ? {
        method: 'POST',
        url: `${INBOUND_ALERT_PATH}••••••••`,
        statusLine: null,
        bodyExcerpt: inboundAlertExcerpt(body),
      }
    : null
  const result = await recordSourceVerdict({
    workspace: workspaceKey(),
    componentId,
    sourceId: INBOUND_SOURCE_ID,
    verdict: alert.verdict,
    epoch: PUSH_EPOCH,
    configRevision: component.configRevision,
    observedAt: at,
    firstFailedAt: down ? at : null,
    rootCause: down
      ? (alert.message ??
        ROOT_CAUSE_MESSAGES.alertSaid.defaultMessage.replace('{state}', alert.state))
      : null,
    sample,
    availability: PUSH_ALIVE,
  })
  if (!result.written) {
    // The monitor changed under the alert (an edit, a delete): answered 503,
    // so the sender sends it again and it is judged against the new revision.
    log.warn({ componentId, reason: result.reason }, 'inbound alert verdict not recorded')
    throw new Error(`inbound alert verdict not recorded: ${result.reason}`)
  }
  return { kind: 'accepted', verdict: alert.verdict, duplicate: false }
}

/**
 * The unattended post guard's fresh check for an Inbound alert monitor's
 * open Down, from its last alert read under the monitor's state row lock:
 *
 * - `up`: the last alert said Up (none can have arrived since the Down
 *   without being the last).
 * - `down`: still alerting: the last alert said Down and is no older than
 *   the staleness window.
 * - `stale`: the last Down alert is older than that; the sender may have
 *   stopped, so nothing posts until a new one arrives.
 * - `not_checked`: no alert to judge on (the monitor was reset).
 */
export function inboundFreshCheck(args: {
  lastAlertAt: Date | null
  lastAlertVerdict: 'down' | 'up' | null
  staleMs: number
  now: Date
}): FreshCheckOutcome {
  const { lastAlertAt, lastAlertVerdict, staleMs, now } = args
  if (!lastAlertAt || !lastAlertVerdict) return 'not_checked'
  if (lastAlertVerdict === 'up') return 'up'
  return now.getTime() - lastAlertAt.getTime() > staleMs ? 'stale' : 'down'
}

/**
 * Rotate an Inbound alert monitor's webhook URL: the old one stops working
 * at once. Returns the new URL, shown once.
 */
export async function rotateInboundWebhookUrl(
  componentId: StatusComponentId
): Promise<{ webhookUrl: string }> {
  const token = await db.transaction(async (tx) => {
    await lockMonitorState(tx, componentId)
    const [component] = await tx
      .select({ checkType: statusComponents.checkType })
      .from(statusComponents)
      .where(and(eq(statusComponents.id, componentId), componentReadFilter('team')))
    if (!component || component.checkType !== 'inbound') {
      throw new NotFoundError(
        'STATUS_COMPONENT_NOT_FOUND',
        `Inbound alert monitor ${componentId} not found`
      )
    }
    return issueHeartbeatToken(tx, componentId)
  })
  rememberPushToken(token)
  return { webhookUrl: inboundWebhookUrl(token) }
}
