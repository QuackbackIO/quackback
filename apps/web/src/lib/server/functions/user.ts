import { z } from 'zod'
import { assertNotWidgetScope, toSessionScope, type Role } from '@/lib/shared/roles'
import { createServerFn, createServerOnlyFn } from '@tanstack/react-start'
import { type UserId, type PrincipalId } from '@quackback/ids'
import { getSession } from '@/lib/server/auth/session'
import { requireAuth } from './auth-helpers'
import { getCurrentUserRole } from './workspace'
import {
  db,
  user,
  principal,
  posts,
  workflows,
  sql,
  postVotes,
  postComments,
  eq,
  inArray,
  and,
  isNull,
  count,
} from '@/lib/server/db'
import {
  getNotificationPreferences,
  updateNotificationPreferences,
} from '@/lib/server/domains/subscriptions/subscription.service'
import type { NotificationMatrix } from '@/lib/server/domains/subscriptions/notification-matrix'
import { logger } from '@/lib/server/logger'
import { NotFoundError, UnauthorizedError, ValidationError } from '@/lib/shared/errors'

const log = logger.child({ component: 'user' })

/**
 * User profile and notification preferences server functions.
 */

// ============================================
// Schemas
// ============================================

const updateProfileNameSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(100),
})

const saveAvatarKeySchema = z.object({
  key: z
    .string()
    .min(1)
    .startsWith('avatars/', 'Avatar key must start with "avatars/"')
    .refine((k) => !k.includes('..'), 'Avatar key must not contain path traversal'),
})

const notificationChannelSchema = z.enum(['inApp', 'email', 'push'])

// The UI always sends the FULL desired matrix on any single-cell change (it
// reads the current matrix, applies the one toggle, and writes the whole
// object back) — so the server does a plain replace of whatever it's given
// here rather than merging per-cell. See NotificationMatrix in
// notification-matrix.ts for the shape/precedence rules.
const updateNotificationPreferencesSchema = z.object({
  emailStatusChange: z.boolean().optional(),
  emailNewComment: z.boolean().optional(),
  emailMuted: z.boolean().optional(),
  matrix: z
    .partialRecord(z.string(), z.partialRecord(notificationChannelSchema, z.boolean()))
    .optional(),
})

// ============================================
// Type Exports
// ============================================

export type UpdateProfileNameInput = z.infer<typeof updateProfileNameSchema>
export type UpdateNotificationPreferencesInput = z.infer<typeof updateNotificationPreferencesSchema>

export interface UserEngagementStats {
  ideas: number
  votes: number
  comments: number
}

export interface UserProfile {
  id: string
  name: string | null
  email: string | null
  image: string | null
  imageKey: string | null
  hasCustomAvatar: boolean
  userType?: 'team' | 'portal'
}

export interface NotificationPreferences {
  emailStatusChange: boolean
  emailNewComment: boolean
  emailMuted: boolean
  matrix?: NotificationMatrix
  workflows?: { id: string; name: string }[]
}

// ============================================
// Helpers
// ============================================

/** Get the principalId for the current authenticated user. Throws if not found. */
async function requirePrincipalId(): Promise<PrincipalId> {
  const ctx = await requireAuth()
  return ctx.principal.id
}

// ============================================
// Server Functions
// ============================================

/**
 * Get current user's profile information.
 * Only requires authentication - any logged-in user can view their own profile.
 */
export const getProfileFn = createServerFn({ method: 'GET' }).handler(
  async (): Promise<UserProfile> => {
    log.debug('get profile')
    const session = await getSession()
    if (!session?.user) {
      throw new UnauthorizedError('Authentication required')
    }

    const userRecord = await db.query.user.findFirst({
      where: eq(user.id, session.user.id),
      columns: {
        id: true,
        name: true,
        email: true,
        image: true,
        imageKey: true,
      },
    })

    if (!userRecord) {
      throw new NotFoundError('USER_NOT_FOUND', 'User not found')
    }

    // Get principal record to determine userType
    const principalRecord = await db.query.principal.findFirst({
      where: eq(principal.userId, session.user.id as UserId),
      columns: { role: true },
    })

    const principalRole = principalRecord?.role
    let userType: 'team' | 'portal' | undefined
    if (principalRole === 'user') {
      userType = 'portal'
    } else if (principalRole) {
      userType = 'team'
    }

    log.debug({ user_id: userRecord.id, user_type: userType }, 'profile fetched')
    return {
      id: userRecord.id,
      name: userRecord.name,
      email: userRecord.email,
      image: userRecord.image,
      imageKey: userRecord.imageKey,
      hasCustomAvatar: !!userRecord.imageKey,
      userType,
    }
  }
)

function requireNonWidgetSession(session: Awaited<ReturnType<typeof getSession>>) {
  if (!session?.user) {
    throw new UnauthorizedError('Authentication required')
  }
  assertNotWidgetScope(toSessionScope(session.session.scope))
  return session
}

/**
 * Update current user's display name.
 * Widget Bearers cannot rename a shared teammate row; portal-scoped
 * customers after widget handoff still can.
 */
export const updateProfileNameFn = createServerFn({ method: 'POST' })
  .validator(updateProfileNameSchema)
  .handler(async ({ data }: { data: UpdateProfileNameInput }): Promise<UserProfile> => {
    log.debug('update profile name')
    const session = requireNonWidgetSession(await getSession())
    const { changeOwnProfile } = await import('@/lib/server/domains/principals/own-profile')
    return changeOwnProfile(session.user.id as UserId, data)
  })

/**
 * Remove custom avatar.
 * Widget Bearers cannot clear a teammate avatar; portal-scoped customers can.
 */
