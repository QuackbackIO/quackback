import { createFileRoute } from '@tanstack/react-router'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'status-heartbeat-ping' })

/**
 * A heartbeat ping. The token in the path is the only credential: no API
 * key, no session. Answered with an empty body: 200 when the token names a
 * heartbeat monitor (including a ping inside the throttle window, which is
 * not stored), 404 for anything else, malformed or not. The request body is
 * never read.
 */
async function ping(token: string): Promise<Response> {
  try {
    const { acceptHeartbeatPing } = await import('@/lib/server/domains/status/status.heartbeat')
    const outcome = await acceptHeartbeatPing(token)
    return new Response(null, {
      status: outcome === 'unknown' ? 404 : 200,
      headers: { 'Cache-Control': 'no-store' },
    })
  } catch (err) {
    log.error({ err }, 'heartbeat ping failed')
    return new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } })
  }
}

export const Route = createFileRoute('/api/v1/status/heartbeat/$token')({
  server: {
    handlers: {
      /**
       * GET, POST or HEAD /api/v1/status/heartbeat/:token
       * Record a ping for the heartbeat monitor the token belongs to.
       */
      GET: async ({ params }) => ping(params.token),
      POST: async ({ params }) => ping(params.token),
      HEAD: async ({ params }) => ping(params.token),
    },
  },
})
