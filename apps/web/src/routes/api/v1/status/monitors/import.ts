import { createFileRoute } from '@tanstack/react-router'
import { importMonitorsHandler } from '../-service-handlers'

export const Route = createFileRoute('/api/v1/status/monitors/import')({
  server: {
    handlers: {
      /**
       * POST /api/v1/status/monitors/import
       * Check a CSV or JSON file of monitors and, unless dryRun, create them.
       */
      POST: async ({ request }) => importMonitorsHandler({ request }),
    },
  },
})
