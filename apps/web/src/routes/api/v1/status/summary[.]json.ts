import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/api/v1/status/summary.json')({
  server: {
    handlers: {
      /**
       * GET /api/v1/status/summary.json
       * The public status page as data, no API key needed: overall status
       * and uptime, each service by its Name on status page with its status
       * and uptime, what is happening now, and scheduled maintenance. It
       * shows what an anonymous visitor's status page shows, whoever asks
       * (like the badge): services narrowed to segments never appear,
       * hidden monitors never do, and an incident appears only once it is
       * posted. A page that is not public answers 404.
       *
       * Every reader gets the same answer, so it may sit in a shared cache
       * and outlive an origin outage, and a cached copy is never a
       * signed-in reader's view.
       */
      GET: async () => {
        const [
          { resolveAnonymousStatusPageGate },
          { getPublicStatusSummary },
          { serializePublicIncident },
          { successResponse, notFoundResponse },
          { PUBLIC_CACHE_CONTROL },
          { getSectionOrigins },
          { sectionUrl },
          { getSettingsBrandingData },
          { ANONYMOUS_ACTOR },
        ] = await Promise.all([
          import('@/lib/server/functions/status'),
          import('@/lib/server/domains/status/status.public-summary'),
          import('./-serialize'),
          import('@/lib/server/domains/api/responses'),
          import('@/lib/server/functions/public-cache'),
          import('@/lib/server/domains/settings/section-links'),
          import('@/lib/shared/section-links'),
          import('@/lib/server/settings-utils'),
          import('@/lib/server/policy/types'),
        ])

        const withCache = (response: Response) => {
          response.headers.set('Cache-Control', PUBLIC_CACHE_CONTROL)
          response.headers.set('Vary', 'Cookie, Authorization')
          response.headers.set('Access-Control-Allow-Origin', '*')
          return response
        }

        if (!(await resolveAnonymousStatusPageGate())) {
          return withCache(notFoundResponse('Status page'))
        }

        const [summary, origins, branding] = await Promise.all([
          getPublicStatusSummary(ANONYMOUS_ACTOR),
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
