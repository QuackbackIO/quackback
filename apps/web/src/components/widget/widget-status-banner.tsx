import { useCallback, useEffect, useMemo, useReducer } from 'react'
import { queryOptions, useQuery } from '@tanstack/react-query'
import { FormattedMessage, useIntl } from 'react-intl'
import { ChevronRightIcon, XMarkIcon } from '@heroicons/react/24/solid'
import { widgetGetStatusBannerFn } from '@/lib/server/functions/widget/status'
import { generateOneTimeToken, getWidgetAuthHeaders } from '@/lib/client/widget-auth'
import { widgetQueryKeys } from '@/lib/client/hooks/use-widget-vote'
import { useSectionLinks } from '@/lib/client/hooks/use-root-context'
import { sendToHost } from '@/lib/client/widget-bridge'
import { IMPACT_LABEL, IMPACT_STYLE } from '@/components/portal/status/status-colors'
import { cn } from '@/lib/shared/utils'
import { widgetSectionUrl } from './build-portal-url'
import { useWidgetAuth } from './widget-auth-provider'
import { seenScope } from './seen-scope'
import {
  STATUS_BANNER_DISMISSED_EVENT,
  dismissStatusBannerItem,
  isStatusBannerDismissedKey,
  readStatusBannerDismissals,
  undismissedStatusItems,
} from './status-banner-dismissal'

/** How often a shown banner checks for a newer update or a resolution. */
const REFRESH_WHILE_SHOWN_MS = 60 * 1000

/** The visitor's status banner (Bearer + sessionVersion): identifying can
 *  reveal an incident on a service gated to a segment. */
export function widgetStatusBannerQuery(sessionVersion: number) {
  return queryOptions({
    queryKey: widgetQueryKeys.statusBanner.bySession(sessionVersion),
    queryFn: () => widgetGetStatusBannerFn({ headers: getWidgetAuthHeaders() }),
    staleTime: 60 * 1000,
    // Only while something is active does the banner poll, so a dismissed
    // item returns on its next update; a quiet Home reads again when it next
    // mounts with stale data.
    refetchInterval: (query) => (query.state.data ? REFRESH_WHILE_SHOWN_MS : false),
  })
}

/** The visitor's dismissals, re-read when this or another tab changes them.
 *  A null scope (identity still settling) reads as none. */
function useStatusBannerDismissals(scope: string | null): ReadonlySet<string> {
  const [version, reread] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || isStatusBannerDismissedKey(e.key)) reread()
    }
    window.addEventListener(STATUS_BANNER_DISMISSED_EVENT, reread)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(STATUS_BANNER_DISMISSED_EVENT, reread)
      window.removeEventListener('storage', onStorage)
    }
  }, [])
  return useMemo(
    () => (scope === null ? new Set<string>() : readStatusBannerDismissals(scope)),
    // version is the re-read trigger: storage is not React state.
    [scope, version]
  )
}

/**
 * The status banner at the top of the messenger Home: the most severe
 * incident or maintenance in progress the visitor can see on the status page
 * and has not dismissed, with its impact, title, latest update and when it
 * was updated, plus a count of the others. A dismissed item returns when it
 * gets a new update. Renders nothing when all is well, the status page or
 * its banner is off or closed to this visitor, or everything is dismissed.
 */
export function WidgetStatusBanner() {
  const intl = useIntl()
  const { sessionVersion, isIdentified, canPortalHandoff, user, identityResolved } = useWidgetAuth()
  const sectionLinks = useSectionLinks()
  const { data } = useQuery(widgetStatusBannerQuery(sessionVersion))
  const scope = seenScope(user, identityResolved)
  const dismissed = useStatusBannerDismissals(scope)

  const active = data?.items ?? []
  const shown = undismissedStatusItems(active, dismissed)
  const incident = shown[0]
  const moreCount = shown.length - 1

  const incidentId = incident?.id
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

  if (!incident) return null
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
        {/* Dismissals are kept per visitor, so not offered until the widget
            knows who the visitor is. */}
        {scope !== null && (
          <button
            type="button"
            onClick={() => dismissStatusBannerItem(scope, incident, active)}
            aria-label={intl.formatMessage({
              id: 'widget.status.banner.dismiss',
              defaultMessage: 'Dismiss',
            })}
            className="-me-1 ms-auto rounded-md p-1 text-muted-foreground/60 transition-colors hover:bg-accent hover:text-foreground"
          >
            <XMarkIcon className="h-3.5 w-3.5" />
          </button>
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
