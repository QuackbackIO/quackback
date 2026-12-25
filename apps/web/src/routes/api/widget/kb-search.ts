import { openHelpCenterLocales } from '@/lib/shared/help-center-url'
import { createFileRoute } from '@tanstack/react-router'
import {
  isFeatureEnabled,
  getHelpCenterConfig,
} from '@/lib/server/domains/settings/settings.service'
import {
  hybridSearchForLocale,
  resolveSearchLocale,
} from '@/lib/server/domains/help-center/help-center-search.service'
import {
  enforcePerIpLimit,
  widgetCorsHeaders,
  widgetJsonError,
} from '@/lib/server/widget/public-endpoint'
import { resolveWidgetViewer } from '@/lib/server/widget/widget-viewer'
import { isPortalOpenToRequest } from '@/lib/server/widget/portal-gate'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'widget-kb-search' })

/** Generous per-IP allowance: typing in the search box fires many requests. */
export const KB_SEARCH_RATE_LIMIT = 60
const RATE_WINDOW_SECONDS = 60

export async function handleKbSearch({ request }: { request: Request }): Promise<Response> {
  if (!(await isFeatureEnabled('helpCenter')) || !(await isPortalOpenToRequest())) {
    return widgetJsonError(404, 'NOT_FOUND', 'Knowledge base not found')
  }

  const url = new URL(request.url)
  const q = url.searchParams.get('q')?.trim()
  const limit = Math.min(Number(url.searchParams.get('limit')) || 10, 20)

  if (!q) {
    return Response.json({ data: { articles: [] } }, { headers: widgetCorsHeaders() })
  }

  const limited = await enforcePerIpLimit(request, {
    keyPrefix: 'kbsearch',
    limit: KB_SEARCH_RATE_LIMIT,
    windowSeconds: RATE_WINDOW_SECONDS,
    message: 'Too many searches, slow down',
  })
  if (limited) return limited

  try {
    // The widget passes its own UI locale through (domains/languages §2); an
    // unrecognized or not-enabled locale silently falls back to default
    // rather than searching an empty translation table.
    const requestedLocale = url.searchParams.get('locale') ?? undefined
    const config = await getHelpCenterConfig()
    const locale = resolveSearchLocale(
      requestedLocale,
      openHelpCenterLocales(config.locales),
      config.locales.default
    )
    // Identified widget users see segment-gated categories they belong to;
    // unidentified callers stay anonymous (only ungated content).
    const viewer = await resolveWidgetViewer()
    const results = await hybridSearchForLocale(q, locale, limit, viewer)

    const articles = results.map((a) => ({
      id: a.id,
      urlId: a.urlId,
      slug: a.slug,
      title: a.title,
      content: a.content?.slice(0, 200) ?? '',
      category: { id: a.categoryId, slug: a.categorySlug, name: a.categoryName },
    }))

    return Response.json({ data: { articles } }, { headers: widgetCorsHeaders() })
  } catch (error) {
    log.error({ err: error }, 'kb search failed')
    return widgetJsonError(500, 'SERVER_ERROR', 'Search failed')
  }
}

export const Route = createFileRoute('/api/widget/kb-search')({
  server: {
    handlers: {
      GET: handleKbSearch,
    },
  },
})
