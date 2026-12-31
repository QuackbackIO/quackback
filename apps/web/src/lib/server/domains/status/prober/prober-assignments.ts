/**
 * What the prober checks in one workspace: its checked monitors, each with
 * the probe request built from its stored config and decrypted secrets, and
 * the interval it runs at under the workspace's plan.
 *
 * Runs inside the workspace's scope (secrets decrypt under the workspace's
 * key, and the plan is the workspace's). Reads only.
 *
 * Stored shape:
 * - `check_config` is the type's Test now input without secrets: for HTTP(S)
 *   and Keyword a `MonitorProbeInput` (URL, method, plain headers, body,
 *   expected codes, keyword, redirects, timeout), for Port a
 *   `PortProbeInput`, for DNS a `DnsProbeInput`.
 * - `check_secrets_enc` is `encodeCheckSecrets({ headers })`, sealed under
 *   `CHECK_SECRETS_PURPOSE`. Its headers are sent marked secret, so they are
 *   dropped on a cross-origin redirect and scrubbed from samples. An Inbound
 *   alert monitor keeps its shared signing secret there instead
 *   (`signingSecret`).
 */
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { StatusComponentId } from '@quackback/ids'
import { and, db, inArray, isNull, statusComponents, type StatusCheckType } from '@/lib/server/db'
import { decrypt, encrypt } from '@/lib/server/encryption'
import { logger } from '@/lib/server/logger'
import { componentReadFilter } from '@/lib/server/policy/status'
import { getTierLimits } from '@/lib/server/domains/settings/tier-limits.service'
import {
  checkedMonitorsAllowed,
  monitorIntervalWithinPlan,
} from '@/lib/server/domains/settings/status-monitor-limits'
import type { TierLimits } from '@/lib/server/domains/settings/tier-limits.types'
import {
  dnsProbeInputSchema,
  monitorProbeInputSchema,
  portProbeInputSchema,
} from '@/lib/shared/status-monitor-probe'
import type { ProbeRequest } from '../monitor/probe-client'
import type { MonitorProbe } from '../monitor/probe-monitor'
import {
  assignedSourceIds,
  monitorLocationCap,
  monitorSourceRegistry,
  type MonitorSourceRegistry,
} from '../status.monitor-sources'

const log = logger.child({ component: 'status-prober' })

/** The encryption purpose for `check_secrets_enc`. */
export const CHECK_SECRETS_PURPOSE = 'status-monitor-check-secrets'

/** A monitor with no interval set is checked once a minute. */
export const DEFAULT_INTERVAL_SECONDS = 60

/** The check types the prober runs. Manual monitors have no check; heartbeats are pushed. */
export const PROBED_CHECK_TYPES = [
  'http',
  'keyword',
  'port',
  'dns',
] as const satisfies readonly StatusCheckType[]

const checkSecretsSchema = z.object({
  headers: z
    .array(z.object({ name: z.string().min(1).max(128), value: z.string().max(4096) }))
    .max(20)
    .optional(),
  /** An Inbound alert monitor's shared secret for signed deliveries. */
  signingSecret: z.string().min(1).max(256).optional(),
})

export type CheckSecrets = z.infer<typeof checkSecretsSchema>

export function encodeCheckSecrets(secrets: CheckSecrets): string {
  return encrypt(JSON.stringify(checkSecretsSchema.parse(secrets)), CHECK_SECRETS_PURPOSE)
}

export function decodeCheckSecrets(ciphertext: string): CheckSecrets {
  return checkSecretsSchema.parse(JSON.parse(decrypt(ciphertext, CHECK_SECRETS_PURPOSE)))
}

export interface MonitorAssignment {
  componentId: StatusComponentId
  configRevision: number
  intervalMs: number
  probe: MonitorProbe
  /** Changes whenever anything above changes; holds no secret. */
  fingerprint: string
}

/**
 * The probe for a stored check, or null when the stored config does not
 * describe one for the type (the monitor is then skipped and logged, never
 * guessed). Secrets are sent only with an HTTP(S) or Keyword check.
 */
export function buildMonitorProbe(
  checkType: StatusCheckType,
  checkConfig: unknown,
  secrets: CheckSecrets | null
): MonitorProbe | null {
  switch (checkType) {
    case 'http':
    case 'keyword': {
      const request = buildProbeRequest(checkType, checkConfig, secrets)
      return request && { type: 'http', request }
    }
    case 'port': {
      const parsed = portProbeInputSchema.safeParse(checkConfig)
      return parsed.success ? { type: 'port', request: parsed.data } : null
    }
    case 'dns': {
      const parsed = dnsProbeInputSchema.safeParse(checkConfig)
      return parsed.success ? { type: 'dns', request: parsed.data } : null
    }
    default:
      return null
  }
}

