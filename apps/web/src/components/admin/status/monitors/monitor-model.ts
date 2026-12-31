/**
 * The Monitors screens' view model, kept pure so its rules are tested on
 * their own: how the list sorts and folds, what a downtime's outcome is, and
 * how the New and Edit monitor form turns into a save.
 *
 * - **Problems first.** Down monitors are pinned above the table. The table
 *   keeps the status page's order, so it can be reordered by dragging, and a
 *   group with every monitor healthy (Up, or a manual monitor that is
 *   Operational) folds to one row, unless a search is narrowing the list.
 * - **Reorder.** A move takes the monitor's whole container in page order,
 *   rows hidden by the search or pinned above included, and returns the new
 *   order of ids for it.
 * - **Form to save.** An edit sends only what the form owns. A check keeps
 *   the stored fields the form does not show (body, redirects, keyword case),
 *   and is left out when nothing in it changed. Secret headers are sent only
 *   when touched, since an empty list removes them all, and only for an
 *   HTTP(S) or Keyword check. A Port check sends its host, port and TLS; a
 *   DNS check its name, record type, DNS server and expected answer. A
 *   Heartbeat or Manual monitor sends no check, and only a Heartbeat sends a
 *   grace period. An Inbound alert monitor sends its field mapping (when it
 *   changed), no interval, and its signing secret only when one is typed.
 */
import type { IntlShape } from 'react-intl'
import type { StatusComponentAdmin, StatusMonitorHealth } from '@/lib/client/queries/status'
import type { MonitorSettingsInput } from '@/lib/shared/status-monitor-config'
import type { DnsRecordType, MonitorTestInput } from '@/lib/shared/status-monitor-probe'
import { parsePath } from '@/lib/shared/status-inbound-mapping'
import {
  hasBadHeaderValue,
  isHttpHeaderName,
  isProbeHeaderName,
} from '@/lib/shared/status-monitor-headers'
import {
  DEFAULT_INBOUND_SIGNATURE_HEADER,
  DEFAULT_INBOUND_TIMESTAMP_HEADER,
  DEFAULT_INBOUND_STALE_MINUTES,
  MIN_INBOUND_STALE_MINUTES,
  MAX_INBOUND_STALE_MINUTES,
  INBOUND_ALERT_PRESETS,
  inboundAlertMappingSchema,
  type InboundAlertMapping,
} from '@/lib/shared/status-inbound-alert'

export type MonitorType = 'http' | 'keyword' | 'port' | 'dns' | 'heartbeat' | 'inbound' | 'manual'
export type MonitorState = 'up' | 'down' | 'paused' | 'pending'
export type MonitorVisibility = 'everyone' | 'segments' | 'hidden'

export interface MonitorRow {
  component: StatusComponentAdmin
  /** Null for a manual monitor, or a checked one the health read has not returned yet. */
  health: StatusMonitorHealth | null
}

export interface MonitorSection {
  /** Null for monitors not in a group. */
  group: { id: string; name: string } | null
  rows: MonitorRow[]
  /** Every monitor in it is healthy and no search is on: shown as one summary row. */
  foldable: boolean
}

export interface MonitorListModel {
  /** Down monitors, shown above the table. */
  pinned: MonitorRow[]
  sections: MonitorSection[]
  counts: { up: number; down: number; paused: number; manual: number }
}

export function isChecked(component: Pick<StatusComponentAdmin, 'checkType'>): boolean {
  return component.checkType !== 'manual'
}

/** A monitor's state for display: a checked one's health, Pending until it is read. */
export function rowState(row: MonitorRow): MonitorState | null {
  if (!isChecked(row.component)) return null
  if (row.component.pausedAt) return 'paused'
  return row.health?.state ?? 'pending'
}

/** 0 for Down, 1 for anything else that needs a look, 2 for healthy. */
function problemRank(row: MonitorRow): number {
  const state = rowState(row)
  if (state === 'down') return 0
  if (state === null) return row.component.status === 'operational' ? 2 : 1
  return state === 'up' ? 2 : 1
}

/** A short, non-secret target for the list and the detail header. */
export function monitorTarget(component: StatusComponentAdmin): string | null {
  const check = component.checkConfig
  if (!check) return null
  if (isHttpCheck(component.checkType))
    return check.url ? (httpTarget(check.url)?.host ?? null) : null
  if (component.checkType === 'port' && check.host && check.port) {
    return check.host.includes(':')
      ? `[${check.host}]:${check.port}`
      : `${check.host}:${check.port}`
  }
  return component.checkType === 'dns' ? (check.host ?? null) : null
}

function matches(row: MonitorRow, term: string): boolean {
  if (term === '') return true
  const c = row.component
  const check = c.checkConfig
  return [c.name, c.publicName ?? '', c.description ?? '', check?.url ?? '', check?.host ?? '']
    .join('\n')
    .toLowerCase()
    .includes(term)
}

export function buildMonitorList(
  data: {
    groups: Array<{ id: string; name: string; components: StatusComponentAdmin[] }>
    ungrouped: StatusComponentAdmin[]
  },
  health: readonly StatusMonitorHealth[],
  search: string
): MonitorListModel {
  const byId = new Map(health.map((h) => [h.componentId as string, h]))
  const toRow = (component: StatusComponentAdmin): MonitorRow => ({
    component,
    health: isChecked(component) ? (byId.get(component.id) ?? null) : null,
  })
  const term = search.trim().toLowerCase()
  const all = [...data.ungrouped, ...data.groups.flatMap((g) => g.components)].map(toRow)

  const counts = { up: 0, down: 0, paused: 0, manual: 0 }
  for (const row of all) {
    const state = rowState(row)
    if (state === null) counts.manual++
    else if (state === 'up' || state === 'down' || state === 'paused') counts[state]++
  }

  const pinned = all.filter((row) => rowState(row) === 'down' && matches(row, term))
  const section = (group: MonitorSection['group'], components: StatusComponentAdmin[]) => {
    const rows = components.map(toRow).filter((row) => matches(row, term))
    return {
      group,
      rows,
      foldable: term === '' && rows.length > 0 && rows.every((row) => problemRank(row) === 2),
    }
  }
  const sections = data.groups
    .map((g) => section({ id: g.id, name: g.name }, g.components))
    .filter((s) => term === '' || s.rows.length > 0)
  const loose = section(null, data.ungrouped)
  if (loose.rows.length > 0) sections.push(loose)
  return { pinned, sections, counts }
}

