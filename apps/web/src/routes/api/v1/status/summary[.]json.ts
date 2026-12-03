import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/api/v1/status/summary.json')({
  server: {
    handlers: {
      /**
       * GET /api/v1/status/summary.json
       * The public status page as data, no API key needed: overall status
       * and uptime, each service by its Name on status page with its status
       * and uptime, what is happening now, and scheduled maintenance. It
       * shows exactly what the caller's status page shows, so services
       * narrowed to segments appear only for a visitor in them, hidden
       * monitors never do, and an incident appears only once it is posted.
       * A page the caller may not see answers 404.
       *
       * Every anonymous reader gets the same answer, so theirs may sit in a
       * shared cache and outlive an origin outage. A reader with a session
       * or token may see more, so theirs stays private.
       */
      GET: async ({ request }) => {
        const [
          { resolveStatusPageGate },
          { getPublicStatusSummary },
          { serializePublicIncident },
          { successResponse, notFoundResponse },
          { PUBLIC_CACHE_CONTROL, isAnonymousRequest },
          { getSectionOrigins },
          { sectionUrl },
          { getSettingsBrandingData },
        ] = await Promise.all([
          import('@/lib/server/functions/status'),
          import('@/lib/server/domains/status/status.public-summary'),
          import('./-serialize'),
          import('@/lib/server/domains/api/responses'),
          import('@/lib/server/functions/public-cache'),
          import('@/lib/server/domains/settings/section-links'),
          import('@/lib/shared/section-links'),
          import('@/lib/server/settings-utils'),
        ])

        const withCache = (response: Response) => {
          response.headers.set(
            'Cache-Control',
            isAnonymousRequest(request.headers) ? PUBLIC_CACHE_CONTROL : 'private, max-age=60'
          )
          response.headers.set('Vary', 'Cookie, Authorization')
          response.headers.set('Access-Control-Allow-Origin', '*')
          return response
        }

        const gate = await resolveStatusPageGate()
        if (!gate.available) return withCache(notFoundResponse('Status page'))

        const [summary, origins, branding] = await Promise.all([
          getPublicStatusSummary(gate.actor),
          getSectionOrigins(),
          getSettingsBrandingData(),
        ])
        return withCache(
          successResponse({
            page: {
              name: branding?.name || 'Status',
              url: sectionUrl('status', '/status', origins),
            },
            status: summary.status,
            uptime: summary.uptime,
            components: summary.components,
            activeIncidents: summary.activeIncidents.map(serializePublicIncident),
            scheduledMaintenance: summary.scheduledMaintenance.map(serializePublicIncident),
          })
        )
      },
    },
  },
})
