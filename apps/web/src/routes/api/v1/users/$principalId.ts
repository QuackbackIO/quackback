import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { directoryPermissionsForKey } from '@/lib/server/domains/api/people-access'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import {
  successResponse,
  noContentResponse,
  notFoundResponse,
  badRequestResponse,
  handleDomainError,
} from '@/lib/server/domains/api/responses'
import { parseTypeId } from '@/lib/server/domains/api/validation'
import { PERMISSIONS } from '@/lib/shared/permissions'
import type { PrincipalId } from '@quackback/ids'
import { readJsonBody } from '@/lib/server/domains/api/request'
import { SUPPORTED_LOCALES } from '@/lib/shared/i18n'

const updateUserSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  image: z.string().url().nullable().optional(),
  emailVerified: z.boolean().optional(),
  externalId: z.string().max(255).nullable().optional(),
  attributes: z.record(z.string(), z.unknown()).optional(),
  language: z.enum(SUPPORTED_LOCALES).nullable().optional(),
})

export const Route = createFileRoute('/api/v1/users/$principalId')({
  server: {
    handlers: {
      /**
       * GET /api/v1/users/:principalId
       * Get a single portal user by principal ID
       */
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.PEOPLE_VIEW })

          const principalId = parseTypeId<PrincipalId>(
            params.principalId,
            'principal',
            'principal ID'
          )

          const { getPortalUserDetail } = await import('@/lib/server/domains/users/user.detail')
          const { parseUserAttributes } = await import('@/lib/server/domains/users/user.attributes')

          const user = await getPortalUserDetail(principalId, {
            permissions: directoryPermissionsForKey(auth),
          })

          if (!user) {
            return notFoundResponse('User')
          }

          return successResponse({
            principalId: user.principalId,
            userId: user.userId,
            name: user.name,
            email: user.email,
            image: user.image,
            emailVerified: user.emailVerified,
            attributes: parseUserAttributes(user.metadata),
            joinedAt: user.joinedAt.toISOString(),
            createdAt: user.createdAt.toISOString(),
            postCount: user.postCount,
            commentCount: user.commentCount,
            voteCount: user.voteCount,
            language: user.language,
            engagedPosts: user.engagedPosts.map((post) => ({
              id: post.id,
              title: post.title,
              content: post.content,
              statusId: post.statusId,
              statusName: post.statusName,
              statusColor: post.statusColor,
              voteCount: post.voteCount,
              commentCount: post.commentCount,
              boardSlug: post.boardSlug,
              boardName: post.boardName,
              authorName: post.authorName,
              createdAt: post.createdAt.toISOString(),
              engagementTypes: post.engagementTypes,
              engagedAt: post.engagedAt.toISOString(),
            })),
          })
        } catch (error) {
          return handleDomainError(error)
        }
      },

      /**
       * PATCH /api/v1/users/:principalId
       * Update a portal user's profile and attributes.
       * User attributes must be configured in Settings before they can be set.
       */
      PATCH: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.PEOPLE_MANAGE })

          const principalId = parseTypeId<PrincipalId>(
            params.principalId,
            'principal',
            'principal ID'
          )

          const body = await readJsonBody(request)
          const parsed = updateUserSchema.safeParse(body)

          if (!parsed.success) {
            return badRequestResponse('Invalid request body', {
              errors: parsed.error.flatten().fieldErrors,
            })
          }

          const { updatePortalUser } = await import('@/lib/server/domains/users/user.identify')

          const result = await updatePortalUser(principalId, parsed.data)

          return successResponse({
            principalId: result.principalId,
            userId: result.userId,
            name: result.name,
            email: result.email,
            image: result.image,
            emailVerified: result.emailVerified,
            externalId: result.externalId,
            attributes: result.attributes,
            createdAt: result.createdAt.toISOString(),
            language: result.language,
          })
        } catch (error) {
          return handleDomainError(error)
        }
      },

      /**
       * DELETE /api/v1/users/:principalId
       * Remove a portal user
       */
      DELETE: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.PEOPLE_MANAGE })

          const principalId = parseTypeId<PrincipalId>(
            params.principalId,
            'principal',
            'principal ID'
          )

          const { removePortalUser } = await import('@/lib/server/domains/users/user.service')

          await removePortalUser(principalId)

          return noContentResponse()
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
