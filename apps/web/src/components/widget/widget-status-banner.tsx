import { useCallback } from 'react'
import { queryOptions, useQuery } from '@tanstack/react-query'
import { FormattedMessage, useIntl } from 'react-intl'
import { ChevronRightIcon } from '@heroicons/react/24/solid'
import { widgetGetStatusBannerFn } from '@/lib/server/functions/widget/status'
import { generateOneTimeToken, getWidgetAuthHeaders } from '@/lib/client/widget-auth'
import { widgetQueryKeys } from '@/lib/client/hooks/use-widget-vote'
import { useSectionLinks } from '@/lib/client/hooks/use-root-context'
import { sendToHost } from '@/lib/client/widget-bridge'
import { IMPACT_LABEL, IMPACT_STYLE } from '@/components/portal/status/status-colors'
import { cn } from '@/lib/shared/utils'
import { widgetSectionUrl } from './build-portal-url'
import { useWidgetAuth } from './widget-auth-provider'

/** How often a shown banner checks for a newer update or a resolution. */
const REFRESH_WHILE_SHOWN_MS = 60 * 1000

/** The visitor's status banner (Bearer + sessionVersion): identifying can
 *  reveal an incident on a service gated to a segment. */
export function widgetStatusBannerQuery(sessionVersion: number) {
  return queryOptions({
    queryKey: widgetQueryKeys.statusBanner.bySession(sessionVersion),
    queryFn: () => widgetGetStatusBannerFn({ headers: getWidgetAuthHeaders() }),
    staleTime: 60 * 1000,
    // Only a banner on screen polls; a quiet Home reads again when it next
    // mounts with stale data.
    refetchInterval: (query) => (query.state.data ? REFRESH_WHILE_SHOWN_MS : false),
  })
}

/**
 * The status banner at the top of the messenger Home: the most severe
 * incident or maintenance in progress the visitor can see on the status page,
 * with its impact, title, latest update and when it was updated, plus a count
 * of the others. Renders nothing when all is well or the status page is off
 * or closed to this visitor.
 */
export function WidgetStatusBanner() {
  const intl = useIntl()
  const { sessionVersion, isIdentified, canPortalHandoff } = useWidgetAuth()
  const sectionLinks = useSectionLinks()
  const { data: banner } = useQuery(widgetStatusBannerQuery(sessionVersion))

  const incidentId = banner?.incident.id
  const handleViewStatus = useCallback(async () => {
    if (!incidentId) return
    const handoff = isIdentified && canPortalHandoff
    const ott = handoff ? await generateOneTimeToken() : null
    const url = widgetSectionUrl({
      origin: window.location.origin,
      section: 'status',
      path: `/status/${incidentId}`,
      origins: sectionLinks?.origins,
      isIdentified: handoff,
      ott,
    })
    sendToHost({ type: 'quackback:navigate', url })
  }, [incidentId, isIdentified, canPortalHandoff, sectionLinks])

  if (!banner) return null
  const { incident, moreCount } = banner
  const impactStyle = IMPACT_STYLE[incident.impact]
  const updatedAt = intl.formatTime(incident.updatedAt, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: 'UTC',
  })

  return (
    <section
      aria-label={intl.formatMessage({
        id: 'widget.status.banner.label',
        defaultMessage: 'Service status',
      })}
      className="rounded-2xl border border-border/60 bg-card p-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span
          className={cn(
            'inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium',
            impactStyle.soft,
            impactStyle.text
          )}
        >
          {intl.formatMessage(IMPACT_LABEL[incident.impact])}
        </span>
        {moreCount > 0 && (
          <span className="text-xs text-muted-foreground">
            <FormattedMessage
              id="widget.status.banner.more"
              defaultMessage="+{count} more"
              values={{ count: moreCount }}
            />
          </span>
        )}
      </div>
      <p className="mt-2 text-sm font-semibold leading-snug text-foreground">{incident.title}</p>
      {incident.latestUpdate && (
        <p className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
          {incident.latestUpdate}
        </p>
      )}
      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="text-[11px] text-muted-foreground/70">
          <FormattedMessage
            id="widget.status.banner.updated"
            defaultMessage="Updated {time} UTC"
            values={{ time: <time dateTime={incident.updatedAt}>{updatedAt}</time> }}
          />
        </span>
        <button
          type="button"
          onClick={() => void handleViewStatus()}
          className="inline-flex items-center gap-0.5 text-xs font-medium text-primary-ink hover:underline"
        >
          <FormattedMessage id="widget.status.banner.view" defaultMessage="View status" />
          <ChevronRightIcon className="h-3.5 w-3.5 rtl:rotate-180" />
        </button>
      </div>
    </section>
  )
}
