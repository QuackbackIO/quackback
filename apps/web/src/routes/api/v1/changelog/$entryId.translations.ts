import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { successResponse, handleDomainError } from '@/lib/server/domains/api/responses'
import { parseTypeId } from '@/lib/server/domains/api/validation'
import { getChangelogById } from '@/lib/server/domains/changelog/changelog.service'
import { listChangelogTranslationSummaries } from '@/lib/server/domains/changelog/changelog-translation-api'
import type { ChangelogId } from '@quackback/ids'

/** Every version an entry has in other languages, drafts included. */
export const Route = createFileRoute('/api/v1/changelog/$entryId/translations')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.CHANGELOG_VIEW_DRAFT })
          const entryId = parseTypeId<ChangelogId>(
            params.entryId,
            'changelog',
            'changelog entry ID'
          )
          // Not found for an entry that does not exist, as the entry read is.
          await getChangelogById(entryId)
          return successResponse(await listChangelogTranslationSummaries(entryId))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
