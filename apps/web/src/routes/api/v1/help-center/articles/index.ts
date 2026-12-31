import { PositionSchema } from '@/lib/shared/schemas/taxonomy'
import { activeSegments } from '@/lib/server/domains/api/content-targets'
import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { helpCenterApiAccess } from '@/lib/server/domains/help-center/help-center-api-access'
import { PERMISSIONS } from '@/lib/shared/permissions'
import {
  successResponse,
  createdResponse,
  badRequestResponse,
  notFoundResponse,
  handleDomainError,
  parsePaginationParams,
} from '@/lib/server/domains/api/responses'
import { parseOptionalTypeId, parseTypeId } from '@/lib/server/domains/api/validation'
import { isFeatureEnabled } from '@/lib/server/domains/settings/settings.service'
import {
  listArticles,
  listPublicArticles,
  createArticle,
} from '@/lib/server/domains/help-center/help-center.service'
import { formatArticle } from './-format'
import type { KbCategoryId, PrincipalId } from '@quackback/ids'
import { parseListCursor, readJsonBody } from '@/lib/server/domains/api/request'
import { MAX_MARKDOWN_LENGTH, MARKDOWN_TOO_LONG } from '@/lib/shared/markdown-length'

const createArticleBody = z.object({
  categoryId: z.string().min(1, 'Category ID is required'),
  title: z.string().min(1, 'Title is required').max(200),
  content: z.string().min(1, 'Content is required').max(MAX_MARKDOWN_LENGTH, MARKDOWN_TOO_LONG),
  slug: z.string().max(200).optional(),
  description: z.string().max(300).optional(),
  position: PositionSchema.optional(),
  segmentIds: z.array(z.string()).max(50).optional(),
  authorId: z.string().optional(),
})

export const Route = createFileRoute('/api/v1/help-center/articles/')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        if (!(await isFeatureEnabled('helpCenter'))) return notFoundResponse('Knowledge base')

        try {
          const { manages } = helpCenterApiAccess(await withApiKeyAuth(request))

          const url = new URL(request.url)
          const { limit } = parsePaginationParams(url)
          const { cursor, strictCursor } = parseListCursor(url, 'article')
          const categoryId = parseOptionalTypeId<KbCategoryId>(
            url.searchParams.get('categoryId'),
            'kb_category',
            'categoryId'
          )
          const status = (url.searchParams.get('status') as 'draft' | 'published' | 'all') ?? 'all'
          const search = url.searchParams.get('search') ?? undefined

          // Drafts, private categories and gated articles are team material:
          // a key without help_center.manage reads the published public slice.
          // REST promises newest-first pagination over all matches. The
          // interactive ranked search intentionally caps its candidate pool.
          const page = { categoryId, search, cursor, limit, strictCursor }
          const searchMode = 'keyword'
          const result = manages
            ? await listArticles({ ...page, status }, { searchMode })
            : await listPublicArticles({ ...page, searchMode })

          return successResponse(
            result.items.map((item) => formatArticle(item, manages)),
            {
              pagination: {
                cursor: result.nextCursor,
                hasMore: result.hasMore,
                ...(search?.trim() && { searchMode }),
              },
            }
          )
        } catch (error) {
          return handleDomainError(error)
        }
      },

      POST: async ({ request }) => {
        if (!(await isFeatureEnabled('helpCenter'))) return notFoundResponse('Knowledge base')

        try {
          const { principalId } = await withApiKeyAuth(request, {
            permission: PERMISSIONS.HELP_CENTER_MANAGE,
          })

          const body = await readJsonBody(request)
          const parsed = createArticleBody.safeParse(body)

          if (!parsed.success) {
            return badRequestResponse('Invalid request body', {
              errors: parsed.error.flatten().fieldErrors,
            })
          }

          const { authorId, ...articleData } = parsed.data
          const categoryId = parseTypeId<KbCategoryId>(
            articleData.categoryId,
            'kb_category',
            'category ID'
          )

          const authorPrincipalId = parseOptionalTypeId<PrincipalId>(
            authorId,
            'principal',
            'author ID'
          )

          const article = await createArticle(
            {
              ...articleData,
              categoryId,
              ...(articleData.segmentIds
                ? { segmentIds: await activeSegments(articleData.segmentIds) }
                : {}),
            },
            principalId as PrincipalId,
            authorPrincipalId
          )
          return createdResponse(formatArticle(article, true))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
