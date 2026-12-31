/**
 * A monitor's settings: the stored row plus an edit in, the columns to write
 * and what the edit changed out. Pure, so every rule is checked against the
 * merged state (what is stored plus what is sent), never the edit alone.
 *
 * - **What is checked** is the probe built from the type, the check config
 *   and the secret headers. A change to it (URL, method, expected codes,
 *   keyword, headers, body, redirects, timeout; a Port check's host, port or
 *   TLS; a DNS check's name, record type, resolver or expected answer; or
 *   the type) resets the monitor (`checkChanged`). Names, visibility,
 *   publish settings, the interval, the locations, the alert recipients and
 *   the certificate warning do not.
 * - **The check config** keeps only the type's fields. Port and DNS checks
 *   send no headers, so a monitor that becomes one drops its secret headers.
 * - **Interval**: refused below the plan's floor when it is set, or when a
 *   monitor becomes checked. A stored interval under a floor that rose since
 *   (a downgrade) is left alone and raised at schedule time.
 * - **Escalation**: at least 2 monitoring intervals.
 * - **Locations**: enabled probe sources, at most `maxStatusMonitorLocations`;
 *   every location (null) is the first ones the plan allows.
 *   While only one location can be used, they are fixed: every location, and
 *   Down when it fails.
 * - **Visibility** and `segment_ids` stay in step: Everyone has no segments,
 *   Segments needs at least one, and Hidden keeps them for when it is shown
 *   again. A caller that sends only segments (the older form and API) moves
 *   between Everyone and Segments, and never unhides a hidden monitor.
 * - **Heartbeat** monitors are checked by their pings, not from locations.
 *   The interval is the period a ping is due in, held to the plan's floor;
 *   the grace period (`graceSeconds` in the check config) defaults to 10% of
 *   the period, at least a minute. Neither resets the monitor, and the
 *   two-interval escalation rule does not apply: Down already waits the
 *   period and the grace. Switching to Heartbeat keeps a stored HTTP check,
 *   so switching back restores it.
 * - **Inbound alert** monitors are checked by alerts POSTed to their webhook
 *   URL. They have no interval and no locations; their field mapping is
 *   stored as `check_config.inbound` and needs a state path and Down and Up
 *   values that do not overlap. Editing the mapping does not reset the
 *   monitor. Signing is on while the mapping names a `signatureHeader`, and
 *   then needs a shared secret, sealed with the other secrets; turning it
 *   off or switching type drops the secret.
 * - **Secrets** stay tied to the site they were entered for: when the URL
 *   moves to another origin, stored secret headers are not carried over and
 *   have to be entered again.
 */
import type { TierLimits } from '@/lib/server/domains/settings/tier-limits.types'
import {
  monitorIntervalFloor,
  monitorIntervalWithinPlan,
} from '@/lib/server/domains/settings/status-monitor-limits'
import type {
  StatusCheckType,
  StatusComponentStatus,
  StatusComponentVisibility,
  StatusPublishMode,
} from '@/lib/server/db'
import { ValidationError } from '@/lib/shared/errors'
import {
  MIN_HEARTBEAT_GRACE_SECONDS,
  type MonitorSettingsInput,
} from '@/lib/shared/status-monitor-config'
import * as inboundConfig from './status.monitor-config-inbound'
import { CREDENTIAL_HEADERS, checkHopUrl, validateRequest } from './monitor/probe-request'
import { validateDnsRequest } from './monitor/probe-dns'
import { validatePortRequest } from './monitor/probe-port'
import {
  DEFAULT_INTERVAL_SECONDS,
  PROBED_CHECK_TYPES,
  buildMonitorProbe,
  type CheckSecrets,
} from './prober/prober-assignments'
import { isPushType, type MonitorSource } from './status.monitor-sources'

/** The stored settings an edit is applied to. */
export interface StoredMonitorSettings {
  checkType: StatusCheckType
  checkConfig: Record<string, unknown> | null
  intervalSeconds: number | null
  publicName: string | null
  visibility: StatusComponentVisibility
  segmentIds: string[]
  publishMode: StatusPublishMode
  escalationMinutes: number
  downStatus: StatusComponentStatus
  slowThresholdMs: number | null
  slowAsDegraded: boolean
  showResponseTime: boolean
  checkSources: string[] | null
  downQuorum: number | null
  /** Who gets its Down and Up alerts; null is every teammate who manages the status page. */
  downAlertRecipients: string[] | null
  upAlertRecipients: string[] | null
}

