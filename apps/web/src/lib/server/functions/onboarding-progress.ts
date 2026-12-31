import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { db, eq, helpCenterArticles, isNull, posts, user } from '@/lib/server/db'
import { componentReadFilter } from '@/lib/server/policy/status'
import { requireAuth } from './auth-helpers'
import { readOnboardingProgress, markOnboardingProgress } from '@/lib/server/onboarding-progress'
import { moduleWinOutcome } from '@/lib/server/activation-wins'
import { WIN_SHOWN_MARKER } from '@/lib/shared/launch-tabs'
import { getSettings } from './workspace'
import { getSetupState } from '@/lib/shared/db-types'
import {
  isLaunchWindowOpen,
  isWinCardWindowOpen,
  isWinInCardWindow,
  launchWindowFor,
} from '@/lib/shared/launch-window'
import { PERMISSIONS } from '@/lib/shared/permissions'

// The tour and the celebration belong to the team's admin pages, so only a
// team member reads or writes these markers.
export const getOnboardingProgressFn = createServerFn({ method: 'GET' }).handler(async () => {
  const auth = await requireAuth({ permission: PERMISSIONS.MEMBER_VIEW })
  const row = await db.query.user.findFirst({
    where: eq(user.id, auth.user.id),
    columns: { metadata: true },
  })
  return readOnboardingProgress(row?.metadata ?? null)
})

export const markTourSeenFn = createServerFn({ method: 'POST' }).handler(async () => {
  const auth = await requireAuth({ permission: PERMISSIONS.MEMBER_VIEW })
  await markOnboardingProgress(auth.user.id, 'tourSeenAt')
  return { ok: true }
})

/** Not now on the tour offer: the offer stays away for this person. */
export const dismissTourOfferFn = createServerFn({ method: 'POST' }).handler(async () => {
  const auth = await requireAuth({ permission: PERMISSIONS.MEMBER_VIEW })
  await markOnboardingProgress(auth.user.id, 'tourDismissedAt')
  return { ok: true }
})

const winModuleSchema = z.object({
  module: z.enum(['feedback', 'support', 'helpCenter', 'status']),
})

/**
 * A module's first win, named, for Home's card: only while its card can show
 * (won after setup, within 30 days of it) and until this person dismisses
 * it. Null otherwise. Whether the module won is the stamp the launch status
 * stored; this only names the record.
 */
export const getWinCardFn = createServerFn({ method: 'GET' })
  .validator(winModuleSchema)
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.MEMBER_VIEW })
    const [settings, row] = await Promise.all([
      getSettings(),
      db.query.user.findFirst({ where: eq(user.id, auth.user.id), columns: { metadata: true } }),
    ])
    const markers = readOnboardingProgress(row?.metadata ?? null)
    if (markers[WIN_SHOWN_MARKER[data.module]]) return null
    const setupState = getSetupState(settings?.setupState ?? null)
    const window = launchWindowFor({ setupState, workspaceCreatedAt: settings?.createdAt })
    if (!isWinCardWindowOpen(window)) return null
    const wonAt = setupState?.activationMilestones?.firstWins?.[data.module]
    if (!wonAt || !isWinInCardWindow(wonAt, window)) return null
    const { firstWinSummary } = await import('@/lib/server/domains/onboarding/first-win-summary')
    return {
      module: data.module,
      summary: await firstWinSummary(setupState, moduleWinOutcome(data.module, setupState)),
    }
  })

/**
 * Whether the workspace is in its launch window: while it is, the admin keeps
 * its own help launcher out of the way and Help offers Contact us instead.
 */
export const getLaunchWindowOpenFn = createServerFn({ method: 'GET' }).handler(async () => {
  await requireAuth({ permission: PERMISSIONS.MEMBER_VIEW })
  const settings = await getSettings()
  const setupState = getSetupState(settings?.setupState ?? null)
  return {
    open: isLaunchWindowOpen(
      launchWindowFor({ setupState, workspaceCreatedAt: settings?.createdAt })
    ),
  }
})

/** Dismiss on a module's first-win card: it stays away for this person. */
export const dismissWinCardFn = createServerFn({ method: 'POST' })
  .validator(winModuleSchema)
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.MEMBER_VIEW })
    await markOnboardingProgress(auth.user.id, WIN_SHOWN_MARKER[data.module])
    return { ok: true }
  })

/**
 * What the guided tour is built from: the workspace's goals, and which products
 * have nothing in them yet, so a stop can point at the empty state's one action.
 * Asked once, when the tour starts.
 */
export const getTourContextFn = createServerFn({ method: 'GET' }).handler(async () => {
  await requireAuth({ permission: PERMISSIONS.MEMBER_VIEW })
  const settings = await getSettings()
  const setupState = getSetupState(settings?.setupState ?? null)
  const [post, conversation, article, service] = await Promise.all([
    db.query.posts.findFirst({ columns: { id: true }, where: isNull(posts.deletedAt) }),
    db.query.conversations.findFirst({ columns: { id: true } }),
    db.query.helpCenterArticles.findFirst({
      columns: { id: true },
      where: isNull(helpCenterArticles.deletedAt),
    }),
    db.query.statusComponents.findFirst({
      columns: { id: true },
      where: componentReadFilter('team'),
    }),
  ])
  return {
    goals: setupState?.goals?.length
      ? setupState.goals
      : [setupState?.useCase ?? ('product_feedback' as const)],
    feedbackPrivate: setupState?.feedbackPrivate === true,
    empty: {
      feedback: !post,
      support: !conversation,
      helpCenter: !article,
      status: !service,
    },
  }
})

/**
 * Whether the workspace has ever had a conversation, so an empty inbox can
 * tell a first run from a quiet day.
 */
export const hasConversationsFn = createServerFn({ method: 'GET' }).handler(async () => {
  await requireAuth({ permission: PERMISSIONS.CONVERSATION_VIEW })
  const conversation = await db.query.conversations.findFirst({ columns: { id: true } })
  return { hasConversations: Boolean(conversation) }
})
