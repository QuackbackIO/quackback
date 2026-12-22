import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { PositionSchema } from '@/lib/shared/schemas/taxonomy'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { helpCenterApiAccess } from '@/lib/server/domains/help-center/help-center-api-access'
import { PERMISSIONS } from '@/lib/shared/permissions'
import {
  successResponse,
  createdResponse,
  badRequestResponse,
  notFoundResponse,
  handleDomainError,
} from '@/lib/server/domains/api/responses'
import { isFeatureEnabled } from '@/lib/server/domains/settings/settings.service'
import {
  listCategories,
  listPublicCategories,
  createCategory,
} from '@/lib/server/domains/help-center/help-center.service'
import { readJsonBody } from '@/lib/server/domains/api/request'

const createCategoryBody = z.object({
  name: z.string().min(1, 'Name is required').max(200),
  slug: z.string().max(200).optional(),
  description: z.string().max(2000).optional(),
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

export const Route = createFileRoute('/api/v1/help-center/categories/')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        if (!(await isFeatureEnabled('helpCenter'))) return notFoundResponse('Knowledge base')

        try {
          const { manages } = helpCenterApiAccess(await withApiKeyAuth(request))

          // Private and gated categories, and counts that include drafts, are
          // team material: a key without help_center.manage reads the public
          // categories, counted by the articles everyone can open.
          const categories = manages ? await listCategories() : await listPublicCategories()
          return successResponse(
            categories.map((cat) => ({
              ...formatCategory(cat, manages),
              articleCount: cat.articleCount,
            }))
          )
        } catch (error) {
          return handleDomainError(error)
        }
      },

      POST: async ({ request }) => {
        if (!(await isFeatureEnabled('helpCenter'))) return notFoundResponse('Knowledge base')

        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.HELP_CENTER_MANAGE })

          const body = await readJsonBody(request)
          const parsed = createCategoryBody.safeParse(body)

          if (!parsed.success) {
            return badRequestResponse('Invalid request body', {
              errors: parsed.error.flatten().fieldErrors,
            })
          }

          const category = await createCategory(parsed.data)
          return createdResponse(formatCategory(category, true))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
