import { createFileRoute } from '@tanstack/react-router'
import { rotatePingUrlHandler } from '../-service-handlers'

export const Route = createFileRoute('/api/v1/status/monitors/$monitorId/ping-url')({
  server: {
    handlers: {
      /**
       * POST /api/v1/status/monitors/:monitorId/ping-url
       * Rotate a Heartbeat monitor's ping URL.
       */
      POST: async ({ request, params }) =>
        rotatePingUrlHandler({ request, id: params.monitorId, noun: 'monitor' }),
    },
  },
})
