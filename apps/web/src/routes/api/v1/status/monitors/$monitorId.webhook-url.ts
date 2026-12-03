import { createFileRoute } from '@tanstack/react-router'
import { rotateWebhookUrlHandler } from '../-service-handlers'

export const Route = createFileRoute('/api/v1/status/monitors/$monitorId/webhook-url')({
  server: {
    handlers: {
      /**
       * POST /api/v1/status/monitors/:monitorId/webhook-url
       * Rotate an Inbound alert monitor's webhook URL.
       */
      POST: async ({ request, params }) =>
        rotateWebhookUrlHandler({ request, id: params.monitorId, noun: 'monitor' }),
    },
  },
})
