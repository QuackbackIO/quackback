import { createFileRoute } from '@tanstack/react-router'
import { downtimeActionHandler } from '../-downtime-handlers'

export const Route = createFileRoute('/api/v1/status/downtimes/$downtimeId/post')({
  server: {
    handlers: {
      /**
       * POST /api/v1/status/downtimes/:downtimeId/post
       * Post a Not posted incident now, while the monitor is still down.
       */
      POST: async ({ request, params }) =>
        downtimeActionHandler(request, params.downtimeId, 'post'),
    },
  },
})
