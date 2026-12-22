import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { PositionSchema } from '@/lib/shared/schemas/taxonomy'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import {
  helpCenterApiAccess,
  assertCategoryOpenToKey,
} from '@/lib/server/domains/help-center/help-center-api-access'

import { PERMISSIONS } from '@/lib/shared/permissions'
import {
  successResponse,
  noContentResponse,
  badRequestResponse,
  notFoundResponse,
  handleDomainError,
} from '@/lib/server/domains/api/responses'
import { parseTypeId } from '@/lib/server/domains/api/validation'
import { isFeatureEnabled } from '@/lib/server/domains/settings/settings.service'
import {
  getCategoryById,
  updateCategory,
  deleteCategory,
} from '@/lib/server/domains/help-center/help-center.service'
import type { KbCategoryId } from '@quackback/ids'
import { readJsonBody } from '@/lib/server/domains/api/request'

const updateCategoryBody = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  slug: z.string().max(200).optional(),
  description: z.string().max(2000).nullable().optional(),
  isPublic: z.boolean().optional(),
  position: PositionSchema.optional(),
  segmentIds: z.array(z.string()).max(50).optional(),
  parentId: z.string().nullable().optional(),
  icon: z.string().max(50).nullable().optional(),
})

function formatCategory(
  cat: {
    id: string
    slug: string
    name: string
    description: string | null
    icon: string | null
    parentId: string | null
    isPublic: boolean
    position: number
    segmentIds?: string[]
    createdAt: Date
    updatedAt: Date
  },
  manages = false
) {
  return {
    id: cat.id,
    ...(manages ? { segmentIds: cat.segmentIds ?? [] } : {}),
    slug: cat.slug,
    name: cat.name,
    description: cat.description,
    icon: cat.icon,
    parentId: cat.parentId,
    isPublic: cat.isPublic,
    position: cat.position,
    createdAt: cat.createdAt.toISOString(),
    updatedAt: cat.updatedAt.toISOString(),
  }
}

export const Route = createFileRoute('/api/v1/help-center/categories/$categoryId')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        if (!(await isFeatureEnabled('helpCenter'))) return notFoundResponse('Knowledge base')

        try {
          const access = helpCenterApiAccess(await withApiKeyAuth(request))

          const categoryId = parseTypeId<KbCategoryId>(
            params.categoryId,
            'kb_category',
            'category ID'
          )

          // A private or gated category needs help_center.manage.
          await assertCategoryOpenToKey(access, categoryId)
          const category = await getCategoryById(categoryId)
          return successResponse(formatCategory(category, access.manages))
        } catch (error) {
          return handleDomainError(error)
        }
      },

      PATCH: async ({ request, params }) => {
        if (!(await isFeatureEnabled('helpCenter'))) return notFoundResponse('Knowledge base')

        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.HELP_CENTER_MANAGE })

          const categoryId = parseTypeId<KbCategoryId>(
            params.categoryId,
            'kb_category',
            'category ID'
          )

          const body = await readJsonBody(request)
          const parsed = updateCategoryBody.safeParse(body)

          if (!parsed.success) {
            return badRequestResponse('Invalid request body', {
              errors: parsed.error.flatten().fieldErrors,
            })
          }

          const updated = await updateCategory(categoryId, parsed.data)
          return successResponse(formatCategory(updated, true))
        } catch (error) {
          return handleDomainError(error)
        }
      },

      DELETE: async ({ request, params }) => {
        if (!(await isFeatureEnabled('helpCenter'))) return notFoundResponse('Knowledge base')

        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.HELP_CENTER_MANAGE })

          const categoryId = parseTypeId<KbCategoryId>(
            params.categoryId,
            'kb_category',
            'category ID'
          )

          await deleteCategory(categoryId)
          return noContentResponse()
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
