import { TierLimitError } from '../../errors/tier-limit-error'
import { getAiBudgetStatus } from '../ai/ai-budget'
import { aiAllowance, type AiCreditsState } from '@/lib/shared/billing/ai-credits'
import type { Database, Transaction } from '@/lib/server/db'
import { componentReadFilter } from '@/lib/server/policy/status'
import { getTierLimits } from './tier-limits.service'
import type { TierFeatureFlags } from './tier-limits.types'
import {
  checkedMonitorsAllowed,
  monitorIntervalWithinPlan,
  statusMonitorLimitError,
} from './status-monitor-limits'
import {
  and,
  channelAccounts,
  db,
  emailSendingDomains,
  eq,
  isNull,
  sql,
  statusComponents,
} from '@/lib/server/db'

interface EnforceCountLimitArgs {
  /** Null = unlimited. */
  limit: number | null
  /** Lazy — only called when limit is set, so unlimited workspaces pay nothing. */
  currentCount: () => Promise<number>
  /** Matches the TierLimits key (e.g. 'maxBoards'). */
  name: string
  /** User-facing word in the message (e.g. 'boards'). */
  friendly: string
}

export async function enforceCountLimit(args: EnforceCountLimitArgs): Promise<void> {
  if (args.limit === null) return
  const current = await args.currentCount()
  if (current < args.limit) return

  throw new TierLimitError({
    limit: args.name,
    current,
    max: args.limit,
    message: `You've reached your plan's ${args.friendly} limit (${args.limit}). Upgrade to add more.`,
  })
}

interface EnforceFeatureGateArgs {
  enabled: boolean
  feature: keyof TierFeatureFlags
  friendly: string
}

export function enforceFeatureGate(args: EnforceFeatureGateArgs): void {
  if (args.enabled) return
  throw new TierLimitError({
    limit: `features.${args.feature}`,
    message: `${args.friendly} is not available on your plan. Upgrade to enable it.`,
  })
}

/**
 * Combined helper: read tier limits and refuse if the feature is off.
 * Replaces the 4-line `getTierLimits + enforceFeatureGate` pattern at
 * each call site.
 */
export async function assertTierFeature(
  feature: keyof TierFeatureFlags,
  friendly: string,
  executor?: Database | Transaction
): Promise<void> {
  const limits = await getTierLimits(undefined, executor)
  enforceFeatureGate({ enabled: limits.features[feature], feature, friendly })
}

/**
 * Refuses to create another status component once the active (non-deleted)
 * count would meet the plan's `maxStatusComponents` limit. Unlimited by
 * default (no tier-limits row, or an explicit null) — matches every other
 * count limit's OSS default. Call this from every status-component create
 * path: the public REST API's `POST /api/v1/status/components` handler, and
 * the admin server-fn create action.
 */
export async function enforceStatusComponentLimit(): Promise<void> {
  const limits = await getTierLimits()
  await enforceCountLimit({
    limit: limits.maxStatusComponents,
    name: 'maxStatusComponents',
    friendly: 'status components',
    currentCount: async () => {
      const [row] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(statusComponents)
        .where(componentReadFilter('public'))
      return row?.count ?? 0
    },
  })
}

/**
 * Refuses to add another checked status monitor when `count` already exist
 * and the plan's `maxStatusMonitors` is reached. The caller counts (checked
 * monitors, hidden ones included) so it can do so under its own lock. Inside
 * a transaction, read the limits first and use `statusMonitorLimitError`.
 */
export async function enforceStatusMonitorLimit(count: number): Promise<void> {
  const error = statusMonitorLimitError(count, await getTierLimits())
  if (error) throw error
}

/** False when the plan has no checked monitors (Free): only manual monitors. */
export async function canUseCheckedMonitors(): Promise<boolean> {
  return checkedMonitorsAllowed(await getTierLimits())
}

/** A monitor interval raised to the plan's floor, never below 30 seconds. */
export async function clampMonitorInterval(seconds: number): Promise<number> {
  return monitorIntervalWithinPlan(seconds, await getTierLimits())
}

/**
 * Refuses to add another sending domain once the plan's `maxSendingDomains`
 * limit is reached.
 *
 * The only count limit here that guards something outside this workspace.
 * Adding a sending domain creates an identity on the mail provider account
 * every workspace shares, and that account has an identity quota — so the
 * failure mode of no ceiling is not one workspace overspending its plan, it is
 * one workspace exhausting a resource the rest depend on.
 *
 * ## The count runs on the caller's executor, on purpose
 *
 * Every other limit here reads and throws, and the window between the read and
 * the create is harmless because the resource being overspent belongs to the
 * workspace overspending it. This one is different, so the caller passes the
 * transaction it is about to insert in and holds a lock across both — see
 * `createSendingDomain`, which is the only caller and the only insert path. The
 * limit is passed in for the same reason: reading it inside the transaction
 * would put a settings query inside a lock that nothing else needs to wait on.
 *
 * ## Why the default is still unlimited
 *
 * A self-hoster runs the whole provider account and every identity on it is
 * theirs; a ceiling there would be a number invented to constrain someone with
 * nobody to take the resource from. On a fleet the ceiling is not optional and
 * it is not a default: the control plane writes a `maxSendingDomains` into every
 * tenant's tier limits, and a tenant whose limits were never written can add
 * domains without one. That is the same posture as every other limit in this
 * file — the mechanism is shared and the values are the deployment's — and it
 * is why the fleet's provisioning path must write the value rather than rely on
 * anything here.
 */
