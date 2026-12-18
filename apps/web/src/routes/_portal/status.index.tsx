import { useMemo, useState } from 'react'
import { createFileRoute, notFound, Link } from '@tanstack/react-router'
import { useSuspenseQuery, useInfiniteQuery } from '@tanstack/react-query'
import { useIntl, FormattedMessage } from 'react-intl'
import { RssIcon } from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/button'
import { PortalPageHeader } from '@/components/public/portal-page-header'
import { AreaMessages } from '@/components/shared/area-messages'
import { DEFAULT_LOCALE, loadAreaMessages } from '@/lib/shared/i18n'
import { publicStatusPageQueries, publicStatusHistoryQueries } from '@/lib/client/queries/status'
import { setPublicDocumentCacheHeaders } from '@/lib/server/functions/public-cache'
import {
  StatusHero,
  StatusComponentsList,
  StatusIncidentCard,
  StatusOverallUptime,
  SMALL_SCREEN_DAYS,
  StatusIncidentTimeline,
  StatusSubscribeButton,
  StatusSignInPrompt,
  useStatusSignInCouldGrantAccess,
  useRefreshStatusForViewer,
  useStatusFeedOffered,
  LIFECYCLE_STYLE,
  LIFECYCLE_LABEL,
  formatMaintenanceWindow,
  statusIncidentDate,
} from '@/components/portal/status'
import type { StatusComponentUptime } from '@/components/portal/status'
import { pageCanonical } from '@/lib/shared/section-links'

export const Route = createFileRoute('/_portal/status/')({
  loader: async ({ context }) => {
    if (typeof window === 'undefined') await setPublicDocumentCacheHeaders()
    // The status page's strings stay out of the catalog every other page
    // seeds; the page reads them with its data.
    const messagesPromise = loadAreaMessages(context.visitorLocale ?? DEFAULT_LOCALE, 'statusPage')
    // Loaded here, not imported above, so the status queries and their server
    // functions stay out of every page's script.
    const { publicStatusPageQueries: pageQueries } = await import('@/lib/client/queries/status')
    try {
      await context.queryClient.ensureQueryData(pageQueries.get())
    } catch {
      // Gated out (disabled, feature flag off, or audience denies this
      // viewer) — mirrors `changelog.$entryId.tsx`'s try/catch -> notFound(),
      // since `getStatusPageFn` explicitly 404s for both "gated" and
      // "genuinely unavailable" (Status Product Spec §4).
      throw notFound()
    }
    return {
      workspaceName: context.settings?.name ?? 'Quackback',
      canonicalUrl: pageCanonical('status', '/status', context),
      messages: await messagesPromise,
    }
  },
  head: ({ loaderData }) => {
    if (!loaderData) return {}
    const { workspaceName, canonicalUrl } = loaderData
    const title = `Status - ${workspaceName}`
    const description = `Live status and incident history for ${workspaceName}.`
    return {
      meta: [
        { title },
        { name: 'description', content: description },
        { property: 'og:title', content: title },
        { property: 'og:description', content: description },
        ...(canonicalUrl ? [{ property: 'og:url', content: canonicalUrl }] : []),
        { name: 'twitter:title', content: title },
        { name: 'twitter:description', content: description },
      ],
      links: canonicalUrl ? [{ rel: 'canonical', href: canonicalUrl }] : [],
    }
  },
  notFoundComponent: () => (
    <AreaMessages area="statusPage">
      <StatusPageNotFound />
    </AreaMessages>
  ),
  component: StatusPageRoute,
})

function StatusPageRoute() {
  const { messages } = Route.useLoaderData()
  return (
    <AreaMessages area="statusPage" messages={messages}>
      <StatusPage />
    </AreaMessages>
  )
}

function formatUtcDayLong(dateStr: string, locale: string): string {
  return new Date(`${dateStr}T00:00:00Z`).toLocaleDateString(locale, {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  })
}