/** The HTTP request for a stored HTTP(S) or Keyword check, or null. */
function buildProbeRequest(
  checkType: StatusCheckType,
  checkConfig: unknown,
  secrets: CheckSecrets | null
): ProbeRequest | null {
  const parsed = monitorProbeInputSchema.safeParse(checkConfig)
  if (!parsed.success) return null
  const { keyword, headers, ...rest } = parsed.data
  if (checkType === 'keyword' && !keyword) return null
  return {
    ...rest,
    ...(checkType === 'keyword' ? { keyword } : {}),
    headers: [
      ...(headers ?? []),
      ...(secrets?.headers ?? []).map((h) => ({ name: h.name, value: h.value, secret: true })),
    ],
  }
}

function fingerprintOf(parts: unknown): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('base64url')
}

/** Whether the current database has any live, unpaused monitor the prober checks. */
export async function hasProbedMonitors(): Promise<boolean> {
  const [row] = await db
    .select({ id: statusComponents.id })
    .from(statusComponents)
    .where(and(probedMonitorFilter(), componentReadFilter('team')))
    .limit(1)
  return row !== undefined
}

/**
 * Whether any live, unpaused probed monitor is checked from `sourceId`, by the
 * same assignment rules as `loadCheckedMonitors`. Reads only each monitor's
 * chosen sources: nothing is decrypted or built, so a monitor whose settings
 * cannot be used still counts.
 */
export async function hasMonitorsCheckedFrom(
  sourceId: string,
  deps: LoadAssignmentsDeps = {}
): Promise<boolean> {
  const limits = await (deps.limits ?? (() => getTierLimits()))()
  if (!checkedMonitorsAllowed(limits)) return false
  const sources = await (deps.registry ?? monitorSourceRegistry()).listSources()
  if (!sources.some((s) => s.id === sourceId && s.enabled)) return false
  const maxLocations = await monitorLocationCap(sources, async () => limits)
  const rows = await db
    .select({ checkSources: statusComponents.checkSources })
    .from(statusComponents)
    .where(and(probedMonitorFilter(), componentReadFilter('team')))
  return rows.some((row) =>
    assignedSourceIds(row.checkSources, sources, maxLocations).includes(sourceId)
  )
}

/** Probed check types, not paused. Callers add `componentReadFilter` in the same statement. */
function probedMonitorFilter() {
  return and(
    inArray(statusComponents.checkType, [...PROBED_CHECK_TYPES]),
    isNull(statusComponents.pausedAt)
  )
}

export interface LoadAssignmentsDeps {
  registry?: MonitorSourceRegistry
  limits?: () => Promise<TierLimits>
}

/**
 * The checked monitors this source checks in the current database: live,
 * unpaused HTTP, Keyword, Port and DNS monitors assigned to `sourceId`, at their plan
 * interval. Empty when the plan has no checked monitors.
 */
export async function loadCheckedMonitors(
  sourceId: string,
  deps: LoadAssignmentsDeps = {}
): Promise<MonitorAssignment[]> {
  const limits = await (deps.limits ?? (() => getTierLimits()))()
  if (!checkedMonitorsAllowed(limits)) return []
  const sources = await (deps.registry ?? monitorSourceRegistry()).listSources()
  const maxLocations = await monitorLocationCap(sources, async () => limits)

  const rows = await db
    .select({
      id: statusComponents.id,
      checkType: statusComponents.checkType,
      checkConfig: statusComponents.checkConfig,
      checkSecretsEnc: statusComponents.checkSecretsEnc,
      intervalSeconds: statusComponents.intervalSeconds,
      checkSources: statusComponents.checkSources,
      configRevision: statusComponents.configRevision,
    })
    .from(statusComponents)
    .where(and(probedMonitorFilter(), componentReadFilter('team')))

  const out: MonitorAssignment[] = []
  for (const row of rows) {
    const assigned = assignedSourceIds(row.checkSources, sources, maxLocations)
    if (!assigned.includes(sourceId)) continue
    let secrets: CheckSecrets | null = null
    if (row.checkSecretsEnc) {
      try {
        secrets = decodeCheckSecrets(row.checkSecretsEnc)
      } catch (err) {
        log.error({ err, componentId: row.id }, 'monitor secrets could not be opened; not checked')
        continue
      }
    }
    const probe = buildMonitorProbe(row.checkType, row.checkConfig, secrets)
    if (!probe) {
      log.warn({ componentId: row.id }, 'monitor check config is not usable; not checked')
      continue
    }
    const intervalMs =
      monitorIntervalWithinPlan(row.intervalSeconds ?? DEFAULT_INTERVAL_SECONDS, limits) * 1000
    out.push({
      componentId: row.id,
      configRevision: row.configRevision,
      intervalMs,
      probe,
      fingerprint: fingerprintOf([
        row.configRevision,
        intervalMs,
        row.checkConfig,
        row.checkSecretsEnc,
      ]),
    })
  }
  return out
}