/** A new monitor before its settings are applied: the column defaults. */
export const NEW_MONITOR_SETTINGS: StoredMonitorSettings = {
  checkType: 'manual',
  checkConfig: null,
  intervalSeconds: null,
  publicName: null,
  visibility: 'everyone',
  segmentIds: [],
  publishMode: 'confirm_first',
  escalationMinutes: 10,
  downStatus: 'major_outage',
  slowThresholdMs: null,
  slowAsDegraded: false,
  showResponseTime: false,
  checkSources: null,
  downQuorum: null,
  downAlertRecipients: null,
  upAlertRecipients: null,
}

export interface MonitorSettingsContext {
  limits: Pick<TierLimits, 'minStatusMonitorIntervalSeconds' | 'maxStatusMonitorLocations'>
  sources: readonly MonitorSource[]
  /** The stored secret headers, opened; null when there are none. */
  storedSecrets: CheckSecrets | null
}

export type MonitorSettingsEdit = MonitorSettingsInput & { segmentIds?: string[] }

export interface ResolvedMonitorSettings {
  values: StoredMonitorSettings
  /** The secrets to seal and store: undefined leaves the stored ones, null removes them. */
  secrets: CheckSecrets | null | undefined
  wasChecked: boolean
  checked: boolean
  /** What the monitor checks changed: reset it and bump its revision. */
  checkChanged: boolean
}

/** How long a Heartbeat monitor waits past its period: chosen, or 10% of it, at least a minute. */
export function heartbeatGraceSeconds(
  settings: Pick<StoredMonitorSettings, 'checkConfig' | 'intervalSeconds'>
): number {
  const chosen = settings.checkConfig?.graceSeconds
  if (typeof chosen === 'number' && chosen > 0) return chosen
  return Math.max(MIN_HEARTBEAT_GRACE_SECONDS, Math.ceil((settings.intervalSeconds ?? 0) / 10))
}

/** The stored check config with the grace period set (a heartbeat) or dropped. */
function withGrace(
  config: Record<string, unknown> | null,
  grace: number | null | undefined
): Record<string, unknown> | null {
  const { graceSeconds: _dropped, ...rest } = config ?? {}
  const out = grace == null ? rest : { ...rest, graceSeconds: grace }
  return Object.keys(out).length > 0 ? out : null
}

export function isCheckedType(type: StatusCheckType): boolean {
  return type !== 'manual'
}

function isProbedType(type: StatusCheckType): boolean {
  return (PROBED_CHECK_TYPES as readonly string[]).includes(type)
}

function invalid(message: string): ValidationError {
  return new ValidationError('VALIDATION_ERROR', message)
}

/** Whether a type's check is an HTTP request, which alone sends headers and secrets. */
function isHttpType(type: StatusCheckType): boolean {
  return type === 'http' || type === 'keyword'
}

type CheckEdit = NonNullable<MonitorSettingsInput['check']>

/** The fields a type's check stores; the rest of what was sent is dropped. */
function storedFields(type: StatusCheckType, check: CheckEdit): CheckEdit {
  const {
    host,
    port,
    tls,
    recordType,
    resolver,
    expectedAnswer,
    timeoutMs,
    certExpiryWarnDays,
    ...http
  } = check
  if (type === 'port') return { host, port, tls: tls || undefined, timeoutMs, certExpiryWarnDays }
  if (type === 'dns') {
    return { host, recordType, resolver: resolver || undefined, expectedAnswer, timeoutMs }
  }
  return { ...http, timeoutMs, certExpiryWarnDays }
}

/**
 * The check as stored: only the type's fields, keyword matching
 * case-insensitive unless told otherwise, and the certificate warning kept
 * only where there is a certificate to read.
 */
