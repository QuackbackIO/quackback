/**
 * The setup emails: the one "workspace is ready" email when a new workspace's
 * owner first lands, naming the link to share and the next step on their goal
 * path, a nudge on day two if the first real result has not happened, and a
 * last one on day ten, before the launch window closes, naming the step the
 * plan is still waiting on. All are written in the owner's language, go only inside the
 * launch window, never to an established workspace after an upgrade, never to
 * someone who muted email or stopped setup tips, and never twice: the
 * `onboarding_emails` row is claimed before sending.
 */
import { randomUUID } from 'crypto'
import type { PrincipalId } from '@quackback/ids'
import {
  db,
  eq,
  and,
  principal,
  user,
  settings,
  onboardingEmails,
  notificationPreferences,
  unsubscribeTokens,
} from '@/lib/server/db'
import { getSetupState } from '@/lib/shared/db-types'
import { isLaunchWindowOpen, launchWindowFor } from '@/lib/shared/launch-window'
import type { LaunchStatus, LaunchTask } from '@/lib/shared/launch-checklist'
import { launchEmailFocus } from '@/lib/shared/launch-tabs'
import { realEmail } from '@/lib/shared/anonymous-email'
import { isTeamMember } from '@/lib/shared/roles'
import { enqueueJob, type JobSqlExecutor } from '@/lib/server/jobs/job-queue'
import { getBaseUrl } from '@/lib/server/config'
import { logger } from '@/lib/server/logger'
import { ONBOARDING_TIPS_KEY } from '@/lib/shared/onboarding-tips'
import { loadLaunchStatus } from './launch-status'
import { permissionsForLegacyRole } from '@/lib/server/policy/permissions'
import type { Role } from '@/lib/shared/roles'
import { getCloudConfig } from '@/lib/server/domains/settings/cloud/cloud.service'
import { PLAN_CATALOGUE } from '@/lib/server/domains/settings/cloud/cloud.types'
import { sendOnboardingNudgeEmail, sendOnboardingWelcomeEmail } from '@quackback/email'
import type { SupportedLocale } from '@/lib/shared/i18n'
import { emailLocaleOf } from '@/lib/server/email/email-locale'
import { getMainLanguage } from '@/lib/server/domains/settings/settings.service'
import type { OnboardingOutcome } from '@/lib/shared/db-types'
import {
  nudgeEmailCopy,
  readyEmailCopy,
  stalledEmailCopy,
  type EmailStep,
} from './onboarding-email-copy'

const log = logger.child({ component: 'onboarding-emails' })

export const ONBOARDING_EMAIL_QUEUE = 'onboarding-email'
export const NUDGE_DELAY_MS = 48 * 60 * 60 * 1000
/** Day ten: late enough to be stuck, early enough to land inside the 14-day window. */
export const STALLED_DELAY_MS = 10 * 24 * 60 * 60 * 1000

export type OnboardingEmailKind = 'welcome' | 'nudge' | 'stalled'

const ONBOARDING_EMAIL_KINDS: readonly OnboardingEmailKind[] = ['welcome', 'nudge', 'stalled']

export type OnboardingEmailSkip =
  | 'no-workspace'
  | 'outside-launch-window'
  | 'not-a-teammate'
  | 'no-email'
  | 'muted'
  | 'tips-off'
  | 'already-sent'
  | 'first-result-reached'

/**
 * Queue the welcome now, the nudge for day two and the last nudge for day ten;
 * each job decides at run time whether it is still due, language included.
 * Pass the transaction that marks setup handed off as `executor`, so the jobs
 * commit with it or not at all: a stamp without its jobs would never be
 * retried.
 */
export async function scheduleOnboardingEmails(
  ownerPrincipalId: PrincipalId,
  now = new Date(),
  executor?: JobSqlExecutor
): Promise<void> {
  for (const [kind, runAt] of [
    ['welcome', now],
    ['nudge', new Date(now.getTime() + NUDGE_DELAY_MS)],
    ['stalled', new Date(now.getTime() + STALLED_DELAY_MS)],
  ] as const) {
    await enqueueJob({
      queue: ONBOARDING_EMAIL_QUEUE,
      payload: { kind, principalId: ownerPrincipalId },
      dedupeKey: `${ONBOARDING_EMAIL_QUEUE}:${kind}:${ownerPrincipalId}`,
      runAt,
      maxAttempts: 3,
      ...(executor ? { executor } : {}),
    })
  }
}

