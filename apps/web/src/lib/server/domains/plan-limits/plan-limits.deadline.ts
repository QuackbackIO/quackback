/**
 * When does a workspace next have plan limits work that a clock creates?
 *
 * Plan limits detection and its emails ride the hourly `usage-report` slot
 * (`usage-report-queue.ts`), which a parked workspace does not run. Three
 * moments need that slot whether or not anyone visits:
 *
 * - the projection's term lapsing (`planLimitsExpireAt`), which can start a grace;
 * - the reminder email, {@link PLAN_LIMITS_REMINDER_LEAD_MS} before the grace ends;
 * - the enforced email, when the grace ends.
 *
 * Registered as the `usage-report` queue's deadline (`jobs/deadlines.ts`), so
 * the worker wakes a parked workspace for each of them. The queue has no cron
 * gate, so this only adds wakes: an awake workspace's hourly slot is unchanged.
 *
 * A moment stays due until its email is recorded as sent, or for
 * {@link PLAN_LIMITS_WAKE_WINDOW_MS} after it, whichever is first. The window
 * covers the wait for the next hourly slot (the loop adopts the slot it starts
 * in rather than running it), with room for a retry. It is also the bound: an
 * email that can never complete (no email configured, nobody to send to) keeps
 * a workspace awake for the window, never for ever. A lapse has no record that
 * detection ran after it, so it is bounded by the window alone.
 *
 * A grace the workspace has since fixed keeps its state (so going back over
 * the same limits finds the grace spent), and its reminder and end moments
 * still wake it, briefly and to no effect. Telling a fixed grace apart needs
 * the usage counts, which is the evaluation this check exists to avoid.
 */
import { db, settings } from '@/lib/server/db'
import { parseBillingProjection } from '@/lib/server/domains/settings/cloud/billing-projection'
import { parsePlanLimitsState, PLAN_LIMITS_REMINDER_LEAD_MS } from './plan-limits.rules'

export const PLAN_LIMITS_WAKE_WINDOW_MS = 2 * 60 * 60_000

export interface PlanLimitsClockInputs {
  /** `settings.plan_limits_state`, raw. */
  planLimitsState: unknown
  /** `settings.cloud`, raw: its projection carries the term's expiry. */
  cloud: { projection?: unknown } | null
}

/** The earliest plan limits moment still due at `now`, or null when none is. */
export function nextPlanLimitsWorkAt(inputs: PlanLimitsClockInputs, now: Date): Date | null {
  const due: number[] = []
  const consider = (at: number, done: boolean) => {
    if (!done && Number.isFinite(at) && now.getTime() < at + PLAN_LIMITS_WAKE_WINDOW_MS)
      due.push(at)
  }

  const expireAt = parseBillingProjection(inputs.cloud?.projection)?.planLimitsExpireAt
  if (expireAt) consider(Date.parse(expireAt), false)

  const state = parsePlanLimitsState(inputs.planLimitsState)
  if (state) {
    const sent = new Set(state.emailsSent ?? [])
    const graceEnd = Date.parse(state.graceEndsAt)
    // The start email goes out with detection; this catches one that did not finish.
    consider(Date.parse(state.since), sent.has('start'))
    consider(graceEnd - PLAN_LIMITS_REMINDER_LEAD_MS, sent.has('reminder') || sent.has('enforced'))
    consider(graceEnd, sent.has('enforced'))
  }

  return due.length > 0 ? new Date(Math.min(...due)) : null
}

/** {@link nextPlanLimitsWorkAt} for the workspace in scope, read from the database. */
export async function readNextPlanLimitsWorkAt(now = new Date()): Promise<Date | null> {
  const [row] = await db
    .select({ planLimitsState: settings.planLimitsState, cloud: settings.cloud })
    .from(settings)
    .limit(1)
  if (!row) return null
  return nextPlanLimitsWorkAt({ planLimitsState: row.planLimitsState, cloud: row.cloud }, now)
}
