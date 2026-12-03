import { createFileRoute } from '@tanstack/react-router'

/**
 * The HTTP interface for a prober in another place: one POST per backend
 * method (`domains/status/prober/prober-api.ts`).
 */
export const Route = createFileRoute('/api/internal/prober/$method')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const { proberApi } = await import('@/lib/server/domains/status/prober/prober-api')
        return (await proberApi()).handle(params.method, request)
      },
    },
  },
})
