/**
 * Test now: run one probe inline for the monitor form and return the result
 * for display. Writes nothing.
 *
 * Metered per workspace and per principal, each at 10 a minute and 100 a day,
 * so the form cannot be used to point this server at a target in a loop.
 * The counter store failing refuses the test rather than letting it run
 * unmetered: a refused test costs nothing, an unmetered one is a load source.
 *
 * On the edit form of a saved monitor, the monitor's stored secret headers
 * are sent too (marked secret), when the URL is still on the same site, so a
 * person can test without entering them again. A header the form sends
 * itself wins over a stored one with the same name.
 *
 * Refusals are returned as values so the form can branch on the code.
 */
import {
  bucketRetryAfter,
  incrementBuckets,
  type RateBucketSpec,
} from '@/lib/server/utils/rate-bucket'
import type { StatusComponentId } from '@quackback/ids'
import { canUseCheckedMonitors } from '@/lib/server/domains/settings/tier-enforce'
import { findStatusMonitorSecrets } from '../status.monitors'
import { probeHttp, type ProbeRequest, type ProbeResult } from './probe-client'

const LIMITS = [
  { name: 'minute', windowSeconds: 60, max: 10 },
  { name: 'day', windowSeconds: 86_400, max: 100 },
] as const

export type TestNowResponse =
  | { ok: true; result: ProbeResult }
  | { ok: false; code: 'NOT_AVAILABLE' }
  | { ok: false; code: 'RATE_LIMITED'; retryAfterSeconds: number }

export async function runTestNow(
  request: ProbeRequest,
  principalId: string,
  monitorId?: StatusComponentId
): Promise<TestNowResponse> {
  if (!(await canUseCheckedMonitors())) return { ok: false, code: 'NOT_AVAILABLE' }

  // Bucket keys are scoped to the workspace by the store, so a constant key
  // is the per-workspace budget.
  const scopes = ['status:monitor-test:workspace', `status:monitor-test:principal:${principalId}`]
  const specs: RateBucketSpec[] = []
  const caps: number[] = []
  for (const key of scopes) {
    for (const limit of LIMITS) {
      // One row per key in the store, so each window needs its own key.
      specs.push({ key: `${key}:${limit.name}`, windowSeconds: limit.windowSeconds })
      caps.push(limit.max)
    }
  }
  const counts = await incrementBuckets(specs)
  const tripped = counts.findIndex((count, i) => count === null || count > caps[i])
  if (tripped !== -1) {
    return {
      ok: false,
      code: 'RATE_LIMITED',
      retryAfterSeconds: await bucketRetryAfter(specs[tripped]),
    }
  }

  return { ok: true, result: await probeHttp(await withStoredSecrets(request, monitorId)) }
}

async function withStoredSecrets(
  request: ProbeRequest,
  monitorId: StatusComponentId | undefined
): Promise<ProbeRequest> {
  if (!monitorId) return request
  const sent = new Set((request.headers ?? []).map((h) => h.name.toLowerCase()))
  const stored = (await findStatusMonitorSecrets(monitorId, request.url))
    .filter((h) => !sent.has(h.name.toLowerCase()))
    .map((h) => ({ ...h, secret: true }))
  return { ...request, headers: [...(request.headers ?? []), ...stored] }
}