function normalizeCheck(type: StatusCheckType, check: CheckEdit) {
  const { keyword, certExpiryWarnDays, ...rest } = storedFields(type, check)
  // Plain headers are stored and shown, so credentials belong in secret headers.
  const credential = rest.headers?.find((h) => CREDENTIAL_HEADERS.has(h.name.toLowerCase()))
  if (credential) {
    throw invalid(`Add ${credential.name} as a secret header, so it is never shown.`)
  }
  const out: Record<string, unknown> = { ...rest }
  if (keyword) out.keyword = { ...keyword, caseInsensitive: keyword.caseInsensitive ?? true }
  const hasCertificate = type !== 'dns' && (type !== 'port' || rest.tls === true)
  if (hasCertificate && certExpiryWarnDays && certExpiryWarnDays.length > 0) {
    out.certExpiryWarnDays = [...new Set(certExpiryWarnDays)].sort((a, b) => b - a)
  }
  for (const key of Object.keys(out)) if (out[key] == null) delete out[key]
  return out
}

export function monitorHttpOrigin(config: Record<string, unknown> | null): string | null {
  const url = config?.url
  if (typeof url !== 'string') return null
  try {
    return new URL(url).origin
  } catch {
    return null
  }
}

function resolveSecrets(
  edit: MonitorSettingsEdit,
  stored: CheckSecrets | null,
  sameOrigin: boolean
): CheckSecrets | null | undefined {
  const storedHeaders = stored?.headers ?? []
  const mustReenter = () =>
    invalid('The URL now points to another site, so enter the secret header values again.')
  if (edit.secretHeaders === undefined) {
    if (storedHeaders.length > 0 && !sameOrigin) throw mustReenter()
    return undefined
  }
  if (edit.secretHeaders.length === 0) return null
  const headers = edit.secretHeaders.map((header) => {
    if (header.value !== undefined) return { name: header.name, value: header.value }
    const kept = storedHeaders.find((h) => h.name.toLowerCase() === header.name.toLowerCase())
    if (!kept) throw invalid(`Enter a value for the secret header ${header.name}.`)
    if (!sameOrigin) throw mustReenter()
    return { name: header.name, value: kept.value }
  })
  return { headers }
}

/** Check what a probed monitor runs, or refuse in words saying what is wrong. */
function validateCheck(
  type: StatusCheckType,
  config: Record<string, unknown> | null,
  secrets: CheckSecrets | null
): void {
  if (type === 'port') return validatePortCheck(config)
  if (type === 'dns') return validateDnsCheck(config)
  if (!config || typeof config.url !== 'string') throw invalid('Enter the URL to check.')
  if (type === 'keyword' && !config.keyword) throw invalid('A Keyword monitor needs a keyword.')
  const probe = buildMonitorProbe(type, config, secrets)
  if (probe?.type !== 'http') throw invalid('The check settings are not valid.')
  try {
    checkHopUrl(probe.request.url, undefined, 'invalid_url')
  } catch {
    throw invalid('Enter a full http:// or https:// URL on an allowed port.')
  }
  const failure = validateRequest(probe.request)
  if (failure) {
    const what: Record<string, string> = {
      method: 'Choose GET, HEAD or POST.',
      body: 'Only a POST check can send a body.',
      body_too_large: 'The request body is too large.',
      keyword: 'A HEAD check reads no body, so it cannot look for a keyword.',
      header: 'One of the headers cannot be sent.',
    }
    throw invalid(what[failure.detail ?? ''] ?? 'The check settings are not valid.')
  }
}

function validatePortCheck(config: Record<string, unknown> | null): void {
  const probe = buildMonitorProbe('port', config, null)
  if (probe?.type !== 'port') throw invalid('Enter the host and port to check.')
  const failure = validatePortRequest(probe.request)
  if (failure?.cause === 'blocked_port') throw invalid('This port cannot be checked.')
  if (failure) throw invalid('Enter a host name or IP address, without http://.')
}

function validateDnsCheck(config: Record<string, unknown> | null): void {
  const probe = buildMonitorProbe('dns', config, null)
  if (probe?.type !== 'dns') throw invalid('Enter the name to resolve and the record type.')
  const failure = validateDnsRequest(probe.request)
  if (!failure) return
  if (failure.detail === 'resolver') throw invalid('Enter the DNS server as an IP address.')
  if (failure.cause === 'blocked_address') {
    throw invalid('This name only resolves inside a network, so it cannot be checked.')
  }
  throw invalid('Enter a domain name, without http://.')
}

