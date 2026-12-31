import { createFileRoute } from '@tanstack/react-router'
import { listDowntimesHandler } from '../-downtime-handlers'

export const Route = createFileRoute('/api/v1/status/monitors/$monitorId/downtimes')({
  server: {
    handlers: {
      /**
       * GET /api/v1/status/monitors/:monitorId/downtimes
       * The monitor's downtimes, newest first: Not posted (with the draft),
       * posted and dismissed.
       */
      GET: async ({ request, params }) => listDowntimesHandler(request, params.monitorId),
    },
  },
})
