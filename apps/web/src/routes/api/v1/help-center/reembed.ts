import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { PERMISSIONS } from '@/lib/shared/permissions'
import {
  successResponse,
  badRequestResponse,
  notFoundResponse,
  handleDomainError,
} from '@/lib/server/domains/api/responses'
import { readJsonBody } from '@/lib/server/domains/api/request'
import { parseTypeIdArray } from '@/lib/server/domains/api/validation'
import { isFeatureEnabled } from '@/lib/server/domains/settings/settings.service'
import { queueArticleReembed } from '@/lib/server/domains/help-center/help-center-reembed'
import type { KbArticleId } from '@quackback/ids'

const reembedBody = z.object({
  scope: z.enum(['all', 'missing']).optional(),
  articleIds: z.array(z.string()).min(1).max(500).optional(),
})

export const Route = createFileRoute('/api/v1/help-center/reembed')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (!(await isFeatureEnabled('helpCenter'))) return notFoundResponse('Knowledge base')
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.HELP_CENTER_MANAGE })

          const parsed = reembedBody.safeParse((await readJsonBody(request)) ?? {})
          if (!parsed.success) {
            return badRequestResponse('Invalid request body', {
              errors: parsed.error.flatten().fieldErrors,
            })
          }
          const { scope, articleIds } = parsed.data

          return successResponse(
            await queueArticleReembed({
              scope,
              articleIds:
                articleIds && parseTypeIdArray<KbArticleId>(articleIds, 'article', 'article IDs'),
            }),
            { status: 202 }
          )
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
