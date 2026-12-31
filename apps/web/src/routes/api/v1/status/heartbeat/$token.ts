import { createFileRoute } from '@tanstack/react-router'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'status-heartbeat-ping' })

/**
 * A heartbeat ping. The token in the path is the only credential: no API
 * key, no session. Answered with an empty body: 200 when the token names a
 * heartbeat monitor (including a ping inside the throttle window, which is
 * not stored), 404 for anything else, malformed or not, and 429 when the
 * sender has guessed too many tokens that name no monitor or the token cannot
 * be checked yet, as for one issued a moment ago (try again after
 * `Retry-After`). The request body is never read. GET is accepted for cron
 * jobs and simple clients, but a link preview or unfurl that fetches the URL
 * records a ping too: prefer POST or HEAD.
 */
async function ping(request: Request, token: string): Promise<Response> {
  try {
    const [{ acceptHeartbeatPing }, { getClientIp }] = await Promise.all([
      import('@/lib/server/domains/status/status.heartbeat'),
      import('@/lib/server/domains/api/rate-limit'),
    ])
    const outcome = await acceptHeartbeatPing(token, new Date(), getClientIp(request))
    if (outcome === 'limited') {
      return new Response(null, {
        status: 429,
        headers: { 'Cache-Control': 'no-store', 'Retry-After': '5' },
      })
    }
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
      GET: async ({ request, params }) => ping(request, params.token),
      POST: async ({ request, params }) => ping(request, params.token),
      HEAD: async ({ request, params }) => ping(request, params.token),
    },
  },
})