/** What a monitor checks, for comparing before and after an edit. */
function checkIdentity(
  type: StatusCheckType,
  config: Record<string, unknown> | null,
  secrets: CheckSecrets | null
): string {
  if (!isProbedType(type)) return JSON.stringify([type])
  const probe = buildMonitorProbe(type, config, secrets)
  if (probe?.type !== 'http') return JSON.stringify([type, probe?.request ?? null])
  // Header names are case-insensitive on the wire.
  const headers = probe.request.headers?.map((h) => ({ ...h, name: h.name.toLowerCase() }))
  return JSON.stringify([type, { ...probe.request, headers }])
}

function resolveVisibility(
  current: StoredMonitorSettings,
  edit: MonitorSettingsEdit
): Pick<StoredMonitorSettings, 'visibility' | 'segmentIds'> {
  const segmentIds = edit.segmentIds ?? current.segmentIds
  const visibility =
    edit.visibility ??
    (current.visibility === 'hidden' || edit.segmentIds === undefined
      ? current.visibility
      : edit.segmentIds.length > 0
        ? 'segments'
        : 'everyone')
  if (visibility === 'everyone') {
    if (edit.segmentIds && edit.segmentIds.length > 0) {
      throw invalid('Choose Segments to show this monitor only to some segments.')
    }
    return { visibility, segmentIds: [] }
  }
  if (visibility === 'segments' && segmentIds.length === 0) {
    throw invalid('Choose at least one segment, or show this monitor to everyone.')
  }
  return { visibility, segmentIds }
}

function validateLocations(
  checkSources: string[] | null,
  downQuorum: number | null,
  ctx: MonitorSettingsContext
): void {
  const probes = ctx.sources.filter((s) => s.enabled && s.kind === 'probe').map((s) => s.id)
  const max = ctx.limits.maxStatusMonitorLocations
  const usable = max === null ? probes.length : Math.min(probes.length, max)
  if (usable <= 1) {
    if (checkSources !== null || (downQuorum !== null && downQuorum !== 1)) {
      throw invalid('Checks run from one location, so locations cannot be chosen.')
    }
    return
  }
  // Every location (null) is checked from the first ones the plan allows
  // (`assignedSourceIds`), so it is always within the plan.
  const assigned = checkSources === null ? probes.slice(0, usable) : [...new Set(checkSources)]
  if (checkSources !== null) {
    if (assigned.length === 0) throw invalid('Choose at least one location.')
    const unknown = assigned.find((id) => !probes.includes(id))
    if (unknown) throw invalid(`Location ${unknown} is not available.`)
    if (max !== null && assigned.length > max) {
      throw invalid(`Your plan checks each monitor from at most ${max} locations.`)
    }
  }
  if (downQuorum !== null && downQuorum > assigned.length) {
    throw invalid(`Down needs between 1 and ${assigned.length} locations to fail.`)
  }
}

/** An alert's recipients after an edit: unchanged when not sent, each named once. */
function recipients(edited: string[] | null | undefined, stored: string[] | null): string[] | null {
  if (edited === undefined) return stored
  return edited === null ? null : [...new Set(edited)]
}

/**
 * Apply an edit (or a new monitor's settings, against
 * `NEW_MONITOR_SETTINGS`) to the stored settings. Throws a
 * `VALIDATION_ERROR` naming what to fix.
 */
