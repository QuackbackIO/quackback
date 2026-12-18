import { createFileRoute } from '@tanstack/react-router'
import { downtimeActionHandler } from '../-downtime-handlers'

export const Route = createFileRoute('/api/v1/status/downtimes/$downtimeId/dismiss')({
  server: {
    handlers: {
      /**
       * POST /api/v1/status/downtimes/:downtimeId/dismiss
       * Not an outage: it never posts.
       */
      POST: async ({ request, params }) =>
        downtimeActionHandler(request, params.downtimeId, 'dismiss'),

      /**
       * DELETE /api/v1/status/downtimes/:downtimeId/dismiss
       * Undo Not an outage.
       */
      DELETE: async ({ request, params }) =>
        downtimeActionHandler(request, params.downtimeId, 'undo-dismiss'),
    },
  },
})
