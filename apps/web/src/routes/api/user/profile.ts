import { createFileRoute } from '@tanstack/react-router'
import { db, user, eq } from '@/lib/server/db'
import type { UserId } from '@quackback/ids'
import { getSession } from '@/lib/server/auth/session'
import { toSessionScope } from '@/lib/shared/roles'
import { deleteObject } from '@/lib/server/storage/s3'
import { syncPrincipalProfile } from '@/lib/server/domains/principals/principal.service'
import { reevaluateSegmentsForPerson } from '@/lib/server/domains/segments/segment-person-change'
import { logger } from '@/lib/server/logger'
import { internalRouteErrorResponse } from '@/lib/server/domains/api/responses'

const log = logger.child({ component: 'user-profile' })

export const Route = createFileRoute('/api/user/profile')({
  server: {
    handlers: {
      /**
       * GET /api/user/profile
       * Get current user's profile information.
       */
      GET: async () => {
        log.debug('get profile request')

        try {
          const session = await getSession()
          if (!session?.user) {
            log.warn('unauthorized profile access')
            return Response.json({ error: 'Unauthorized' }, { status: 401 })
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
            return Response.json({ error: 'User not found' }, { status: 404 })
          }

          return Response.json({
            ...userRecord,
            hasCustomAvatar: !!userRecord.imageKey,
          })
        } catch (error) {
          log.error({ err: error }, 'profile fetch failed')
          return internalRouteErrorResponse()
        }
      },

      /**
       * PATCH /api/user/profile
       * Update current user's profile (name only - avatar uploads use presigned URLs).
       */
      PATCH: async ({ request }) => {
        log.debug('patch profile request')

        try {
          const session = await getSession()
          if (!session?.user) {
            log.warn('unauthorized profile update')
            return Response.json({ error: 'Unauthorized' }, { status: 401 })
          }
          if (toSessionScope(session.session.scope) === 'widget') {
            return Response.json({ error: 'Forbidden' }, { status: 403 })
          }

          const contentType = request.headers.get('content-type') || ''

          let name: string | undefined

          if (contentType.includes('application/json')) {
            const body = (await request.json()) as { name?: string }
            if (body.name && typeof body.name === 'string') {
              name = body.name.trim()
            }
          }

          if (name !== undefined && name.length < 2) {
            return Response.json({ error: 'Name must be at least 2 characters' }, { status: 400 })
          }

          const updates: { name?: string } = {}

          if (name !== undefined) {
            updates.name = name
          }

          if (Object.keys(updates).length === 0) {
            return Response.json({ error: 'No fields to update' }, { status: 400 })
          }

          const [updated] = await db
            .update(user)
            .set(updates)
            .where(eq(user.id, session.user.id))
            .returning()

          // Sync display name to principal record
          if (updates.name) {
            await syncPrincipalProfile(updated.id as UserId, { displayName: updates.name })
            await reevaluateSegmentsForPerson(
              { userId: updated.id as UserId },
              ['name'],
              'profile_name'
            )
          }

          log.info({ user_id: session.user.id }, 'profile updated')
          return Response.json({
            success: true,
            user: {
              ...updated,
              hasCustomAvatar: !!updated.imageKey,
            },
          })
        } catch (error) {
          log.error({ err: error }, 'profile update failed')
          return internalRouteErrorResponse()
        }
      },

      /**
       * DELETE /api/user/profile
       * Remove custom avatar.
       */
      DELETE: async () => {
        log.debug('delete avatar request')

        try {
          const session = await getSession()
          if (!session?.user) {
            log.warn('unauthorized avatar delete')
            return Response.json({ error: 'Unauthorized' }, { status: 401 })
          }
          if (toSessionScope(session.session.scope) === 'widget') {
            return Response.json({ error: 'Forbidden' }, { status: 403 })
          }

          // Get current user to check for existing S3 key
          const currentUser = await db.query.user.findFirst({
            where: eq(user.id, session.user.id),
            columns: { imageKey: true },
          })

          // Delete old S3 image if exists
          if (currentUser?.imageKey) {
            try {
              await deleteObject(currentUser.imageKey)
            } catch {
              // Ignore deletion errors - old file may not exist
            }
          }

          const [updated] = await db
            .update(user)
            .set({
              imageKey: null,
            })
            .where(eq(user.id, session.user.id))
            .returning()

          // Sync avatar removal to principal record
          await syncPrincipalProfile(updated.id as UserId, { avatarKey: null })

          log.info({ user_id: session.user.id }, 'avatar removed')
          return Response.json({
            success: true,
            user: {
              ...updated,
              hasCustomAvatar: false,
            },
          })
        } catch (error) {
          log.error({ err: error }, 'avatar removal failed')
          return internalRouteErrorResponse()
        }
      },
    },
  },
})
