import { createFileRoute } from '@tanstack/react-router'
import { downtimeActionHandler } from '../-downtime-handlers'

export const Route = createFileRoute('/api/v1/status/downtimes/$downtimeId/past-incident')({
  server: {
    handlers: {
      /**
       * POST /api/v1/status/downtimes/:downtimeId/past-incident
       * Post a Not posted incident that already recovered, as a resolved past incident.
       */
      POST: async ({ request, params }) =>
        downtimeActionHandler(request, params.downtimeId, 'past-incident'),
    },
  },
})