export const removeAvatarFn = createServerFn({ method: 'POST' }).handler(
  async (): Promise<UserProfile> => {
    log.debug('remove avatar')
    const session = requireNonWidgetSession(await getSession())

    const { changeOwnAvatar } = await import('../domains/principals/own-avatar')
    return changeOwnAvatar(session.user.id as UserId, null)
  }
)

/**
 * Save an S3 key as the user's avatar.
 * Called after the client uploads directly to S3 via a presigned URL.
 */
export const saveAvatarKeyFn = createServerFn({ method: 'POST' })
  .validator(saveAvatarKeySchema)
  .handler(async ({ data }: { data: z.infer<typeof saveAvatarKeySchema> }) => {
    log.debug('save avatar key')
    const session = requireNonWidgetSession(await getSession())

    const { changeOwnAvatar } = await import('../domains/principals/own-avatar')
    await changeOwnAvatar(session.user.id as UserId, data.key)
  })

/**
 * Get current user's role.
 * Only requires authentication - returns null if user has no member record.
 */
export const getUserRoleFn = createServerFn({ method: 'GET' }).handler(
  async (): Promise<{ role: Role | null }> => {
    log.debug('get user role')
    const session = await getSession()
    if (!session?.user) {
      throw new UnauthorizedError('Authentication required')
    }

    const role = await getCurrentUserRole()
    log.debug({ role }, 'user role fetched')
    return { role }
  }
)

/**
 * Get notification preferences.
 */
export const getNotificationPreferencesFn = createServerFn({ method: 'GET' })
  .validator(z.object({ workflows: z.boolean() }).optional())
  .handler(async ({ data }): Promise<NotificationPreferences> => {
    log.debug('get notification preferences')
    const principalId = await requirePrincipalId()
    const preferences: NotificationPreferences = await getNotificationPreferences(principalId)
    if (data?.workflows) {
      const rows = await db
        .select({ id: workflows.id, name: workflows.name })
        .from(workflows)
        .innerJoin(
          principal,
          and(
            eq(principal.id, principalId),
            eq(principal.type, 'user'),
            inArray(principal.role, ['admin', 'member'])
          )
        )
        .where(
          and(
            isNull(workflows.deletedAt),
            eq(workflows.status, 'live'),
            sql`${workflows.graph} @> '{"nodes":[{"action":{"type":"notify_teammates"}}]}'::jsonb`
          )
        )
        .orderBy(workflows.name)
      preferences.workflows = rows
    }
    log.debug('notification preferences fetched')
    return preferences
  })

/**
 * Update notification preferences.
 */
export const updateNotificationPreferencesFn = createServerFn({ method: 'POST' })
  .validator(updateNotificationPreferencesSchema)
  .handler(
    async ({
      data,
    }: {
      data: UpdateNotificationPreferencesInput
    }): Promise<NotificationPreferences> => {
      log.debug('update notification preferences')
      const ctx = await requireAuth()
      const principalId = ctx.principal.id
      const { emailStatusChange, emailNewComment, emailMuted, matrix } = data

      const updates: {
        emailStatusChange?: boolean
        emailNewComment?: boolean
        emailMuted?: boolean
        matrix?: NotificationMatrix
      } = {}

      if (typeof emailStatusChange === 'boolean') {
        updates.emailStatusChange = emailStatusChange
      }
      if (typeof emailNewComment === 'boolean') {
        updates.emailNewComment = emailNewComment
      }
      if (typeof emailMuted === 'boolean') {
        updates.emailMuted = emailMuted
      }
      if (matrix) {
        // Full-object replace, not a per-key merge — see the schema
        // comment above.
        updates.matrix = matrix
      }

      if (Object.keys(updates).length === 0) {
        throw new ValidationError('NO_FIELDS_TO_UPDATE', 'No fields to update')
      }

      const preferences = await updateNotificationPreferences(principalId, updates)
      log.info('notification preferences updated')
      return preferences
    }
  )

// ============================================
// User Engagement Stats
// ============================================

export const runGetUserStats = createServerOnlyFn(async function runGetUserStats(
  principalId: PrincipalId
): Promise<UserEngagementStats> {
  log.debug('get user stats')
  // Live activity only, as on the public profile: a held or deleted idea, and
  // votes and comments on one, are not counted, and a comment counts only
  // when it is published, public and undeleted. Comments are counted one by
  // one (the profile counts the ideas commented on).
  const livePost = and(isNull(posts.deletedAt), eq(posts.moderationState, 'published'))
  const [ideasResult, votesResult, commentsResult] = await Promise.all([
    db
      .select({ count: count() })
      .from(posts)
      .where(and(eq(posts.principalId, principalId), livePost)),
    db
      .select({ count: count() })
      .from(postVotes)
      .innerJoin(posts, eq(posts.id, postVotes.postId))
      .where(and(eq(postVotes.principalId, principalId), livePost)),
    db
      .select({ count: count() })
      .from(postComments)
      .innerJoin(posts, eq(posts.id, postComments.postId))
      .where(
        and(
          eq(postComments.principalId, principalId),
          eq(postComments.isPrivate, false),
          eq(postComments.moderationState, 'published'),
          isNull(postComments.deletedAt),
          livePost
        )
      ),
  ])

  return {
    ideas: ideasResult[0]?.count ?? 0,
    votes: votesResult[0]?.count ?? 0,
    comments: commentsResult[0]?.count ?? 0,
  }
})

export const getUserStatsFn = createServerFn({ method: 'GET' }).handler(
  async (): Promise<UserEngagementStats> => {
    return runGetUserStats(await requirePrincipalId())
  }
)
