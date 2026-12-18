/**
 * Test now: run one probe inline for the monitor form and return the result
 * for display. Writes nothing. It runs any checked type the prober runs:
 * HTTP(S) and Keyword, Port and DNS.
 *
 * Metered per workspace and per principal, each at 10 a minute and 100 a day,
 * so the form cannot be used to point this server at a target in a loop.
 * The counter store failing refuses the test rather than letting it run
 * unmetered: a refused test costs nothing, an unmetered one is a load source.
 *
 * On the edit form of a saved HTTP(S) or Keyword monitor, the monitor's
 * stored secret headers are sent too (marked secret), when the URL is still on the same site, so a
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
import type { MonitorTestInput } from '@/lib/shared/status-monitor-probe'
import type { ProbeRequest, ProbeResult } from './probe-client'
import { runMonitorProbe, type MonitorProbe } from './probe-monitor'

const LIMITS = [
  { name: 'minute', windowSeconds: 60, max: 10 },
  { name: 'day', windowSeconds: 86_400, max: 100 },
] as const

export type TestNowResponse =
  | { ok: true; result: ProbeResult }
  | { ok: false; code: 'NOT_AVAILABLE' }
  | { ok: false; code: 'RATE_LIMITED'; retryAfterSeconds: number }

export async function runTestNow(
  input: MonitorTestInput,
  principalId: string,
  monitorId?: StatusComponentId,
  retainedSecretHeaders?: string[]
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

  return {
    ok: true,
    result: await runMonitorProbe(await probeFor(input, monitorId, retainedSecretHeaders)),
  }
}

async function probeFor(
  input: MonitorTestInput,
  monitorId: StatusComponentId | undefined,
  retainedSecretHeaders: string[] | undefined
): Promise<MonitorProbe> {
  switch (input.type) {
    case 'port': {
      const { type: _type, ...request } = input
      return { type: 'port', request }
    }
    case 'dns': {
      const { type: _type, ...request } = input
      return { type: 'dns', request }
    }
    default: {
      const { type: _type, ...request } = input
      return {
        type: 'http',
        request: await withStoredSecrets(request, monitorId, retainedSecretHeaders),
      }
    }
  }
}

async function withStoredSecrets(
  request: ProbeRequest,
  monitorId: StatusComponentId | undefined,
  retainedSecretHeaders: string[] | undefined
): Promise<ProbeRequest> {
  if (!monitorId) return request
  const sent = new Set((request.headers ?? []).map((h) => h.name.toLowerCase()))
  // A draft can only narrow the set returned by the same-origin lookup.
  const retained =
    retainedSecretHeaders && new Set(retainedSecretHeaders.map((name) => name.toLowerCase()))
  const stored = (await findStatusMonitorSecrets(monitorId, request.url))
    .filter((h) => !retained || retained.has(h.name.toLowerCase()))
    .filter((h) => !sent.has(h.name.toLowerCase()))
    .map((h) => ({ ...h, secret: true }))
  return { ...request, headers: [...(request.headers ?? []), ...stored] }
}
