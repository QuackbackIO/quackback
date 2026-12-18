/**
 * Retry schedule for the monitoring index sync
 * (`status-monitor-registry-sync-queue.ts`).
 *
 * Until the update lands, a workspace can be missing from the index and its
 * monitors go unchecked. Early retries come within seconds and minutes, so a
 * registry blip or restart costs at most a few minutes; the tail backs off
 * hourly (1h, 2h, 4h), so a long outage delays the update for about seven
 * hours in all rather than losing it.
 *
 * Kept free of database imports: the job definitions read it synchronously.
 */

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS

/** Base delay before each retry, by failures so far (1-based). */
const BASE_DELAYS_MS = [
  5_000,
  15_000,
  MINUTE_MS,
  5 * MINUTE_MS,
  15 * MINUTE_MS,
  HOUR_MS,
  2 * HOUR_MS,
  4 * HOUR_MS,
] as const

/** ±10%, so workspaces that failed together in one outage do not retry in lockstep. */
const JITTER_FLOOR = 0.9
const JITTER_SPREAD = 0.2

/** Total tries: the first attempt and one retry per base delay. */
export const MONITOR_REGISTRY_SYNC_ATTEMPTS = BASE_DELAYS_MS.length + 1

/** Delay before the next attempt, given the failures so far (1-based). */
export function monitorRegistrySyncRetryDelayMs(
  attemptsMade: number,
  random: () => number = Math.random
): number {
  const index = Math.min(Math.max(attemptsMade, 1), BASE_DELAYS_MS.length) - 1
  return Math.round(BASE_DELAYS_MS[index]! * (JITTER_FLOOR + random() * JITTER_SPREAD))
}
