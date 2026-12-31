import { createFileRoute } from '@tanstack/react-router'
import { downtimeActionHandler } from '../-downtime-handlers'

export const Route = createFileRoute('/api/v1/status/downtimes/$downtimeId/snooze')({
  server: {
    handlers: {
      /**
       * POST /api/v1/status/downtimes/:downtimeId/snooze
       * Snooze a Not posted incident until a time: it posts then if the monitor is still down.
       */
      POST: async ({ request, params }) =>
        downtimeActionHandler(request, params.downtimeId, 'snooze'),
    },
  },
})