/**
 * The ids of a container after moving `activeId` to `overId`'s place, or to
 * the end when `overId` is not in it (a drop on the group's header). The
 * container is the full page-order list, so rows not on screen keep theirs.
 */
export function moveInContainer(
  container: readonly { id: string }[],
  activeId: string,
  overId: string | null
): string[] {
  const ids = container.map((c) => c.id).filter((id) => id !== activeId)
  const from = container.findIndex((c) => c.id === activeId)
  const to = overId === null ? -1 : container.findIndex((c) => c.id === overId)
  if (to === -1) return [...ids, activeId]
  // Moving down lands after the target, moving up before it (a sortable list's swap).
  const at = ids.indexOf(overId!) + (from !== -1 && from < to ? 1 : 0)
  return [...ids.slice(0, at), activeId, ...ids.slice(at)]
}

/** The one quiet line over the list when the plan hides some monitors from the page. */
export function hiddenLine(intl: IntlShape, count: number, planName: string | null): string {
  return planName
    ? intl.formatMessage(
        {
          id: 'admin.status.monitors.planHiddenOnPlan',
          defaultMessage:
            '{count, plural, one {# service is hidden from your status page on the {plan} plan. It comes back when you upgrade.} other {# services are hidden from your status page on the {plan} plan. They come back when you upgrade.}}',
        },
        { count, plan: planName }
      )
    : intl.formatMessage(
        {
          id: 'admin.status.monitors.planHidden',
          defaultMessage:
            '{count, plural, one {# service is hidden from your status page. It comes back when you upgrade.} other {# services are hidden from your status page. They come back when you upgrade.}}',
        },
        { count }
      )
}

/** The mean of the rows' 24 hour uptime, over those that have one; null with none. */
export function meanUptime(rows: readonly MonitorRow[]): number | null {
  const values = rows.map((r) => r.health?.uptime24h).filter((v): v is number => v != null)
  return values.length > 0 ? values.reduce((a, b) => a + b, 0) / values.length : null
}

// ============================================================================
// Downtimes
// ============================================================================

export type DowntimeOutcome =
  | 'ongoing_not_posted'
  | 'ongoing_posted'
  | 'posted'
  | 'dismissed'
  | 'recovered'
  | 'check_changed'
  | 'paused'
  | 'deleted'

export function downtimeOutcome(d: {
  endedAt: string | null
  state: 'not_posted' | 'posted' | 'dismissed'
  endReason: 'recovered' | 'check_changed' | 'paused' | 'deleted' | null
}): DowntimeOutcome {
  if (d.state === 'dismissed') return 'dismissed'
  if (d.endedAt === null) return d.state === 'posted' ? 'ongoing_posted' : 'ongoing_not_posted'
  if (d.state === 'posted') return 'posted'
  return d.endReason ?? 'recovered'
}

/** A duration in whole seconds, minutes, hours or days, the largest that fits. */
export function durationParts(ms: number): {
  value: number
  unit: 'second' | 'minute' | 'hour' | 'day'
} {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return { value: s, unit: 'second' }
  if (s < 3600) return { value: Math.floor(s / 60), unit: 'minute' }
  if (s < 86_400) return { value: Math.floor(s / 3600), unit: 'hour' }
  return { value: Math.floor(s / 86_400), unit: 'day' }
}

// ============================================================================
// The form
// ============================================================================

export interface SecretHeaderValue {
  name: string
  /** Empty on a stored header: its value is kept unless a new one is typed. */
  value: string
  stored: boolean
}

export interface MonitorFormValues {
  type: MonitorType
  name: string
  url: string
  intervalSeconds: number
  method: 'GET' | 'HEAD' | 'POST'
  /** Expected status codes as typed: "2xx", or "200, 301". */
  expectedStatus: string
  timeoutSeconds: number
  headers: Array<{ name: string; value: string }>
  secretHeaders: SecretHeaderValue[]
  secretHeadersTouched: boolean
  keywordText: string
  keywordMode: 'present' | 'absent'
  /** A Port or DNS check's host name or address (the name to resolve, for DNS). */
  host: string
  /** A Port check's port, as typed. */
  port: string
  tls: boolean
  recordType: DnsRecordType
  /** A DNS server's IP address; empty uses this server's resolver. */
  resolver: string
  /** Up whenever the name resolves, or only when an answer matches. */
  answerMode: 'any' | 'contains' | 'equals'
  answerValue: string
  certWarn: boolean
  downAlerts: AlertRecipients
  upAlerts: AlertRecipients
  graceSeconds: number | null
  inbound: InboundFormValues
  visibility: MonitorVisibility
  segmentIds: string[]
  publicName: string
  description: string
  groupId: string | null
  showUptime: boolean
  /** Chart the response time on the public page (probed types only). */
  showResponseTime: boolean
  downStatus: 'major_outage' | 'partial_outage' | 'degraded_performance'
  publishMode: 'confirm_first' | 'post_automatically'
  escalationMinutes: number
  /** Checked from these locations; null is every location (`monitor-locations.ts`). */
  checkSources: string[] | null
  /** Down when this many locations fail; null is a majority. */
  downQuorum: number | null
}

