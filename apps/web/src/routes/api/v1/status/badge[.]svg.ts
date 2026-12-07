import { createFileRoute } from '@tanstack/react-router'
import type { StatusUptimeRange } from '@/lib/shared/status-uptime'

/** `?uptime=` values, as a reader writes them. */
const UPTIME_PARAM = new Map<string, StatusUptimeRange>([
  ['24h', 'h24'],
  ['7d', 'd7'],
  ['30d', 'd30'],
  ['90d', 'd90'],
])

export const Route = createFileRoute('/api/v1/status/badge.svg')({
  server: {
    handlers: {
      /**
       * GET /api/v1/status/badge.svg
       * A status badge to embed anywhere: the whole status page's state, or
       * one monitor's with `?monitor=<id>`, as Up, Issues, Down or Unknown,
       * and its uptime with `?uptime=24h|7d|30d|90d`. It always shows what
       * an anonymous visitor's page shows, whoever asks, so every response
       * may sit in a shared cache: a closed page, and a monitor that is
       * hidden, narrowed to segments, or missing, all read Unknown alike.
       */
      GET: async ({ request }) => {
        const [
          { resolveAnonymousStatusPageGate },
          { getStatusBadge, UNKNOWN_STATUS_BADGE },
          { renderStatusBadge },
          { PUBLIC_CACHE_CONTROL },
        ] = await Promise.all([
          import('@/lib/server/functions/status'),
          import('@/lib/server/domains/status/status.public-summary'),
          import('@/lib/server/domains/status/status.badge'),
          import('@/lib/server/functions/public-cache'),
        ])

        const params = new URL(request.url).searchParams
        const monitorId = params.get('monitor')
        const range = UPTIME_PARAM.get(params.get('uptime') ?? '') ?? null

        const badge = (await resolveAnonymousStatusPageGate())
          ? await getStatusBadge(monitorId || null, range)
          : UNKNOWN_STATUS_BADGE

        return new Response(renderStatusBadge(badge), {
          headers: {
            'Content-Type': 'image/svg+xml; charset=utf-8',
            'Cache-Control': PUBLIC_CACHE_CONTROL,
            // An image, never a document: nothing in it may run.
            'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
            'X-Content-Type-Options': 'nosniff',
            'Access-Control-Allow-Origin': '*',
          },
        })
      },
    },
  },
})