interface EmailContext {
  to: string
  /** First name, or null when the person has not given one. */
  name: string | null
  /** The language the email is written in. */
  locale: SupportedLocale
  workspaceName: string
  status: LaunchStatus
  /** The goal of the module tab nearest its first customer: its share link and wording. */
  goal: OnboardingOutcome | null
  /** That tab's step the email names, or null once every module has its first customer. */
  nextStep: LaunchTask | null
}

/** Why this email should not go out, or what it needs when it should. */
export async function onboardingEmailContext(
  kind: OnboardingEmailKind,
  principalId: PrincipalId,
  now = new Date()
): Promise<{ ok: true; context: EmailContext } | { ok: false; reason: OnboardingEmailSkip }> {
  const [org] = await db.select().from(settings).limit(1)
  if (!org) return { ok: false, reason: 'no-workspace' }
  const setupState = getSetupState(org.setupState ?? null)
  const window = launchWindowFor({ setupState, workspaceCreatedAt: org.createdAt })
  if (!isLaunchWindowOpen(window, now)) return { ok: false, reason: 'outside-launch-window' }

  const [person] = await db
    .select({
      type: principal.type,
      role: principal.role,
      displayName: principal.displayName,
      email: user.email,
      userName: user.name,
      preferredLanguage: user.preferredLanguage,
      detectedLocale: user.detectedLocale,
    })
    .from(principal)
    .innerJoin(user, eq(user.id, principal.userId))
    .where(eq(principal.id, principalId))
    .limit(1)
  if (!person || person.type !== 'user' || !isTeamMember(person.role)) {
    return { ok: false, reason: 'not-a-teammate' }
  }
  const to = realEmail(person.email)
  if (!to) return { ok: false, reason: 'no-email' }

  const prefs = await db.query.notificationPreferences.findFirst({
    where: eq(notificationPreferences.principalId, principalId),
  })
  if (prefs?.emailMuted) return { ok: false, reason: 'muted' }
  if (prefs?.matrix?.[ONBOARDING_TIPS_KEY]?.email === false)
    return { ok: false, reason: 'tips-off' }

  const [sent] = await db
    .select({ kind: onboardingEmails.kind })
    .from(onboardingEmails)
    .where(and(eq(onboardingEmails.principalId, principalId), eq(onboardingEmails.kind, kind)))
    .limit(1)
  if (sent) return { ok: false, reason: 'already-sent' }

  // The plan as this teammate would see it on Home.
  const status: LaunchStatus = await loadLaunchStatus({
    principalId,
    email: person.email,
    role: person.role as Role,
    permissions: permissionsForLegacyRole(person.role as Role),
  })
  // The module tab nearest its first customer, as Home shows it. Only every
  // module's first customer ends the emails: a workspace that has done every
  // step still gets the nudge toward the customers it is waiting on.
  const focus = launchEmailFocus(status)
  if (!focus && kind !== 'welcome') return { ok: false, reason: 'first-result-reached' }
  const name = (person.userName || person.displayName || '').trim().split(/\s+/)[0] || null
  const locale = emailLocaleOf({
    chosen: person.preferredLanguage,
    detected: person.detectedLocale,
    mainLanguage: await getMainLanguage(),
  })
  return {
    ok: true,
    context: {
      to,
      name,
      locale,
      workspaceName: org.name,
      status,
      goal: focus?.goal ?? null,
      nextStep: focus?.step ?? null,
    },
  }
}

function emailStep(task: LaunchTask, base: string): EmailStep {
  return {
    id: task.id,
    variant: task.variant,
    title: task.title,
    url: stepUrl(task, base),
  }
}

/**
 * Where a step's link lands: its sheet when it has one, Home for the first
 * win (which ticks itself), else its page (with the view it needs).
 */
export function stepUrl(task: LaunchTask, base: string): string {
  const root = base.replace(/\/$/, '')
  if (task.sheet) return `${root}/admin?open=${task.sheet}`
  if (task.classification === 'first_win') return `${root}/admin`
  const search = task.search ? `?${new URLSearchParams(task.search).toString()}` : ''
  return `${root}${task.href ?? '/admin'}${search}`
}

function primaryGoal(status: LaunchStatus): OnboardingOutcome | null {
  return (status.goals?.[0] ?? status.useCase ?? null) as OnboardingOutcome | null
}