/** An Inbound alert monitor's field mapping and signing, as the form edits them. */
export interface InboundFormValues {
  statePath: string
  /** Values meaning Down, as typed: comma-separated. */
  downValues: string
  upValues: string
  /** Preserve values containing commas on an unrelated edit of an API-created monitor. */
  savedDownValues?: string[]
  savedUpValues?: string[]
  messagePath: string
  alertIdPath: string
  staleMinutes: number
  signed: boolean
  signatureHeader: string
  /** Signed alerts also carry a signed send time, so an old one sent again is refused. */
  timestamped: boolean
  timestampHeader: string
  /** A new shared secret as typed; empty keeps the stored one. */
  signingSecret: string
  /** Whether a secret is stored already. */
  hasStoredSecret: boolean
}

/** The shortest signing secret the server takes. */
export const MIN_SIGNING_SECRET_LENGTH = 16

/** Comma-separated values as a list, each once. */
export function splitValues(text: string, saved?: string[]): string[] {
  if (saved && text === saved.join(', ')) return saved
  const seen = new Set<string>()
  return text
    .split(',')
    .map((v) => v.trim())
    .filter((v) => v && !seen.has(v.toLowerCase()) && seen.add(v.toLowerCase()))
}

/** The form's mapping fields for a preset or a stored mapping. */
export function inboundFormFrom(
  mapping: Partial<InboundAlertMapping> & { hasSigningSecret?: boolean }
): InboundFormValues {
  return {
    statePath: mapping.statePath ?? '',
    downValues: (mapping.downValues ?? []).join(', '),
    upValues: (mapping.upValues ?? []).join(', '),
    savedDownValues: mapping.downValues,
    savedUpValues: mapping.upValues,
    messagePath: mapping.messagePath ?? '',
    alertIdPath: mapping.alertIdPath ?? '',
    staleMinutes: mapping.staleMinutes ?? DEFAULT_INBOUND_STALE_MINUTES,
    signed: Boolean(mapping.signatureHeader),
    signatureHeader: mapping.signatureHeader ?? DEFAULT_INBOUND_SIGNATURE_HEADER,
    timestamped: Boolean(mapping.signatureHeader && mapping.timestampHeader),
    timestampHeader: mapping.timestampHeader ?? DEFAULT_INBOUND_TIMESTAMP_HEADER,
    signingSecret: '',
    hasStoredSecret: mapping.hasSigningSecret ?? false,
  }
}

/** The mapping the form describes. */
export function inboundMappingFromForm(values: InboundFormValues): InboundAlertMapping {
  const mapping: InboundAlertMapping = {
    statePath: values.statePath.trim(),
    downValues: splitValues(values.downValues, values.savedDownValues),
    upValues: splitValues(values.upValues, values.savedUpValues),
  }
  if (values.messagePath.trim()) mapping.messagePath = values.messagePath.trim()
  if (values.alertIdPath.trim()) mapping.alertIdPath = values.alertIdPath.trim()
  if (values.signed) mapping.signatureHeader = values.signatureHeader.trim()
  if (values.signed && values.timestamped) mapping.timestampHeader = values.timestampHeader.trim()
  if (values.staleMinutes !== DEFAULT_INBOUND_STALE_MINUTES) {
    mapping.staleMinutes = values.staleMinutes
  }
  return mapping
}

/**
 * Who gets a monitor's Down alerts or Up alerts, as the form edits it:
 * everyone who manages the status page (stored as null), chosen teammates
 * (a list), or nobody (an empty list).
 */
export interface AlertRecipients {
  mode: 'everyone' | 'chosen' | 'off'
  ids: string[]
}

export function alertRecipientsFromStored(stored: string[] | null | undefined): AlertRecipients {
  if (stored == null) return { mode: 'everyone', ids: [] }
  return stored.length === 0 ? { mode: 'off', ids: [] } : { mode: 'chosen', ids: [...stored] }
}

export function alertRecipientsToStored(value: AlertRecipients): string[] | null {
  if (value.mode === 'everyone') return null
  return value.mode === 'off' ? [] : value.ids
}

export function sameRecipients(a: AlertRecipients, b: AlertRecipients): boolean {
  if (a.mode !== b.mode) return false
  if (a.mode !== 'chosen') return true
  const ids = new Set(a.ids)
  return ids.size === b.ids.length && b.ids.every((id) => ids.has(id))
}

export const DEFAULT_CERT_WARN_DAYS = [14, 3]
const DEFAULT_TIMEOUT_SECONDS = 10

/** The intervals offered, in seconds. */
export const INTERVAL_CHOICES = [60, 120, 300, 600, 900, 1800, 3600, 21_600, 43_200, 86_400]

export function intervalChoices(floorSeconds: number, current?: number | null): number[] {
  const choices = INTERVAL_CHOICES.filter((s) => s >= floorSeconds)
  // A stored interval under a floor that rose since stays selectable as it is.
  if (current && !choices.includes(current)) return [...choices, current].sort((a, b) => a - b)
  return choices
}

export function emptyMonitorForm(
  floorSeconds: number,
  groupId: string | null = null
): MonitorFormValues {
  return {
    type: 'http',
    name: '',
    url: '',
    intervalSeconds: Math.max(60, floorSeconds),
    method: 'GET',
    expectedStatus: '2xx',
    timeoutSeconds: DEFAULT_TIMEOUT_SECONDS,
    headers: [],
    secretHeaders: [],
    secretHeadersTouched: false,
    keywordText: '',
    keywordMode: 'present',
    host: '',
    port: '',
    tls: false,
    recordType: 'A',
    resolver: '',
    answerMode: 'any',
    answerValue: '',
    certWarn: true,
    downAlerts: { mode: 'everyone', ids: [] },
    upAlerts: { mode: 'everyone', ids: [] },
    graceSeconds: null,
    inbound: inboundFormFrom(INBOUND_ALERT_PRESETS.status_up_down),
    visibility: 'hidden',
    segmentIds: [],
    publicName: '',
    description: '',
    groupId,
    showUptime: true,
    showResponseTime: false,
    downStatus: 'major_outage',
    publishMode: 'confirm_first',
    escalationMinutes: Math.max(
      10,
      minimumEscalationMinutes(Math.max(60, floorSeconds), floorSeconds)
    ),
    checkSources: null,
    downQuorum: null,
  }
}