export function resolveMonitorSettings(
  current: StoredMonitorSettings,
  edit: MonitorSettingsEdit,
  ctx: MonitorSettingsContext
): ResolvedMonitorSettings {
  const checkType = edit.checkType ?? current.checkType
  const wasChecked = isCheckedType(current.checkType)
  const checked = isCheckedType(checkType)
  const becameChecked = checked && !wasChecked
  const heartbeat = checkType === 'heartbeat'
  const inbound = checkType === 'inbound'
  const push = isPushType(checkType)
  if (edit.graceSeconds !== undefined && !heartbeat) {
    throw invalid('Only a Heartbeat monitor has a grace period.')
  }
  const grace = !heartbeat
    ? null
    : edit.graceSeconds !== undefined
      ? edit.graceSeconds
      : current.checkType === 'heartbeat'
        ? (current.checkConfig?.graceSeconds as number | undefined)
        : null
  const mapping = inboundConfig.resolveInboundMapping(checkType, current, edit)
  const checkConfig = inboundConfig.withInbound(
    withGrace(edit.check ? normalizeCheck(checkType, edit.check) : current.checkConfig, grace),
    mapping
  )

  // Only an HTTP(S) or Keyword check sends headers: a Port or DNS monitor
  // takes no secrets and drops any stored ones.
  const sendsHeaders = !isProbedType(checkType) || isHttpType(checkType)
  if (!sendsHeaders && (edit.secretHeaders?.length ?? 0) > 0) {
    throw invalid('Only an HTTP(S) or Keyword check sends headers.')
  }
  const sameOrigin = monitorHttpOrigin(checkConfig) === monitorHttpOrigin(current.checkConfig)
  const resolvedSecrets = sendsHeaders
    ? resolveSecrets(edit, ctx.storedSecrets, sameOrigin)
    : ctx.storedSecrets
      ? null
      : undefined
  // Sealing uses a fresh IV, so re-sealing the same secrets would look like a
  // new check to the prober: keep the stored ones when nothing differs.
  const headerSecrets =
    resolvedSecrets !== undefined &&
    JSON.stringify(resolvedSecrets?.headers ?? []) ===
      JSON.stringify(ctx.storedSecrets?.headers ?? [])
      ? undefined
      : resolvedSecrets
  const secrets = inboundConfig.withSigningSecret(headerSecrets, ctx.storedSecrets, edit, mapping)
  const nextSecrets = secrets === undefined ? ctx.storedSecrets : secrets
  if (isProbedType(checkType)) validateCheck(checkType, checkConfig, nextSecrets)

  const checkChanged =
    (wasChecked || checked) &&
    checkIdentity(current.checkType, current.checkConfig, ctx.storedSecrets) !==
      checkIdentity(checkType, checkConfig, nextSecrets)

  const floor = monitorIntervalFloor(ctx.limits)
  let intervalSeconds = inbound ? null : (edit.intervalSeconds ?? current.intervalSeconds)
  if (checked && !inbound) {
    intervalSeconds ??= Math.max(DEFAULT_INTERVAL_SECONDS, floor)
    if ((edit.intervalSeconds !== undefined || becameChecked) && intervalSeconds < floor) {
      throw invalid(`The monitoring interval must be at least ${floor} seconds on your plan.`)
    }
  }

  const escalationMinutes = edit.escalationMinutes ?? current.escalationMinutes
  if (
    checked &&
    !push &&
    (edit.escalationMinutes !== undefined || edit.intervalSeconds !== undefined || becameChecked)
  ) {
    const minimum = Math.ceil((2 * monitorIntervalWithinPlan(intervalSeconds!, ctx.limits)) / 60)
    if (escalationMinutes < minimum) {
      throw invalid(
        `Wait at least 2 monitoring intervals (${minimum} minutes) before posting without a person.`
      )
    }
  }

  let checkSources = edit.checkSources === undefined ? current.checkSources : edit.checkSources
  let downQuorum = edit.downQuorum === undefined ? current.downQuorum : edit.downQuorum
  if (push) {
    if ((edit.checkSources ?? null) !== null || (edit.downQuorum ?? 1) !== 1) {
      const by = heartbeat
        ? 'A Heartbeat monitor is checked by its pings'
        : 'An Inbound alert monitor is checked by its alerts'
      throw invalid(`${by}, so locations cannot be chosen.`)
    }
    checkSources = null
    downQuorum = null
  } else if (
    checked &&
    (edit.checkSources !== undefined || edit.downQuorum !== undefined || becameChecked)
  ) {
    validateLocations(checkSources, downQuorum, ctx)
  }

  const publicName =
    edit.publicName === undefined ? current.publicName : edit.publicName?.trim() || null

  return {
    values: {
      checkType,
      checkConfig,
      intervalSeconds,
      publicName,
      ...resolveVisibility(current, edit),
      publishMode: edit.publishMode ?? current.publishMode,
      escalationMinutes,
      downStatus: edit.downStatus ?? current.downStatus,
      slowThresholdMs:
        edit.slowThresholdMs === undefined ? current.slowThresholdMs : edit.slowThresholdMs,
      slowAsDegraded: edit.slowAsDegraded ?? current.slowAsDegraded,
      showResponseTime: edit.showResponseTime ?? current.showResponseTime,
      checkSources: checkSources === null ? null : [...new Set(checkSources)],
      downQuorum,
      downAlertRecipients: recipients(edit.downAlertRecipients, current.downAlertRecipients),
      upAlertRecipients: recipients(edit.upAlertRecipients, current.upAlertRecipients),
    },
    secrets,
    wasChecked,
    checked,
    checkChanged,
  }
}
