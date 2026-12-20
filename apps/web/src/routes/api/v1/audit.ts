import { createFileRoute } from '@tanstack/react-router'
import type { UserId } from '@quackback/ids'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { ValidationError } from '@/lib/shared/errors'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { validatedQuery } from '@/lib/server/domains/api/query'
import { parseKeysetCursor } from '@/lib/server/domains/api/request'
import { auditFilters } from '@/lib/server/domains/api/audit-contract'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'

export const Route = createFileRoute('/api/v1/audit')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        try {
          await withApiKeyAuth(request, { permission: PERMISSIONS.AUDIT_VIEW })
          const { requireEntitlement } =
            await import('@/lib/server/domains/settings/cloud/entitlements')
          await requireEntitlement('auditLog')
          const { eventType, actorUserId, actorEmail, from, to, cursor, limit } = validatedQuery(
            new URL(request.url),
            auditFilters
          )
          if (from && to && Date.parse(from) > Date.parse(to))
            throw new ValidationError('VALIDATION_ERROR', 'Invalid date range')
          const { queryAuditEvents } = await import('@/lib/server/audit/log')
          const results = await queryAuditEvents({
            eventType,
            actorUserId: actorUserId as UserId | undefined,
            actorEmail,
            from: from ? new Date(from) : undefined,
            to: to ? new Date(to) : undefined,
            beforeId: parseKeysetCursor(cursor, 'audit'),
            limit: limit + 1,
          })
          const hasMore = results.length > limit
          const page = results.slice(0, limit)
          return successResponse(page, {
            pagination: { hasMore, cursor: hasMore ? page.at(-1)!.id : null },
          })
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
