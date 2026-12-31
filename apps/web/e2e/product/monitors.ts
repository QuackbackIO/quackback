/**
 * Helpers for the uptime monitor journeys (e2e/tests/status/monitors-*.spec.ts).
 *
 * A monitor here is a real checked monitor: the prober in the test server
 * checks it against the monitor fake target (support/monitor-target-client.ts)
 * every couple of seconds (`E2E_MONITOR_INTERVAL_FLOOR_SECONDS` in
 * support.env). Each test checks its own key on the target, so flipping its
 * answer moves only its own monitor.
 *
 * Posting time and Snooze are not waited for: `runEscalation` runs the
 * escalation sweep for one downtime as of a later time, through the e2e sweep
 * runner. The unattended post guard still probes the target for real.
 *
 *   const m = await createMonitor(admin, marker)
 *   await waitForState(admin, m.id, 'up')
 *   await monitorTarget.script(m.key, { status: 503 })
 *   const downtime = await waitForOpenDowntime(m.id)
 *   await runEscalation(request, downtime.id, downtime.postAt)
 */
import { expect, type APIRequestContext, type Page } from '@playwright/test'
import { fromUuid, toUuid } from '@quackback/ids'
import { pollFor, supportDb } from '../support/db'
import { monitorTarget, targetKey } from '../support/monitor-target-client'
import { callServerFn } from '../support/server-fns'
import { runSweep } from '../support/sweeps'
import { must, type Service } from './status'

export type MonitorState = 'up' | 'down' | 'paused' | 'pending'

export interface MonitorInput {
  checkType?: 'http' | 'keyword' | 'heartbeat' | 'port' | 'dns'
  /** A Port or DNS monitor's check, sent as it is (the target options are for HTTP). */
  check?: Record<string, unknown>
  /** Friendly name; default `<marker> Checkout API health`. */
  name?: string
  /** Name on the status page; default `<marker> Checkout API`. */
  publicName?: string | null
  publishMode?: 'confirm_first' | 'post_automatically'
  visibility?: 'everyone' | 'segments' | 'hidden'
  intervalSeconds?: number
  /** Target options: https, a host name under the target, or a URL of its own. */
  https?: boolean
  host?: string
  url?: string
  keyword?: { text: string; mode: 'present' | 'absent' }
  certExpiryWarnDays?: number[] | null
  timeoutMs?: number
  downAlertRecipients?: string[] | null
  upAlertRecipients?: string[] | null
  /** The group it is in; none by default. */
  groupId?: string
}

export interface Monitor extends Service {
  /** The monitor's key on the fake target. */
  key: string
  friendlyName: string
  publicName: string | null
  url: string
}

/** Monitors this worker made, deleted by `deleteMadeMonitors`. */
const made = new Set<string>()

const componentUuid = (id: string) => toUuid(id as `status_component_${string}`)

/** A checked monitor on its own key of the fake target, checked every 2 seconds. */
export async function createMonitor(
  api: APIRequestContext,
  marker: string,
  input: MonitorInput = {}
): Promise<Monitor> {
  const key = targetKey(`${marker}${input.host ? `-${input.host}` : ''}`)
  const url = input.url ?? monitorTarget.url(key, { https: input.https, host: input.host })
  const friendlyName = input.name ?? `${marker} Checkout API health`
  const publicName = input.publicName === undefined ? `${marker} Checkout API` : input.publicName
  const checkType = input.checkType ?? (input.keyword ? 'keyword' : 'http')
  const service = await must<Service>(api, 'createStatusComponentFn', {
    name: friendlyName,
    ...(input.groupId ? { groupId: input.groupId } : {}),
    monitor: {
      checkType,
      ...(checkType === 'heartbeat'
        ? {}
        : input.check
          ? { check: { timeoutMs: input.timeoutMs ?? 2_000, ...input.check } }
          : {
              check: {
                url,
                timeoutMs: input.timeoutMs ?? 2_000,
                ...(input.keyword ? { keyword: input.keyword } : {}),
                ...(input.certExpiryWarnDays !== undefined
                  ? { certExpiryWarnDays: input.certExpiryWarnDays }
                  : {}),
              },
            }),
      intervalSeconds: input.intervalSeconds ?? 2,
      publicName,
      publishMode: input.publishMode ?? 'confirm_first',
      visibility: input.visibility ?? 'everyone',
      ...(input.downAlertRecipients !== undefined
        ? { downAlertRecipients: input.downAlertRecipients }
        : {}),
      ...(input.upAlertRecipients !== undefined
        ? { upAlertRecipients: input.upAlertRecipients }
        : {}),
    },
  })
  made.add(service.id)
  return { ...service, key, friendlyName, publicName, url }
}

/** Delete this monitor with the others, for one a test made through the UI. */
export function trackMonitor(id: string): void {
  made.add(id)
}

/**
 * Delete every monitor this worker made, and the incidents they posted, so
 * none stays Down or live on the public page for other specs.
 */