/** The running trial as the ready email states it, or null without one. */
async function runningTrial(): Promise<{ days: number; planName: string } | null> {
  const config = await getCloudConfig()
  if (!config.enabled || !config.trialActive || !config.plan) return null
  if (!config.trialStartedAt || !config.trialExpiresAt) return null
  const length = Date.parse(config.trialExpiresAt) - Date.parse(config.trialStartedAt)
  const days = Math.round(length / (24 * 60 * 60 * 1000))
  if (!Number.isFinite(days) || days <= 0) return null
  return { days, planName: PLAN_CATALOGUE[config.plan].name }
}

async function unsubscribeUrl(principalId: PrincipalId, base: string): Promise<string> {
  const token = randomUUID()
  await db.insert(unsubscribeTokens).values({
    token,
    principalId,
    postId: null,
    action: 'unsubscribe_onboarding',
    expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
  })
  return `${base.replace(/\/$/, '')}/unsubscribe?token=${token}`
}

/** Send one setup email if it is still due; returns why it did not go otherwise. */
export async function sendOnboardingEmail(
  kind: OnboardingEmailKind,
  principalId: PrincipalId,
  now = new Date()
): Promise<{ sent: true } | { sent: false; reason: OnboardingEmailSkip }> {
  const result = await onboardingEmailContext(kind, principalId, now)
  if (!result.ok) {
    log.info({ kind, principal_id: principalId, reason: result.reason }, 'onboarding email skipped')
    return { sent: false, reason: result.reason }
  }
  // The claim is the record: a concurrent or retried job finds it and stops.
  const claimed = await db
    .insert(onboardingEmails)
    .values({ principalId, kind })
    .onConflictDoNothing()
    .returning({ kind: onboardingEmails.kind })
  if (claimed.length === 0) return { sent: false, reason: 'already-sent' }

  const { context } = result
  const base = getBaseUrl()
  const unsubscribe = await unsubscribeUrl(principalId, base)
  try {
    await deliver(kind, context, base, unsubscribe)
  } catch (error) {
    // Nothing went out: release the claim so the job's retry can send it.
    await db
      .delete(onboardingEmails)
      .where(and(eq(onboardingEmails.principalId, principalId), eq(onboardingEmails.kind, kind)))
    throw error
  }
  log.info({ kind, principal_id: principalId }, 'onboarding email sent')
  return { sent: true }
}

async function deliver(
  kind: OnboardingEmailKind,
  context: EmailContext,
  base: string,
  unsubscribe: string
): Promise<void> {
  const root = base.replace(/\/$/, '')
  const next = context.nextStep
  const common = {
    locale: context.locale,
    name: context.name,
    workspaceName: context.workspaceName,
    goal: context.goal ?? primaryGoal(context.status),
    base,
  }
  if (kind === 'welcome') {
    const copy = await readyEmailCopy({
      ...common,
      nextStep: next ? emailStep(next, base) : null,
      homeUrl: `${root}/admin`,
      trial: await runningTrial(),
    })
    await sendOnboardingWelcomeEmail({
      to: context.to,
      workspaceName: context.workspaceName,
      unsubscribeUrl: unsubscribe,
      ...copy,
    })
  } else {
    // A nudge is only built while some module waits, so there is a step to name.
    const nextStep = emailStep(next!, base)
    const copy =
      kind === 'stalled'
        ? await stalledEmailCopy({ ...common, nextStep })
        : await nudgeEmailCopy({ ...common, nextStep })
    // The last nudge goes as a nudge: same template, same setup-tips switch.
    await sendOnboardingNudgeEmail({
      to: context.to,
      workspaceName: context.workspaceName,
      unsubscribeUrl: unsubscribe,
      ...copy,
    })
  }
}

/** The job: one email, decided when it runs rather than when it was queued. */
export async function runOnboardingEmailJob(job: {
  payload: Record<string, unknown>
}): Promise<void> {
  const kind = job.payload.kind
  const principalId = job.payload.principalId
  if (
    !ONBOARDING_EMAIL_KINDS.includes(kind as OnboardingEmailKind) ||
    typeof principalId !== 'string'
  )
    return
  await sendOnboardingEmail(kind as OnboardingEmailKind, principalId as PrincipalId, new Date())
}