function expectedStatusText(values: readonly (number | string)[] | undefined): string {
  return values && values.length > 0 ? values.join(', ') : '2xx'
}

export function formFromComponent(
  c: StatusComponentAdmin,
  floorSeconds: number
): MonitorFormValues {
  const base = emptyMonitorForm(floorSeconds, c.groupId)
  const check = c.checkConfig
  return {
    ...base,
    type: c.checkType,
    name: c.name,
    url: check?.url ?? '',
    intervalSeconds: c.intervalSeconds ?? base.intervalSeconds,
    method: check?.method ?? 'GET',
    expectedStatus: expectedStatusText(check?.expectedStatus),
    timeoutSeconds: check?.timeoutMs ? check.timeoutMs / 1000 : DEFAULT_TIMEOUT_SECONDS,
    headers: check?.headers ?? [],
    secretHeaders: (check?.secretHeaderNames ?? c.retainedHttpAuth?.secretHeaderNames ?? []).map(
      (name) => ({
        name,
        value: '',
        stored: true,
      })
    ),
    keywordText: check?.keyword?.text ?? '',
    keywordMode: check?.keyword?.mode ?? 'present',
    host: check?.host ?? '',
    port: check?.port ? String(check.port) : '',
    tls: check?.tls ?? false,
    recordType: check?.recordType ?? 'A',
    resolver: check?.resolver ?? '',
    answerMode: check?.expectedAnswer?.mode ?? 'any',
    answerValue: check?.expectedAnswer?.value ?? '',
    certWarn: check ? (check.certExpiryWarnDays?.length ?? 0) > 0 : true,
    downAlerts: alertRecipientsFromStored(c.downAlertRecipients),
    upAlerts: alertRecipientsFromStored(c.upAlertRecipients),
    graceSeconds: c.automaticGrace ? null : c.graceSeconds,
    inbound: c.inboundAlert ? inboundFormFrom(c.inboundAlert) : base.inbound,
    visibility: c.visibility,
    segmentIds: c.segmentIds,
    publicName: c.publicName ?? '',
    description: c.description ?? '',
    showUptime: c.showUptime,
    showResponseTime: c.showResponseTime,
    downStatus:
      c.downStatus === 'partial_outage' || c.downStatus === 'degraded_performance'
        ? c.downStatus
        : 'major_outage',
    publishMode: c.publishMode,
    escalationMinutes: c.escalationMinutes,
    checkSources: c.checkSources ?? null,
    downQuorum: c.downQuorum ?? null,
  }
}

/** Parse "2xx, 301" into expected codes; null when any part is not a code or class. */
export function parseExpectedStatus(
  text: string
): Array<number | '1xx' | '2xx' | '3xx' | '4xx' | '5xx'> | null {
  const parts = text
    .split(/[\s,]+/)
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean)
  if (parts.length === 0) return []
  const out: Array<number | '1xx' | '2xx' | '3xx' | '4xx' | '5xx'> = []
  for (const part of parts) {
    if (/^[1-5]xx$/.test(part)) out.push(part as '2xx')
    else if (/^[1-5]\d\d$/.test(part)) out.push(Number(part))
    else return null
  }
  return out
}

export type MonitorFormError =
  | { field: 'name'; code: 'required' }
  | { field: 'url'; code: 'required' | 'invalid' }
  | { field: 'keywordText'; code: 'required' }
  | { field: 'host'; code: 'required' | 'invalid' | 'domain' }
  | { field: 'port'; code: 'invalid' }
  | { field: 'resolver'; code: 'invalid' }
  | { field: 'answerValue'; code: 'required' }
  | { field: 'expectedStatus'; code: 'invalid' }
  | {
      field: 'timeoutSeconds' | 'graceSeconds' | 'inboundStale' | 'escalationMinutes'
      code: 'range'
      min: number
      max: number
    }
  | { field: 'escalationMinutes'; code: 'too_short'; minimum: number }
  | { field: 'segmentIds'; code: 'required' }
  | { field: 'secretHeaders'; code: 'value_required'; name: string }
  | { field: 'headers'; code: 'invalid' }
  | { field: 'downAlerts' | 'upAlerts'; code: 'required' }
  | { field: 'inboundStatePath'; code: 'required' }
  | {
      field: 'inboundMessagePath' | 'inboundAlertIdPath' | 'inboundTimestampHeader'
      code: 'invalid'
    }
  | { field: 'inboundValues'; code: 'required' | 'overlap' | 'limit' }
  | { field: 'inboundSignatureHeader'; code: 'required' }
  | { field: 'inboundSecret'; code: 'required' | 'too_short' }

/** Probed types: checked from locations on a schedule. */
export function isProbed(type: MonitorType): boolean {
  return type === 'http' || type === 'keyword' || type === 'port' || type === 'dns'
}

/** Both URL checks share a request. The content condition selects the stored type. */
export function isHttpCheck(type: MonitorType): boolean {
  return type === 'http' || type === 'keyword'
}