export async function enforceSendingDomainLimit(
  limit: number | null,
  exec: Pick<typeof db, 'select'>
): Promise<void> {
  await enforceCountLimit({
    limit,
    name: 'maxSendingDomains',
    friendly: 'sending domains',
    currentCount: async () => {
      const [row] = await exec
        .select({ count: sql<number>`count(*)::int` })
        .from(emailSendingDomains)
      return row?.count ?? 0
    },
  })
}

/**
 * Refuses to create another inbound email route once the plan's
 * `maxInboundEmailAddresses` limit is reached. Takes a transaction-scoped lock
 * first, so the count and the insert the caller makes next in the same
 * transaction cannot interleave with a concurrent creation.
 */
export async function enforceInboundEmailAddressLimit(
  limit: number | null,
  exec: Pick<typeof db, 'select' | 'execute'>
): Promise<void> {
  await exec.execute(sql`SELECT pg_advisory_xact_lock(hashtext('quackback:inbound_route_slot'))`)
  await enforceCountLimit({
    limit,
    name: 'maxInboundEmailAddresses',
    friendly: 'inbound email addresses',
    currentCount: async () => {
      const [row] = await exec
        .select({ count: sql<number>`count(*)::int` })
        .from(channelAccounts)
        .where(
          and(
            eq(channelAccounts.role, 'inbound'),
            eq(channelAccounts.channel, 'email'),
            isNull(channelAccounts.deletedAt)
          )
        )
      return row?.count ?? 0
    },
  })
}

/**
 * Pre-call gate for any LLM-driven AI service. Refuses when the workspace
 * has used up its token allowance for the current window (the calendar
 * month, or the whole trial while one is running; see `ai-budget.ts`).
 * Token usage is recorded after each call by withUsageLogging, so this is a
 * "you're already at/over" check: small overruns are possible if many calls
 * fire concurrently.
 *
 * 0 budget blocks AI entirely. Null = unlimited (the OSS default).
 */
export async function enforceAiTokenBudget(): Promise<void> {
  const status = await getAiBudgetStatus()
  if (status.cap === null || !status.exhausted) return
  const period = status.window.kind === 'trial' ? 'this trial' : 'this month'
  throw new TierLimitError({
    limit: 'aiTokensPerMonth',
    current: status.used,
    max: status.cap,
    message:
      status.cap === 0
        ? 'AI features are not included on your plan. Upgrade to enable them.'
        : `AI usage for ${period} is used up. Upgrade your plan for more.`,
  })
}

/**
 * Whether AI can run in the current allowance window (the calendar month, or
 * the whole trial while one runs): no cap, under the cap, none on the plan, or
 * used up, and when a month's used-up allowance comes back.
 */
export async function aiAllowanceNow(): Promise<{
  credits: AiCreditsState
  resetsAt: string | null
  trial: boolean
}> {
  const status = await getAiBudgetStatus()
  return aiAllowance(status.cap, status.used, status.window)
}

/** True when {@link enforceAiTokenBudget} would not throw. */
export async function aiBudgetAvailable(): Promise<boolean> {
  const status = await getAiBudgetStatus()
  return !status.exhausted
}

/** True when {@link enforceEmailBudget} would not throw. */
export async function emailBudgetAvailable(): Promise<boolean> {
  try {
    await enforceEmailBudget()
    return true
  } catch (err) {
    const { TierLimitError } = await import('@/lib/server/errors/tier-limit-error')
    if (err instanceof TierLimitError) return false
    throw err
  }
}

/**
 * Pre-compose gate for broadcast mail (changelog and status-page sends), the
 * only classes that draw on the monthly allowance. Sign-in, security,
 * invitation and inbox mail never call this. Null = unlimited.
 */
export async function enforceEmailBudget(): Promise<void> {
  const limits = await getTierLimits()
  if (limits.emailsPerMonth === null) return
  const { emailsSentThisMonth } = await import('@/lib/server/email/email-budget')
  const used = await emailsSentThisMonth()
  if (used < limits.emailsPerMonth) return
  throw new TierLimitError({
    limit: 'emailsPerMonth',
    current: used,
    max: limits.emailsPerMonth,
    message:
      limits.emailsPerMonth === 0
        ? 'Outbound email is not included on your plan. Upgrade to enable it.'
        : 'Email sending for this month is used up. Upgrade your plan for more.',
  })
}
