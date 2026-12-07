import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { successResponse, handleDomainError } from '@/lib/server/domains/api/responses'
import { parseTypeId } from '@/lib/server/domains/api/validation'
import {
  parseChangelogLocale,
  requestChangelogAiDraft,
} from '@/lib/server/domains/changelog/changelog-translation-api'
import type { ChangelogId } from '@quackback/ids'

/** AI drafts a language the entry has no version in. AI never publishes. */
export const Route = createFileRoute('/api/v1/changelog/$entryId/translations/$locale/ai-draft')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.CHANGELOG_MANAGE })
          const entryId = parseTypeId<ChangelogId>(
            params.entryId,
            'changelog',
            'changelog entry ID'
          )
          return successResponse(
            await requestChangelogAiDraft(entryId, parseChangelogLocale(params.locale))
          )
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