/** Whether the check reads a certificate: HTTP(S), Keyword, and Port with TLS. */
export function readsCertificate(values: Pick<MonitorFormValues, 'type' | 'tls' | 'url'>): boolean {
  return (
    (isHttpCheck(values.type) && /^https:\/\//i.test(values.url.trim())) ||
    (values.type === 'port' && values.tls)
  )
}

function httpTarget(value: string): URL | null {
  if (value.trim().length > 2048 || !/^https?:\/\/[^\s/]+/i.test(value.trim())) return null
  try {
    const target = new URL(value)
    return target.username || target.password ? null : target
  } catch {
    return null
  }
}

export function suggestedMonitorName(values: MonitorFormValues): string {
  const host = isHttpCheck(values.type)
    ? httpTarget(values.url)?.hostname
    : isProbed(values.type)
      ? values.host.trim()
      : ''
  return host?.slice(0, 200) ?? ''
}

/** Never send a retained credential to a different origin, even for a draft test. */
export function needsNewSecrets(
  values: MonitorFormValues,
  original: StatusComponentAdmin | null
): boolean {
  if (!isHttpCheck(values.type) || !original) return false
  const target = httpTarget(values.url)
  const prior =
    httpTarget(original.checkConfig?.url ?? '')?.origin ?? original.retainedHttpAuth?.origin
  return !!target && target.origin !== prior
}

const HOST_NAME = /^(?!-)[a-z0-9_-]{1,63}(?<!-)(\.(?!-)[a-z0-9_-]{1,63}(?<!-))*\.?$/i
const IPV4_LITERAL = /^\d+(?:\.\d+){3}$/

/** A host name or IP address as typed for a Port or DNS check, before the server checks it. */
export function looksLikeHost(text: string): boolean {
  const host = text.trim()
  if (host.length > 253) return false
  return host.includes(':') || IPV4_LITERAL.test(host) ? validIpAddress(host) : HOST_NAME.test(host)
}

/** A Port check's port as typed, or null when it is not a whole number from 1 to 65535. */
export function parsePort(text: string): number | null {
  if (!/^\d{1,5}$/.test(text.trim())) return null
  const port = Number(text.trim())
  return port >= 1 && port <= 65_535 ? port : null
}

/** Test now's input for a saved monitor's stored check, or null when it has none. */
export function testInputFromStored(
  type: MonitorType,
  check: NonNullable<StatusComponentAdmin['checkConfig']>
): MonitorTestInput | null {
  const { host, port, timeoutMs } = check
  if (type === 'port') return host && port ? { type, host, port, tls: check.tls, timeoutMs } : null
  if (type === 'dns') {
    const { recordType, resolver, expectedAnswer } = check
    return host && recordType
      ? { type, host, recordType, resolver, expectedAnswer, timeoutMs }
      : null
  }
  if (!isHttpCheck(type) || !check.url) return null
  return {
    url: check.url,
    method: check.method,
    headers: check.headers,
    body: check.body,
    expectedStatus: check.expectedStatus,
    keyword: type === 'keyword' ? check.keyword : undefined,
    followRedirects: check.followRedirects,
    timeoutMs,
  }
}

export type DraftTestInput = MonitorTestInput & {
  monitorId?: string
  retainedSecretHeaders?: string[]
}

/** Match the saved probe, including API-only options. No stored secret values go to the browser. */
export function testInputFromForm(
  values: MonitorFormValues,
  original: StatusComponentAdmin | null = null
): DraftTestInput | null {
  if (!isProbed(values.type) || validateProbe(values, original).length) return null
  const stored = original?.checkConfig ?? null
  if (isHttpCheck(values.type)) {
    const check = checkFromForm(values, stored)
    const retained = values.secretHeaders.filter((h) => h.stored && !h.value)
    return {
      url: values.url.trim(),
      method: values.method,
      headers: [
        ...(check.headers ?? []),
        ...values.secretHeaders
          .filter((h) => h.name.trim() && h.value)
          .map((h) => ({ name: h.name.trim(), value: h.value, secret: true })),
      ],
      body: check.body,
      followRedirects: check.followRedirects,
      expectedStatus: check.expectedStatus,
      keyword: check.keyword && {
        ...check.keyword,
        caseInsensitive: check.keyword.caseInsensitive ?? true,
      },
      timeoutMs: check.timeoutMs,
      ...(original && retained.length
        ? {
            monitorId: original.id,
            retainedSecretHeaders: retained.map((h) => h.name),
          }
        : {}),
    }
  }
  const timeoutMs = stored?.timeoutMs ?? DEFAULT_TIMEOUT_SECONDS * 1000
  const host = values.host.trim()
  if (values.type === 'port') {
    return { type: 'port', host, port: Number(values.port), tls: values.tls, timeoutMs }
  }
  return {
    type: 'dns',
    host,
    recordType: values.recordType,
    resolver: values.resolver.trim() || null,
    expectedAnswer:
      values.answerMode === 'any'
        ? null
        : { mode: values.answerMode, value: values.answerValue.trim() },
    timeoutMs,
  }
}

/** A name, schedule, location, audience, webhook mapping or recipient edit keeps health. */
export function checkChanges(
  original: StatusComponentAdmin,
  values: MonitorFormValues,
  floor: number
): boolean {
  if (values.type !== original.checkType) return true
  if (!isProbed(values.type)) return false
  const before = testInputFromForm(formFromComponent(original, floor), original)
  const after = testInputFromForm(values, original)
  return after !== null && !sameJson(before, after)
}

/** The shortest escalation the server accepts: 2 monitoring intervals, in minutes. */
export function minimumEscalationMinutes(intervalSeconds: number, floorSeconds: number): number {
  return Math.ceil((2 * Math.max(intervalSeconds, floorSeconds)) / 60)
}

export function escalationShown(values: MonitorFormValues): boolean {
  return (
    values.type !== 'manual' &&
    values.visibility !== 'hidden' &&
    values.publishMode === 'confirm_first'
  )
}

export function minimumReviewMinutes(values: MonitorFormValues, floor: number): number {
  return isProbed(values.type) ? minimumEscalationMinutes(values.intervalSeconds, floor) : 1
}

export function isCredentialHeader(name: string): boolean {
  return ['authorization', 'cookie', 'proxy-authorization'].includes(name.trim().toLowerCase())
}

/** Non-minute API overrides are edited in seconds, without rounding. */
export function graceUnit(original: StatusComponentAdmin | null): 1 | 60 {
  return original?.graceSeconds && !original.automaticGrace && original.graceSeconds % 60 ? 1 : 60
}

function validIpAddress(value: string): boolean {
  if (value.length > 64) return false
  if (IPV4_LITERAL.test(value)) {
    return value.split('.').every((part) => String(Number(part)) === part && Number(part) <= 255)
  }
  const address = value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1) : value
  if (!address.includes(':') || !/^[0-9a-f:.]+$/i.test(address)) return false
  try {
    return new URL('https://[' + address + ']/').hostname.length > 2
  } catch {
    return false
  }
}

