import { entryExtras } from '@/lib/server/domains/api/publishing-contract'
import { releaseTargeting } from '@/lib/server/domains/api/content-targets'
import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { apiKeyHolds, withApiKeyAuth } from '@/lib/server/domains/api/auth'
import {
  successResponse,
  noContentResponse,
  badRequestResponse,
  handleDomainError,
} from '@/lib/server/domains/api/responses'
import { parseTypeId, parseTypeIdArray } from '@/lib/server/domains/api/validation'
import { apiDateTime } from '@/lib/server/domains/api/date-input'
import {
  getChangelogById,
  updateChangelog,
  deleteChangelog,
} from '@/lib/server/domains/changelog/changelog.service'
import type { PublishState } from '@/lib/shared/schemas/changelog'
import { PERMISSIONS } from '@/lib/shared/permissions'
import type { ChangelogId, PostId } from '@quackback/ids'
import { formatChangelogResponse } from './-serialize'
import {
  changelogEntriesInLanguage,
  listChangelogTranslationSummaries,
  parseChangelogLocale,
} from '@/lib/server/domains/changelog/changelog-translation-api'
import { readJsonBody } from '@/lib/server/domains/api/request'
import { MAX_MARKDOWN_LENGTH, MARKDOWN_TOO_LONG } from '@/lib/shared/markdown-length'

// Input validation schema
const updateChangelogSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  content: z.string().min(1).max(MAX_MARKDOWN_LENGTH, MARKDOWN_TOO_LONG).optional(),
  publishedAt: apiDateTime().nullable().optional(),
  displayDate: apiDateTime().nullable().optional(),
  ...entryExtras,
  linkedPostIds: z.array(z.string()).optional(),
  announceOnLauncher: z.boolean().optional(),
})

export const Route = createFileRoute('/api/v1/changelog/$entryId')({
  server: {
    handlers: {
      /**
       * GET /api/v1/changelog/:entryId
       * Get a single changelog entry by ID
       */
      GET: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.CHANGELOG_VIEW_DRAFT })

          const entryId = parseTypeId<ChangelogId>(
            params.entryId,
            'changelog',
            'changelog entry ID'
          )

          const localeParam = new URL(request.url).searchParams.get('locale')
          const locale = localeParam ? parseChangelogLocale(localeParam) : null
          const entry = await getChangelogById(entryId)
          const [texts, translations] = await Promise.all([
            changelogEntriesInLanguage([entry], locale),
            listChangelogTranslationSummaries(entryId),
          ])
          return successResponse(
            formatChangelogResponse(entry, { text: texts.get(entryId), translations })
          )
        } catch (error) {
          return handleDomainError(error)
        }
      },

      /**
       * PATCH /api/v1/changelog/:entryId
       * Update a changelog entry
       */
      PATCH: async ({ request, params }) => {
        try {
          const authResult = await withApiKeyAuth(request, {
            permission: PERMISSIONS.CHANGELOG_MANAGE,
          })

          const entryId = parseTypeId<ChangelogId>(
            params.entryId,
            'changelog',
            'changelog entry ID'
          )

          const body = await readJsonBody(request)
          const parsed = updateChangelogSchema.safeParse(body)

          if (!parsed.success) {
            return badRequestResponse('Invalid request body', {
              errors: parsed.error.flatten().fieldErrors,
            })
          }

          // Convert publishedAt to PublishState, preserving exact timestamps
          let publishState: PublishState | undefined
          if (parsed.data.publishedAt !== undefined) {
            if (parsed.data.publishedAt === null) {
              publishState = { type: 'draft' }
            } else {
              const publishDate = new Date(parsed.data.publishedAt)
              publishState =
                publishDate > new Date()
                  ? { type: 'scheduled', publishAt: publishDate }
                  : { type: 'published', publishAt: publishDate }
            }
          }

          const linkedPostIds = parseTypeIdArray<PostId>(
            parsed.data.linkedPostIds,
            'post',
            'linked post IDs'
          )

          const updated = await updateChangelog(
            entryId,
            {
              ...(await releaseTargeting(parsed.data)),
              title: parsed.data.title,
              content: parsed.data.content,
              ...(publishState && { publishState }),
              ...(parsed.data.displayDate !== undefined && {
                displayDate:
                  parsed.data.displayDate === null ? null : new Date(parsed.data.displayDate),
              }),
              ...(linkedPostIds !== undefined && { linkedPostIds }),
              ...(parsed.data.announceOnLauncher !== undefined && {
                announceOnLauncher: parsed.data.announceOnLauncher,
              }),
            },
            { principalId: authResult.principalId }
          )

          // A changelog write scope alone does not grant access to draft translations.
          const translations = apiKeyHolds(authResult, PERMISSIONS.CHANGELOG_VIEW_DRAFT)
            ? await listChangelogTranslationSummaries(entryId)
            : []
          return successResponse(formatChangelogResponse(updated, { translations }))
        } catch (error) {
          return handleDomainError(error)
        }
      },

      /**
       * DELETE /api/v1/changelog/:entryId
       * Delete a changelog entry
       */
      DELETE: async ({ request, params }) => {
        try {
          // Soft delete (deleteChangelog sets deletedAt) — team OK.
          await withApiKeyAuth(request, { permission: PERMISSIONS.CHANGELOG_MANAGE })

          const entryId = parseTypeId<ChangelogId>(
            params.entryId,
            'changelog',
            'changelog entry ID'
          )

          await deleteChangelog(entryId)
          return noContentResponse()
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