export async function deleteMadeMonitors(api: APIRequestContext): Promise<void> {
  for (const id of made) {
    const posted = await supportDb()<{ incident_id: string }[]>`
      SELECT DISTINCT incident_id FROM status_monitor_downtimes
      WHERE component_id = ${componentUuid(id)} AND incident_id IS NOT NULL`
    for (const row of posted) {
      await callServerFn(api, 'deleteStatusIncidentFn', {
        id: fromUuid('status_incident', row.incident_id),
      })
    }
    await callServerFn(api, 'deleteStatusComponentFn', { id })
    // History includes unposted outages even after a monitor is soft-deleted.
    // Keep this worker's synthetic names out of later incident history checks.
    await supportDb()`DELETE FROM status_monitor_downtimes d USING status_components c
      WHERE c.id = ${componentUuid(id)} AND c.deleted_at IS NOT NULL
        AND d.component_id = c.id AND d.incident_id IS NULL`
    made.delete(id)
  }
}

interface MonitorDetail {
  health: {
    state: MonitorState
    openDowntime: { id: string; state: string; postAt: string | null } | null
    lastCheckedAt: string | null
    lastError: string | null
    uptime24h: number | null
    /** The last 24 hours, oldest first: whether each hour had downtime. */
    hours24h: Array<boolean | null>
  }
}

export async function monitorDetail(api: APIRequestContext, id: string): Promise<MonitorDetail> {
  return must<MonitorDetail>(api, 'getStatusMonitorDetailFn', { id }, { method: 'GET' })
}

/** Wait until the admin shows the monitor in `state`. */
export async function waitForState(
  api: APIRequestContext,
  id: string,
  state: MonitorState,
  timeoutMs = 30_000
): Promise<void> {
  await pollFor(
    `monitor ${id} to read ${state}`,
    async () => ((await monitorDetail(api, id)).health.state === state ? true : null),
    { timeoutMs }
  )
}

export interface OpenDowntime {
  id: string
  postAt: Date | null
  confirmedAt: Date | null
}

/** The monitor's open downtime, once its Down is confirmed. */
export async function waitForOpenDowntime(
  componentId: string,
  timeoutMs = 30_000
): Promise<OpenDowntime> {
  return pollFor(
    `an open downtime on ${componentId}`,
    async () => {
      const [row] = await supportDb()<
        { id: string; post_at: Date | null; confirmed_at: Date | null }[]
      >`SELECT id, post_at, confirmed_at FROM status_monitor_downtimes
        WHERE component_id = ${componentUuid(componentId)} AND ended_at IS NULL
        ORDER BY started_at DESC LIMIT 1`
      return row
        ? {
            id: fromUuid('status_downtime', row.id),
            postAt: row.post_at,
            confirmedAt: row.confirmed_at,
          }
        : null
    },
    { timeoutMs }
  )
}

/** Every downtime the monitor has had, newest first (journeys about storage only). */
export async function downtimesOf(componentId: string) {
  return supportDb()<{ state: string; ended_at: Date | null; incident_id: string | null }[]>`
    SELECT state, ended_at, incident_id FROM status_monitor_downtimes
    WHERE component_id = ${componentUuid(componentId)} ORDER BY started_at DESC`
}

/**
 * Date a posted downtime's incident `minutes` earlier, as if it had been open
 * that long: a Resolved email is held for an unattended incident shorter
 * than five minutes.
 */
export async function backdatePostedIncident(downtimeId: string, minutes: number): Promise<void> {
  await supportDb()`
    UPDATE status_incidents SET started_at = started_at - ${minutes} * interval '1 minute'
    WHERE id = (SELECT incident_id FROM status_monitor_downtimes
                WHERE id = ${toUuid(downtimeId as `status_downtime_${string}`)})`
}

/**
 * Run the escalation sweep for one downtime as of `at` (its post time, a
 * Snooze's end): what the per-minute sweep would do then, without the wait.
 */
export async function runEscalation(
  request: APIRequestContext,
  downtimeId: string,
  at: Date
): Promise<string> {
  const run = await onFreshSocket(() =>
    runSweep(request, 'status-escalation', { asOf: at, scope: downtimeId })
  )
  return String(run.result.outcome)
}

/**
 * Send again once when the server had already closed the kept-alive
 * connection the request went out on (its idle timeout is 10 s, and a
 * journey's request context often sits that long): such a request never
 * reached the app.
 */
async function onFreshSocket<T>(send: () => Promise<T>): Promise<T> {
  try {
    return await send()
  } catch (err) {
    if (!String(err).includes('ECONNRESET')) throw err
    return send()
  }
}

/** Stop or start the test server's prober or its ingest stamps (serial specs only). */
export async function proberControl(
  request: APIRequestContext,
  action: 'prober-stop' | 'prober-start' | 'ingest-stop' | 'ingest-start'
): Promise<void> {
  const res = await onFreshSocket(() => request.post('/api/e2e/prober', { data: { action } }))
  expect(res.status(), `prober ${action}: ${await res.text()}`).toBe(200)
}

/** Open the monitor's page in the admin. */
export async function openMonitor(page: Page, id: string): Promise<void> {
  await page.goto(`/admin/status/monitors/${id}`)
  await page.waitForLoadState('networkidle')
}

/** Subjects of the mail sent to `address` that mention `text`. */
export async function subjectsTo(address: string, text: string): Promise<string[]> {
  const { mailTo } = await import('../support/mailpit')
  return (await mailTo(address)).map((m) => m.Subject).filter((s) => s.includes(text))
}