/** Test now validates only the check. Saving also validates the remaining settings. */
export function validateProbe(
  values: MonitorFormValues,
  original: StatusComponentAdmin | null = null
): MonitorFormError[] {
  const errors: MonitorFormError[] = []
  if (values.type === 'port' || values.type === 'dns') {
    const host = values.host.trim()
    if (!host) errors.push({ field: 'host', code: 'required' })
    else if (
      values.type === 'dns' &&
      (!HOST_NAME.test(host) || IPV4_LITERAL.test(host.replace(/\.$/, '')) || host.length > 253)
    )
      errors.push({ field: 'host', code: 'domain' })
    else if (!looksLikeHost(host)) errors.push({ field: 'host', code: 'invalid' })
  }
  if (values.type === 'port' && parsePort(values.port) === null) {
    errors.push({ field: 'port', code: 'invalid' })
  }
  if (values.type === 'dns') {
    const resolver = values.resolver.trim()
    if (resolver && !validIpAddress(resolver)) errors.push({ field: 'resolver', code: 'invalid' })
    if (values.answerMode !== 'any' && !values.answerValue.trim()) {
      errors.push({ field: 'answerValue', code: 'required' })
    }
  }
  if (isHttpCheck(values.type)) {
    const url = values.url.trim()
    if (!url) errors.push({ field: 'url', code: 'required' })
    else if (!httpTarget(url)) errors.push({ field: 'url', code: 'invalid' })
    if (
      values.type === 'keyword' &&
      !values.keywordText.trim() &&
      values.keywordText !== original?.checkConfig?.keyword?.text
    ) {
      errors.push({ field: 'keywordText', code: 'required' })
    }
    const codes = parseExpectedStatus(values.expectedStatus)
    if (!codes?.length || codes.length > 20) {
      errors.push({ field: 'expectedStatus', code: 'invalid' })
    }
    const timeout = values.timeoutSeconds
    if (
      !Number.isFinite(timeout) ||
      timeout < 1 ||
      timeout > 30 ||
      Math.abs(Math.round(timeout * 1000) - timeout * 1000) > 1e-6
    ) {
      errors.push({ field: 'timeoutSeconds', code: 'range', min: 1, max: 30 })
    }
    const headers = [...values.headers, ...values.secretHeaders]
    if (
      headers.some((h) => !isProbeHeaderName(h.name.trim()) || hasBadHeaderValue(h.value)) ||
      values.headers.some((h) => isCredentialHeader(h.name))
    ) {
      errors.push({ field: 'headers', code: 'invalid' })
    }
    const moved = needsNewSecrets(values, original)
    for (const header of values.secretHeaders) {
      if ((!header.stored || moved) && !header.value && header.name.trim()) {
        errors.push({ field: 'secretHeaders', code: 'value_required', name: header.name })
      }
    }
  }
  return errors
}

export function validateMonitorForm(
  values: MonitorFormValues,
  floorSeconds: number,
  original: StatusComponentAdmin | null = null
): MonitorFormError[] {
  const errors: MonitorFormError[] = []
  if (!values.name.trim()) errors.push({ field: 'name', code: 'required' })
  errors.push(...validateProbe(values, original))
  if (
    values.type === 'heartbeat' &&
    values.graceSeconds !== null &&
    (!Number.isInteger(values.graceSeconds) ||
      values.graceSeconds < 60 ||
      values.graceSeconds > 86400)
  ) {
    const unit = graceUnit(original)
    errors.push({ field: 'graceSeconds', code: 'range', min: 60 / unit, max: 86400 / unit })
  }
  if (values.type === 'inbound') {
    errors.push(...validateInbound(values.inbound))
    const minutes = values.inbound.staleMinutes
    if (
      values.visibility !== 'hidden' &&
      (!Number.isInteger(minutes) ||
        minutes < MIN_INBOUND_STALE_MINUTES ||
        minutes > MAX_INBOUND_STALE_MINUTES)
    ) {
      errors.push({
        field: 'inboundStale',
        code: 'range',
        min: MIN_INBOUND_STALE_MINUTES,
        max: MAX_INBOUND_STALE_MINUTES,
      })
    }
  }
  if (escalationShown(values)) {
    const minimum = minimumReviewMinutes(values, floorSeconds)
    const unchanged =
      original?.checkType === values.type &&
      original.intervalSeconds === values.intervalSeconds &&
      original.escalationMinutes === values.escalationMinutes &&
      original.visibility !== 'hidden' &&
      original.publishMode === 'confirm_first'
    if (
      !Number.isInteger(values.escalationMinutes) ||
      values.escalationMinutes < 1 ||
      values.escalationMinutes > 2880
    ) {
      errors.push({ field: 'escalationMinutes', code: 'range', min: minimum, max: 2880 })
    } else if (!unchanged && values.escalationMinutes < minimum) {
      errors.push({ field: 'escalationMinutes', code: 'too_short', minimum })
    }
  }
  if (values.visibility === 'segments' && values.segmentIds.length === 0) {
    errors.push({ field: 'segmentIds', code: 'required' })
  }
  if (values.type !== 'manual') {
    for (const field of ['downAlerts', 'upAlerts'] as const) {
      if (values[field].mode === 'chosen' && values[field].ids.length === 0) {
        errors.push({ field, code: 'required' })
      }
    }
  }
  return errors
}

