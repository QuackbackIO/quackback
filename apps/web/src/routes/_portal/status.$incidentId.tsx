import { createFileRoute, notFound } from '@tanstack/react-router'
import { useSuspenseQuery } from '@tanstack/react-query'
import { FormattedMessage, useIntl } from 'react-intl'
import { cn } from '@/lib/shared/utils'
import { publicStatusIncidentQueries } from '@/lib/client/queries/status'
import { setPublicDocumentCacheHeaders } from '@/lib/server/functions/public-cache'
import {
  StatusIncidentTimeline,
  StatusIncidentTiming,
  StatusSubscribeButton,
  StatusIncidentFollowButton,
  StatusSignInPrompt,
  useStatusFeedOffered,
  useStatusSignInCouldGrantAccess,
  useRefreshStatusForViewer,
  IMPACT_STYLE,
  IMPACT_LABEL,
  COMPONENT_STATUS_STYLE,
  COMPONENT_STATUS_LABEL,
  LIFECYCLE_STYLE,
  LIFECYCLE_LABEL,
} from '@/components/portal/status'
import { BackLink } from '@/components/ui/back-link'
import { AreaMessages } from '@/components/shared/area-messages'
import { DEFAULT_LOCALE, loadAreaMessages } from '@/lib/shared/i18n'
import type { StatusIncidentId } from '@quackback/ids'
import { pageCanonical } from '@/lib/shared/section-links'
import { realEmail } from '@/lib/shared/anonymous-email'
import { useSessionContext } from '@/lib/client/hooks/use-root-context'

export const Route = createFileRoute('/_portal/status/$incidentId')({
  loader: async ({ context, params }) => {
    if (typeof window === 'undefined') await setPublicDocumentCacheHeaders()
    const incidentId = params.incidentId as StatusIncidentId
    // The status page's strings stay out of the catalog every other page
    // seeds; the page reads them with its data.
    const messagesPromise = loadAreaMessages(context.visitorLocale ?? DEFAULT_LOCALE, 'statusPage')

    // Loaded here, not imported above, so the status queries and their server
    // functions stay out of every page's script.
    const { publicStatusIncidentQueries: incidentQueries } =
      await import('@/lib/client/queries/status')
    let incident
    try {
      incident = await context.queryClient.ensureQueryData(incidentQueries.detail(incidentId))
    } catch {
      // Gated out or genuinely missing — `getStatusIncidentPublicFn` 404s the
      // same way for both, matching `changelog.$entryId.tsx`'s convention.
      throw notFound()
    }

    return {
      incidentId,
      incidentTitle: incident.title,
      workspaceName: context.settings?.name ?? 'Quackback',
      canonicalUrl: pageCanonical('status', `/status/${incidentId}`, context),
      messages: await messagesPromise,
    }
  },
  head: ({ loaderData }) => {
    if (!loaderData) return {}
    const { incidentTitle, workspaceName, canonicalUrl } = loaderData
    const title = `${incidentTitle} - ${workspaceName} Status`
    const description = `${incidentTitle}. A status update from ${workspaceName}.`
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
      <StatusIncidentNotFound />
    </AreaMessages>
  ),
  component: StatusIncidentRoute,
})

function StatusIncidentRoute() {
  const { messages } = Route.useLoaderData()
  return (
    <AreaMessages area="statusPage" messages={messages}>
      <StatusIncidentPage />
    </AreaMessages>
  )
}

function StatusIncidentPage() {
  const intl = useIntl()
  // Following by email is for a page anyone can open, as its feed is.
  const followOffered = useStatusFeedOffered()
  const session = useSessionContext()
  useRefreshStatusForViewer()
  const { incidentId } = Route.useLoaderData()
  const { data: incident } = useSuspenseQuery(publicStatusIncidentQueries.detail(incidentId))

  const impactStyle = IMPACT_STYLE[incident.impact]
  const lifecycleStyle = LIFECYCLE_STYLE[incident.status]
  const resolved = incident.status === 'resolved' || incident.status === 'completed'
  const lifecycle = (
    <span className={cn('text-[11px] font-semibold tracking-wide uppercase', lifecycleStyle.text)}>
      {intl.formatMessage(LIFECYCLE_LABEL[incident.status])}
    </span>
  )

  return (
    <div className="mx-auto max-w-3xl w-full px-4 sm:px-6 py-8">
      <div className="animate-in fade-in duration-200 fill-mode-backwards">
        <BackLink to="/status" className="mb-7">
          <FormattedMessage id="portal.status.incidentDetail.backLink" defaultMessage="Status" />
        </BackLink>

        <div className="flex flex-wrap items-start justify-between gap-3">
          <h1 className="written min-w-0 text-2xl font-bold leading-tight tracking-tight">
            {incident.title}
          </h1>
          <div className="flex flex-wrap items-center gap-2">
            {incident.kind === 'incident' && !resolved && followOffered && (
              <StatusIncidentFollowButton
                incidentId={incident.id as StatusIncidentId}
                defaultEmail={realEmail(session?.user?.email)}
              />
            )}
            <StatusSubscribeButton />
          </div>
        </div>

        {/* The outcome first: while open, the impact leads; once resolved,
            Resolved leads and the impact follows. */}
        <div className="mt-3 flex flex-wrap items-center gap-2.5">
          {resolved && lifecycle}
          <span
            className={cn(
              'inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium',
              impactStyle.soft,
              impactStyle.text
            )}
          >
            {intl.formatMessage(IMPACT_LABEL[incident.impact])}
          </span>
          {!resolved && lifecycle}
          <StatusIncidentTiming incident={incident} />
        </div>

        <h2 className="mt-8 mb-3 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          <FormattedMessage id="portal.status.incidentDetail.updates" defaultMessage="Updates" />
        </h2>
        <StatusIncidentTimeline updates={incident.updates} />

        {incident.affectedComponents.length > 0 && (
          <section className="mt-8 border-t border-border/50 pt-4">
            <h2 className="mb-2 text-xs text-muted-foreground">
              <FormattedMessage
                id="portal.status.incidentDetail.affectedHeading"
                defaultMessage="This incident affected"
              />
            </h2>
            <ul className="flex flex-col gap-1.5">
              {incident.affectedComponents.map((component) => (
                <li key={component.id} className="flex flex-wrap items-baseline gap-x-2 text-sm">
                  <span className="font-medium">{component.name}</span>
                  <span
                    className={cn(
                      'text-xs font-medium',
                      COMPONENT_STATUS_STYLE[component.componentStatus].text
                    )}
                  >
                    {intl.formatMessage(COMPONENT_STATUS_LABEL[component.componentStatus])}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  )
}

function StatusIncidentNotFound() {
  // An incident link from an email lands here too: when the page is for
  // signed-in visitors, signing in is the way through.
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
          id="portal.status.incidentDetail.notFound.title"
          defaultMessage="Incident not found"
        />
      </h1>
      <p className="text-muted-foreground mb-6">
        <FormattedMessage
          id="portal.status.incidentDetail.notFound.description"
          defaultMessage="This incident may have been removed, or you don't have access to view it."
        />
      </p>
      <BackLink to="/status">
        <FormattedMessage
          id="portal.status.incidentDetail.notFound.backLink"
          defaultMessage="Status"
        />
      </BackLink>
    </div>
  )
}
