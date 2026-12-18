import { createFileRoute } from '@tanstack/react-router'
import { listStatusComponentsHandler, createStatusComponentHandler } from '../-service-handlers'

// The main monitor resource. `/status/services` and `/status/components`
// delegate to the same handlers.
export const Route = createFileRoute('/api/v1/status/monitors/')({
  server: {
    handlers: {
      /**
       * GET /api/v1/status/monitors
       */
      GET: async ({ request }) => listStatusComponentsHandler({ request }),

      /**
       * POST /api/v1/status/monitors
       */
      POST: async ({ request }) => createStatusComponentHandler({ request }),
    },
  },
})