export function validateInboundFields(inbound: InboundFormValues): MonitorFormError[] {
  const errors: MonitorFormError[] = []
  if (!parsePath(inbound.statePath)) errors.push({ field: 'inboundStatePath', code: 'required' })
  if (inbound.messagePath.trim() && !parsePath(inbound.messagePath))
    errors.push({ field: 'inboundMessagePath', code: 'invalid' })
  if (inbound.alertIdPath.trim() && !parsePath(inbound.alertIdPath))
    errors.push({ field: 'inboundAlertIdPath', code: 'invalid' })
  const { downValues: down, upValues: up } = inboundMappingFromForm(inbound)
  if (down.length === 0 || up.length === 0) {
    errors.push({ field: 'inboundValues', code: 'required' })
  } else if (
    !inboundAlertMappingSchema.shape.downValues.safeParse(down).success ||
    !inboundAlertMappingSchema.shape.upValues.safeParse(up).success
  ) {
    errors.push({ field: 'inboundValues', code: 'limit' })
  } else if (up.some((v) => down.some((d) => d.toLowerCase() === v.toLowerCase()))) {
    errors.push({ field: 'inboundValues', code: 'overlap' })
  }
  return errors
}

function validateInbound(inbound: InboundFormValues): MonitorFormError[] {
  const errors = validateInboundFields(inbound)
  if (inbound.signed) {
    if (!isHttpHeaderName(inbound.signatureHeader.trim())) {
      errors.push({ field: 'inboundSignatureHeader', code: 'required' })
    }
    if (
      inbound.timestamped &&
      (!isHttpHeaderName(inbound.timestampHeader.trim()) ||
        inbound.timestampHeader.trim().toLowerCase() ===
          inbound.signatureHeader.trim().toLowerCase())
    ) {
      errors.push({ field: 'inboundTimestampHeader', code: 'invalid' })
    }
    const secret = inbound.signingSecret
    if (!secret && !inbound.hasStoredSecret) {
      errors.push({ field: 'inboundSecret', code: 'required' })
    } else if (secret && secret.length < MIN_SIGNING_SECRET_LENGTH) {
      errors.push({ field: 'inboundSecret', code: 'too_short' })
    }
  }
  return errors
}

type StoredCheck = NonNullable<StatusComponentAdmin['checkConfig']>

/** A Port or DNS check as the form describes it, over the stored one. */
function hostCheckFromForm(values: MonitorFormValues, stored: StoredCheck | null) {
  const timeoutMs = stored?.timeoutMs
  const warn = values.certWarn
    ? stored?.certExpiryWarnDays && stored.certExpiryWarnDays.length > 0
      ? stored.certExpiryWarnDays
      : DEFAULT_CERT_WARN_DAYS
    : null
  const check: Record<string, unknown> =
    values.type === 'port'
      ? {
          host: values.host.trim(),
          port: parsePort(values.port) ?? 0,
          tls: values.tls || undefined,
          certExpiryWarnDays: values.tls ? warn : undefined,
          timeoutMs,
        }
      : {
          host: values.host.trim(),
          recordType: values.recordType,
          resolver: values.resolver.trim() || undefined,
          expectedAnswer:
            values.answerMode !== 'any'
              ? { mode: values.answerMode, value: values.answerValue.trim() }
              : undefined,
          timeoutMs,
        }
  for (const key of Object.keys(check)) if (check[key] === undefined) delete check[key]
  return check as NonNullable<MonitorSettingsInput['check']>
}

/** The check the form describes, over the stored one so fields it does not show are kept. */
function checkFromForm(values: MonitorFormValues, stored: StoredCheck | null) {
  if (!isHttpCheck(values.type)) return hostCheckFromForm(values, stored)
  const { secretHeaderNames: _names, ...kept } = stored ?? ({} as Partial<StoredCheck>)
  const expected = parseExpectedStatus(values.expectedStatus) ?? []
  const headers = values.headers
    .filter((h) => h.name.trim())
    .map((h) => ({ ...h, name: h.name.trim() }))
  // The prober matches literal text, including spaces around a word.
  const keyword =
    values.type === 'keyword'
      ? { ...kept.keyword, text: values.keywordText, mode: values.keywordMode }
      : undefined
  // A default the stored check leaves unset stays unset, so an untouched form changes nothing.
  const unlessDefault = <T>(key: keyof StoredCheck, value: T, isDefault: boolean) =>
    kept[key as keyof typeof kept] === undefined && isDefault ? undefined : value
  const check: Record<string, unknown> = {
    ...kept,
    url: values.url.trim(),
    method: unlessDefault('method', values.method, values.method === 'GET'),
    expectedStatus:
      values.expectedStatus === expectedStatusText(kept.expectedStatus)
        ? kept.expectedStatus
        : expected,
    timeoutMs: unlessDefault(
      'timeoutMs',
      Math.round(values.timeoutSeconds * 1000),
      values.timeoutSeconds === DEFAULT_TIMEOUT_SECONDS
    ),
    headers: headers.length || kept.headers ? headers : undefined,
    keyword,
    certExpiryWarnDays: values.certWarn
      ? kept.certExpiryWarnDays && kept.certExpiryWarnDays.length > 0
        ? kept.certExpiryWarnDays
        : DEFAULT_CERT_WARN_DAYS
      : undefined,
  }
  for (const key of Object.keys(check)) if (check[key] === undefined) delete check[key]
  return check as NonNullable<MonitorSettingsInput['check']>
}

export function sameJson(a: unknown, b: unknown): boolean {
  const norm = (v: unknown) =>
    JSON.stringify(v, (_k, x) =>
      x && typeof x === 'object' && !Array.isArray(x)
        ? Object.fromEntries(Object.entries(x).sort(([p], [q]) => p.localeCompare(q)))
        : x
    )
  return norm(a) === norm(b)
}

export interface MonitorSavePayload {
  name: string
  description: string | null
  groupId: string | null
  showUptime: boolean
  segmentIds: string[]
  monitor: MonitorSettingsInput
}

/**
 * An edit is relative to the snapshot the editor opened with. Omit unchanged
 * settings so a rename cannot undo another teammate's restriction, posting
 * policy or change of check type. Visibility and segments are one choice.
 */
