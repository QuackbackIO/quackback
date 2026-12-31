import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { PERMISSIONS } from '@/lib/shared/permissions'
import {
  successResponse,
  noContentResponse,
  badRequestResponse,
  handleDomainError,
} from '@/lib/server/domains/api/responses'
import { parseTypeId } from '@/lib/server/domains/api/validation'
import { readJsonBody } from '@/lib/server/domains/api/request'
import {
  parseChangelogLocale,
  readChangelogTranslation,
  removeChangelogTranslation,
  writeChangelogTranslation,
} from '@/lib/server/domains/changelog/changelog-translation-api'
import type { ChangelogId } from '@quackback/ids'
import { MAX_MARKDOWN_LENGTH, MARKDOWN_TOO_LONG } from '@/lib/shared/markdown-length'

const putBody = z.object({
  title: z.string().trim().min(1).max(200),
  content: z.string().min(1).max(MAX_MARKDOWN_LENGTH, MARKDOWN_TOO_LONG),
  status: z.enum(['draft', 'published']).optional(),
})

const entryOf = (raw: string) => parseTypeId<ChangelogId>(raw, 'changelog', 'changelog entry ID')

/** One language of an entry: read it, write it from Markdown, or delete it. */
export const Route = createFileRoute('/api/v1/changelog/$entryId/translations/$locale')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.CHANGELOG_VIEW_DRAFT })
          return successResponse(
            await readChangelogTranslation(
              entryOf(params.entryId),
              parseChangelogLocale(params.locale)
            )
          )
        } catch (error) {
          return handleDomainError(error)
        }
      },

      PUT: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.CHANGELOG_MANAGE })
          const entryId = entryOf(params.entryId)
          const locale = parseChangelogLocale(params.locale)
          const parsed = putBody.safeParse(await readJsonBody(request))
          if (!parsed.success) {
            return badRequestResponse('Invalid request body', {
              errors: parsed.error.flatten().fieldErrors,
            })
          }
          return successResponse(
            await writeChangelogTranslation(entryId, locale, parsed.data, auth.principalId)
          )
        } catch (error) {
          return handleDomainError(error)
        }
      },

      DELETE: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.CHANGELOG_MANAGE })
          await removeChangelogTranslation(
            entryOf(params.entryId),
            parseChangelogLocale(params.locale)
          )
          return noContentResponse()
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
