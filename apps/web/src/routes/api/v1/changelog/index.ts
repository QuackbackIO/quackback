import { entryExtras } from '@/lib/server/domains/api/publishing-contract'
import { releaseTargeting } from '@/lib/server/domains/api/content-targets'
import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import {
  successResponse,
  createdResponse,
  badRequestResponse,
  handleDomainError,
} from '@/lib/server/domains/api/responses'
import { createChangelog } from '@/lib/server/domains/changelog/changelog.service'
import { listChangelogs } from '@/lib/server/domains/changelog/changelog.query'
import { publishedAtToPublishState } from '@/lib/shared/schemas/changelog'
import { parseTypeIdArray } from '@/lib/server/domains/api/validation'
import { apiDateTime } from '@/lib/server/domains/api/date-input'
import { db, principal, eq } from '@/lib/server/db'
import { PERMISSIONS } from '@/lib/shared/permissions'
import type { PostId } from '@quackback/ids'
import { formatChangelogResponse } from './-serialize'
import {
  changelogEntriesInLanguage,
  changelogTranslationSummariesFor,
  parseChangelogLocale,
} from '@/lib/server/domains/changelog/changelog-translation-api'
import { parseLimit, parseListCursor, readJsonBody } from '@/lib/server/domains/api/request'
import { MAX_MARKDOWN_LENGTH, MARKDOWN_TOO_LONG } from '@/lib/shared/markdown-length'

// Input validation schema
const createChangelogSchema = z.object({
  title: z.string().min(1, 'Title is required').max(200),
  content: z.string().min(1, 'Content is required').max(MAX_MARKDOWN_LENGTH, MARKDOWN_TOO_LONG),
  publishedAt: apiDateTime().optional(),
  ...entryExtras,
  displayDate: apiDateTime().nullable().optional(),
  linkedPostIds: z.array(z.string()).optional(),
  announceOnLauncher: z.boolean().optional(),
})

export const Route = createFileRoute('/api/v1/changelog/')({
  server: {
    handlers: {
      /**
       * GET /api/v1/changelog
       * List all changelog entries
       */
      GET: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.CHANGELOG_VIEW_DRAFT })

          // Parse query params
          const url = new URL(request.url)
          const published = url.searchParams.get('published')
          const { cursor, strictCursor } = parseListCursor(url, 'changelog')
          const limit = parseLimit(url)

          // Map published filter to service status param
          let status: 'draft' | 'published' | 'all' = 'all'
          if (published === 'true') {
            status = 'published'
          } else if (published === 'false') {
            status = 'draft'
          }

          const localeParam = url.searchParams.get('locale')
          const locale = localeParam ? parseChangelogLocale(localeParam) : null

          const result = await listChangelogs({ status, cursor, limit, strictCursor })
          const ids = result.items.map((entry) => entry.id)
          const [texts, translations] = await Promise.all([
            changelogEntriesInLanguage(result.items, locale),
            changelogTranslationSummariesFor(ids),
          ])

          return successResponse(
            result.items.map((entry) =>
              formatChangelogResponse(entry, {
                text: texts.get(entry.id),
                translations: translations.get(entry.id),
              })
            ),
            {
              pagination: {
                cursor: result.nextCursor,
                hasMore: result.hasMore,
              },
            }
          )
        } catch (error) {
          return handleDomainError(error)
        }
      },

      /**
       * POST /api/v1/changelog
       * Create a new changelog entry
       */
      POST: async ({ request }) => {
        try {
          const authResult = await withApiKeyAuth(request, {
            permission: PERMISSIONS.CHANGELOG_MANAGE,
          })
          // Parse and validate body
          const body = await readJsonBody(request)
          const parsed = createChangelogSchema.safeParse(body)

          if (!parsed.success) {
            return badRequestResponse('Invalid request body', {
              errors: parsed.error.flatten().fieldErrors,
            })
          }

          // Determine publish state from publishedAt
          const publishState = publishedAtToPublishState(parsed.data.publishedAt)

          // Look up principal display name for author info
          const principalRecord = await db.query.principal.findFirst({
            where: eq(principal.id, authResult.principalId),
            columns: { displayName: true },
          })
          const authorName = principalRecord?.displayName ?? 'API'

          const entry = await createChangelog(
            {
              ...(await releaseTargeting(parsed.data)),
              ...(parsed.data.displayDate !== undefined
                ? {
                    displayDate:
                      parsed.data.displayDate === null ? null : new Date(parsed.data.displayDate),
                  }
                : {}),
              title: parsed.data.title,
              content: parsed.data.content,
              publishState,
              linkedPostIds: parseTypeIdArray<PostId>(
                parsed.data.linkedPostIds,
                'post',
                'linked post IDs'
              ),
              ...(parsed.data.announceOnLauncher !== undefined && {
                announceOnLauncher: parsed.data.announceOnLauncher,
              }),
            },
            {
              principalId: authResult.principalId,
              name: authorName,
            }
          )

          return createdResponse(formatChangelogResponse(entry))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
