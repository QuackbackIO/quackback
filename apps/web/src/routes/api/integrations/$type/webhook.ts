import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/api/integrations/$type/webhook')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const { handleInboundWebhook } =
          await import('@/lib/server/integrations/inbound-webhook-handler')
        return handleInboundWebhook(request, params.type)
      },
      // Some providers check the callback URL with HEAD before creating a webhook.
      HEAD: async ({ request, params }) => {
        const { handleInboundWebhook } =
          await import('@/lib/server/integrations/inbound-webhook-handler')
        return handleInboundWebhook(request, params.type)
      },
    },
  },
})