export function monitorEdits(payload: MonitorSavePayload, original: StatusComponentAdmin) {
  const { name, description, groupId, showUptime, segmentIds } = payload
  const monitor = { ...payload.monitor }
  const sameAudience =
    monitor.visibility === original.visibility && sameJson(segmentIds, original.segmentIds)
  if (sameAudience) delete monitor.visibility
  if (monitor.checkType === original.checkType) delete monitor.checkType
  if (monitor.publicName === original.publicName) delete monitor.publicName
  if (monitor.downStatus === original.downStatus) delete monitor.downStatus
  if (monitor.publishMode === original.publishMode) delete monitor.publishMode
  return {
    id: original.id,
    ...(name !== original.name && { name }),
    ...(description !== original.description && { description }),
    ...(groupId !== original.groupId && { groupId }),
    ...(showUptime !== original.showUptime && { showUptime }),
    ...(!sameAudience && { segmentIds }),
    monitor,
  }
}

/**
 * The save for a new monitor, or an edit of `original`. An escalation window
 * the form does not show is raised to the server's minimum, so a setting the
 * person cannot see never refuses the save.
 */
export function toSavePayload(
  values: MonitorFormValues,
  original: StatusComponentAdmin | null,
  floorSeconds: number,
  /** Whether the form offered Checked from; the locations are sent only then. */
  options: { locations?: boolean } = {}
): MonitorSavePayload {
  const monitor: MonitorSettingsInput = {
    checkType: values.type,
    visibility: values.visibility,
    publicName: values.publicName.trim() || null,
  }
  // An edit sends the interval, escalation and grace only when they change:
  // the server checks them against the plan only when sent, so a stored
  // interval under a floor that rose since never refuses an unrelated save.
  const same = original !== null && original.checkType === values.type ? original : null
  if (values.type !== 'manual') {
    // An Inbound alert monitor is checked by its alerts: it has no interval.
    if (values.type !== 'inbound' && (!same || values.intervalSeconds !== same.intervalSeconds)) {
      monitor.intervalSeconds = values.intervalSeconds
    }
    monitor.downStatus = values.downStatus
    monitor.publishMode = values.publishMode
    const minimum = minimumReviewMinutes(values, floorSeconds)
    const escalation =
      escalationShown(values) ||
      (same &&
        monitor.intervalSeconds === undefined &&
        same.escalationMinutes === values.escalationMinutes)
        ? values.escalationMinutes
        : Math.max(
            minimum,
            Number.isInteger(values.escalationMinutes) && values.escalationMinutes <= 2880
              ? values.escalationMinutes
              : (same?.escalationMinutes ?? 10)
          )
    if (!same || monitor.intervalSeconds !== undefined || escalation !== same.escalationMinutes) {
      monitor.escalationMinutes = escalation
    }
    // Sent only when it differs from what is stored (null, the default, on create).
    if (
      !sameRecipients(values.downAlerts, alertRecipientsFromStored(original?.downAlertRecipients))
    ) {
      monitor.downAlertRecipients = alertRecipientsToStored(values.downAlerts)
    }
    if (!sameRecipients(values.upAlerts, alertRecipientsFromStored(original?.upAlertRecipients))) {
      monitor.upAlertRecipients = alertRecipientsToStored(values.upAlerts)
    }
  }
  // Only a probed check measures a response time to chart.
  const showResponseTime = isProbed(values.type) && values.showResponseTime
  if (showResponseTime !== (original?.showResponseTime ?? false)) {
    monitor.showResponseTime = showResponseTime
  }
  if (isProbed(values.type)) {
    const stored = original?.checkConfig ?? null
    const check = checkFromForm(values, stored)
    const { secretHeaderNames: _names, ...storedCheck } = stored ?? ({} as Partial<StoredCheck>)
    const typeChanged = original !== null && original.checkType !== values.type
    if (!original || typeChanged || !sameJson(check, storedCheck)) monitor.check = check
    if (isHttpCheck(values.type) && (values.secretHeadersTouched || !original)) {
      const secrets = values.secretHeaders
        .filter((h) => h.name.trim())
        .map((h) => (h.value ? { name: h.name.trim(), value: h.value } : { name: h.name.trim() }))
      if (original || secrets.length > 0) monitor.secretHeaders = secrets
    }
    if (options.locations) {
      if (!sameJson(values.checkSources, original?.checkSources ?? null)) {
        monitor.checkSources = values.checkSources
      }
      if (values.downQuorum !== (original?.downQuorum ?? null)) {
        monitor.downQuorum = values.downQuorum
      }
    }
  }
  if (values.type === 'inbound') {
    const mapping = inboundMappingFromForm(values.inbound)
    if (
      values.visibility === 'hidden' &&
      (!Number.isInteger(values.inbound.staleMinutes) ||
        values.inbound.staleMinutes < MIN_INBOUND_STALE_MINUTES ||
        values.inbound.staleMinutes > MAX_INBOUND_STALE_MINUTES)
    ) {
      mapping.staleMinutes = same?.inboundAlert?.staleMinutes ?? DEFAULT_INBOUND_STALE_MINUTES
    }
    const { hasSigningSecret: _stored, ...storedMapping } = same?.inboundAlert ?? {}
    if (!same || !sameJson(mapping, storedMapping)) monitor.inbound = mapping
    if (values.inbound.signed && values.inbound.signingSecret) {
      monitor.signingSecret = values.inbound.signingSecret
    }
  }
  if (values.type === 'heartbeat') {
    const stored = same?.automaticGrace ? null : same?.graceSeconds
    if (!same || values.graceSeconds !== stored) {
      monitor.graceSeconds = values.graceSeconds
    }
  }
  return {
    name: values.name.trim(),
    description: values.description.trim() || null,
    groupId: values.groupId,
    showUptime: values.showUptime,
    segmentIds: values.visibility === 'everyone' ? [] : values.segmentIds,
    monitor,
  }
}