function StatusPage() {
  const intl = useIntl()
  useRefreshStatusForViewer()
  const feedOffered = useStatusFeedOffered()
  const { data } = useSuspenseQuery(publicStatusPageQueries.get())
  const { snapshot, settings, uptime, responseTime } = data

  const uptimeByComponentId = useMemo(() => {
    const map = new Map<string, StatusComponentUptime>()
    for (const series of uptime ?? []) {
      map.set(series.componentId, series)
    }
    return map
  }, [uptime])
  const uptimeDays = Math.max(0, ...(uptime ?? []).map((s) => s.days.length))
  const responseTimeByComponentId = useMemo(
    () => new Map((responseTime ?? []).map((series) => [series.componentId, series.points])),
    [responseTime]
  )

  const lastUpdatedAt = useMemo(() => {
    const timestamps = [...snapshot.activeIncidents, ...snapshot.upcomingMaintenance].flatMap(
      (incident) => incident.updates.map((u) => u.createdAt)
    )
    if (timestamps.length === 0) return null
    return timestamps.reduce((latest, ts) => (ts > latest ? ts : latest))
  }, [snapshot])

  const [historyExpanded, setHistoryExpanded] = useState(false)
  const {
    data: historyPages,
    isSuccess: historyLoaded,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  } = useInfiniteQuery({
    ...publicStatusHistoryQueries.list(snapshot.recentWindow.start),
    enabled: historyExpanded,
  })
  const historyItems = historyPages?.pages.flatMap((page) => page.items) ?? []

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6">
      <PortalPageHeader
        size="large"
        title={intl.formatMessage({ id: 'portal.status.title', defaultMessage: 'Status' })}
        description={
          settings.pageDescription ??
          intl.formatMessage({
            id: 'portal.status.description',
            defaultMessage:
              'Live status for our services. Subscribe to get notified about incidents and maintenance.',
          })
        }
        action={
          <div className="flex items-center gap-2">
            <StatusSubscribeButton />
            {feedOffered && (
              <Button variant="outline" size="sm" asChild className="shrink-0 gap-1.5">
                <a href="/status/feed" target="_blank" rel="noopener noreferrer">
                  <RssIcon className="h-4 w-4" />
                  <span className="sr-only sm:not-sr-only">
                    {intl.formatMessage({
                      id: 'portal.status.rssFeed',
                      defaultMessage: 'RSS Feed',
                    })}
                  </span>
                </a>
              </Button>
            )}
          </div>
        }
        animate
        className="mb-6"
      />

      {/* Status-page convention: when something is active, the incident itself
          is the banner — no separate summary banner restating the outage. */}
      {snapshot.activeIncidents.length === 0 ? (
        <StatusHero status={snapshot.topLevel.status} lastUpdatedAt={lastUpdatedAt} />
      ) : (
        <section className="flex flex-col gap-3">
          {/* The cards are the banner, so the section's heading is for
              screen readers only: it keeps the cards' h3s under an h2. */}
          <h2 className="sr-only">
            <FormattedMessage
              id="portal.status.section.activeIncidents"
              defaultMessage="Active incidents and maintenance"
            />
          </h2>
          {snapshot.activeIncidents.map((incident) => (
            <StatusIncidentCard key={incident.id} incident={incident} />
          ))}
        </section>
      )}

      {snapshot.upcomingMaintenance.length > 0 && (
        <section className="mt-8">
          <h2 className="mb-2.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            <FormattedMessage
              id="portal.status.section.scheduledMaintenance"
              defaultMessage="Scheduled maintenance"
            />
          </h2>
          <div className="overflow-hidden rounded-lg border border-border/50 bg-card shadow-xs">
            <div className="divide-y divide-border/40">
              {snapshot.upcomingMaintenance.map((incident) => {
                const style = LIFECYCLE_STYLE[incident.status]
                const latestUpdate = incident.updates[incident.updates.length - 1]
                const start = new Date(incident.scheduledStartAt ?? incident.startedAt)
                return (
                  <div key={incident.id} className="flex gap-3.5 p-4 sm:p-5">
                    <div
                      aria-hidden="true"
                      className="grid h-11 min-w-11 shrink-0 grid-rows-[1.125rem_1fr] self-start overflow-hidden rounded-lg border border-border bg-card text-center font-semibold"
                    >
                      <div className="whitespace-nowrap bg-blue-100 px-1 text-[11px] leading-[1.125rem] tracking-wide text-blue-800 uppercase dark:bg-blue-400/15 dark:text-blue-200">
                        {start.toLocaleDateString(intl.locale, { month: 'short', timeZone: 'UTC' })}
                      </div>
                      <div className="grid place-items-center text-[15px] leading-none text-foreground tabular-nums">
                        {start.toLocaleDateString(intl.locale, { day: 'numeric', timeZone: 'UTC' })}
                      </div>
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-semibold">
                          <Link
                            to="/status/$incidentId"
                            params={{ incidentId: incident.id }}
                            className="hover:text-primary-ink"
                          >
                            {incident.title}
                          </Link>
                        </h3>
                        <span className={cnLifecycle(style.text)}>
                          {intl.formatMessage(LIFECYCLE_LABEL[incident.status])}
                        </span>
                      </div>
                      <p className="mt-1 text-[13px] text-muted-foreground">
                        {formatMaintenanceWindow(
                          incident.scheduledStartAt,
                          incident.scheduledEndAt,
                          intl.locale
                        )}
                        {latestUpdate && (
                          <>
                            {' · '}
                            <span>{latestUpdate.body}</span>
                          </>
                        )}
                      </p>
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        {incident.affectedComponents.map((component) => (
                          <span
                            key={component.id}
                            className="inline-flex items-center gap-1.5 rounded-full bg-muted/60 px-2 py-0.5 text-xs font-medium text-muted-foreground"
                          >
                            {component.name}
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        </section>
      )}

      <section className="mt-8">
        <div className="mb-2.5 flex items-baseline justify-between gap-3">
          <h2 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            <FormattedMessage
              id="portal.status.section.components"
              defaultMessage="Current status by service"
            />
          </h2>
          {uptimeDays > 0 && <UptimeRangeHeading days={uptimeDays} />}
        </div>
        <StatusComponentsList
          groups={snapshot.groups}
          ungroupedComponents={snapshot.ungroupedComponents}
          uptimeByComponentId={uptimeByComponentId}
          responseTimeByComponentId={responseTimeByComponentId}
        />
      </section>

      <section className="mt-8">
        <div className="mb-2.5 flex items-center justify-between">
          <h2 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            <FormattedMessage
              id="portal.status.section.recentIncidents"
              defaultMessage="Recent incidents"
            />
          </h2>
          {!historyExpanded && (
            <button
              type="button"
              onClick={() => setHistoryExpanded(true)}
              className="text-xs font-medium text-muted-foreground underline underline-offset-4 hover:text-foreground"
            >
              <FormattedMessage
                id="portal.status.section.history"
                defaultMessage="Incident history →"
              />
            </button>
          )}
        </div>

        {/* Only days with an incident are listed, so a quiet window is an
            empty list, not a run of empty days. */}
        {snapshot.recentIncidents.length === 0 ? (
          <p className="text-[13px] text-muted-foreground">
            <FormattedMessage
              id="portal.status.noRecentIncidents"
              defaultMessage="No incidents in the last {days} days."
              values={{ days: snapshot.recentWindow.days }}
            />
          </p>
        ) : (
          <div className="divide-y divide-border/40">
            {snapshot.recentIncidents.map((day) => (
              <div key={day.date} className="py-3.5 first:pt-0">
                <p className="mb-1.5 text-[13px] font-semibold text-muted-foreground">
                  {formatUtcDayLong(day.date, intl.locale)}
                </p>
                <div className="flex flex-col gap-3.5">
                  {day.incidents.map((incident) => (
                    <div key={incident.id}>
                      <h3 className="text-sm font-semibold">
                        <Link
                          to="/status/$incidentId"
                          params={{ incidentId: incident.id }}
                          className="hover:text-primary-ink"
                        >
                          {incident.title}
                        </Link>
                      </h3>
                      <StatusIncidentTimeline
                        updates={incident.updates}
                        compact
                        className="mt-1.5"
                      />
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}

        {historyExpanded && historyItems.length > 0 && (
          <div className="mt-4 flex flex-col gap-3.5 border-t border-border/40 pt-4">
            {historyItems.map((incident) => (
              <div key={incident.id}>
                <p className="text-xs text-muted-foreground">
                  {new Date(statusIncidentDate(incident)).toLocaleDateString(intl.locale, {
                    month: 'long',
                    day: 'numeric',
                    year: 'numeric',
                    timeZone: 'UTC',
                  })}
                </p>
                <h3 className="text-sm font-semibold">
                  <Link
                    to="/status/$incidentId"
                    params={{ incidentId: incident.id }}
                    className="hover:text-primary-ink"
                  >
                    {incident.title}
                  </Link>
                </h3>
                <StatusIncidentTimeline updates={incident.updates} compact className="mt-1.5" />
              </div>
            ))}
          </div>
        )}

        {historyExpanded && historyLoaded && historyItems.length === 0 && !hasNextPage && (
          <p className="mt-4 border-t border-border/40 pt-4 text-[13px] text-muted-foreground">
            <FormattedMessage
              id="portal.status.history.empty"
              defaultMessage="No earlier incidents."
            />
          </p>
        )}

        {historyExpanded && hasNextPage && (
          <div className="mt-4 flex justify-center">
            <Button
              variant="outline"
              size="sm"
              onClick={() => fetchNextPage()}
              disabled={isFetchingNextPage}
            >
              {isFetchingNextPage ? (
                <FormattedMessage
                  id="portal.status.history.loadingMore"
                  defaultMessage="Loading..."
                />
              ) : (
                <FormattedMessage id="portal.status.history.loadMore" defaultMessage="Load more" />
              )}
            </Button>
          </div>
        )}
      </section>

      <StatusOverallUptime series={uptime ?? []} className="mt-6" />
    </div>
  )
}

/** "Uptime, last 90 days" over the bars, "last 30 days" on a phone, where the
 *  bars show 30: switched by CSS, so the cached page is right at any width. */
function UptimeRangeHeading({ days }: { days: number }) {
  const intl = useIntl()
  const label = (count: number) =>
    intl.formatMessage(
      { id: 'portal.status.uptime.heading', defaultMessage: 'Uptime, last {days} days' },
      { days: count }
    )
  const small = Math.min(days, SMALL_SCREEN_DAYS)
  return (
    <p className="text-xs text-muted-foreground">
      {small < days ? (
        <>
          <span className="sm:hidden">{label(small)}</span>
          <span className="hidden sm:inline">{label(days)}</span>
        </>
      ) : (
        label(days)
      )}
    </p>
  )
}

function cnLifecycle(textClass: string): string {
  return `text-[11px] font-semibold uppercase tracking-wide ${textClass}`
}

function StatusPageNotFound() {
  // Gated pages 404 like missing ones; a signed-out visitor who could get in
  // by signing in is told so instead.
  const signInCouldGrantAccess = useStatusSignInCouldGrantAccess()
  if (signInCouldGrantAccess) {
    return (
      <div className="mx-auto max-w-6xl w-full px-4 sm:px-6 py-16 text-center">
        <StatusSignInPrompt />
      </div>
    )
  }
  return (
    <div className="mx-auto max-w-6xl w-full px-4 sm:px-6 py-16 text-center">
      <h1 className="text-2xl font-bold mb-2">
        <FormattedMessage
          id="portal.status.notFound.title"
          defaultMessage="Status page not available"
        />
      </h1>
      <p className="text-muted-foreground mb-6">
        <FormattedMessage
          id="portal.status.notFound.description"
          defaultMessage="This status page isn't published, or you don't have access to view it."
        />
      </p>
      <Link to="/" className="text-sm font-medium text-primary-ink hover:underline">
        <FormattedMessage id="portal.status.notFound.backLink" defaultMessage="Go home" />
      </Link>
    </div>
  )
}
