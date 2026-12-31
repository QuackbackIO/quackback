import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'

const deviceSchema = z.object({
  /** Untrusted opaque token from host-page storage; length-capped. */
  deviceId: z.string().min(1).max(128),
})

/**
 * Links the caller's durable device id to their widget session's principal
 * (visitor analytics layer 2). Called by the widget iframe (same-origin)
 * with the session Bearer once a device id and a session both exist; covers
 * the identified and anonymous-mint paths alike. Fire-and-forget: invalid
 * input is dropped with 204, only a missing session is signaled. A browser that
 * asks not to be tracked is never linked: a site can still run an older copy of
 * the SDK that hands the frame an id anyway.
 */
export const Route = createFileRoute('/api/widget/device')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const { requestOptedOut } = await import('@/lib/server/domains/analytics/opt-out')
          if (requestOptedOut(request)) return new Response(null, { status: 204 })

          const { getWidgetSession } = await import('@/lib/server/functions/widget-auth')
          const auth = await getWidgetSession()
          if (!auth) return new Response(null, { status: 401 })

          const parsed = deviceSchema.safeParse(await request.json())
          if (!parsed.success) return new Response(null, { status: 204 })

          const { linkDeviceToPrincipal } =
            await import('@/lib/server/domains/analytics/device-link.service')
          await linkDeviceToPrincipal(parsed.data.deviceId, auth.principal.id)
          return new Response(null, { status: 204 })
        } catch {
          return new Response(null, { status: 204 })
        }
      },
    },
  },
})
