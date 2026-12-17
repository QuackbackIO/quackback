import { createFileRoute, notFound } from '@tanstack/react-router'
import { useSuspenseQuery } from '@tanstack/react-query'
import { FormattedMessage } from 'react-intl'
import { publicChangelogQueries } from '@/lib/client/queries/changelog'
import { ChangelogEntryDetail } from '@/components/portal/changelog'
import { BackLink } from '@/components/ui/back-link'
import type { ChangelogId } from '@quackback/ids'
import { isProductEnabled } from '@/lib/shared/types/settings'
import { setPublicDocumentCacheHeaders } from '@/lib/server/functions/public-cache'
import { pageCanonical } from '@/lib/shared/section-links'
import { DEFAULT_LOCALE } from '@/lib/shared/i18n'

export const Route = createFileRoute('/_portal/changelog/$entryId')({
  loader: async ({ context, params }) => {
    if (typeof window === 'undefined') await setPublicDocumentCacheHeaders()
    if (!isProductEnabled(context.settings?.featureFlags, 'changelog')) throw notFound()
    const { queryClient } = context
    const entryId = params.entryId as ChangelogId
    const locale = context.visitorLocale ?? DEFAULT_LOCALE

    let entry
    try {
      entry = await queryClient.ensureQueryData(publicChangelogQueries.detail(entryId, locale))
    } catch {
      // If entry not found or not published, throw 404
      throw notFound()
    }

    return {
      entryId,
      locale,
      entryTitle: entry.title,
      workspaceName: context.settings?.name ?? 'Quackback',
      canonicalUrl: pageCanonical('changelog', `/changelog/${entryId}`, context),
    }
  },
  head: ({ loaderData }) => {
    if (!loaderData) return {}
    const { entryTitle, workspaceName, canonicalUrl } = loaderData
    const title = `${entryTitle} - ${workspaceName} Changelog`
    const description = `${entryTitle}. A product update from ${workspaceName}.`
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
  notFoundComponent: ChangelogNotFound,
  component: ChangelogEntryPage,
})

function ChangelogEntryPage() {
  const { entryId, locale } = Route.useLoaderData()
  const { data: entry } = useSuspenseQuery(publicChangelogQueries.detail(entryId, locale))

  return (
    <div className="mx-auto max-w-6xl w-full px-4 sm:px-6 py-8">
      <div className="animate-in fade-in duration-200 fill-mode-backwards">
        <ChangelogEntryDetail
          id={entry.id}
          title={entry.title}
          content={entry.content}
          contentJson={entry.contentJson}
          publishedAt={entry.publishedAt}
          dateOnly={entry.dateOnly}
          featuredImageUrl={entry.featuredImageUrl}
          linkedPosts={entry.linkedPosts}
          categories={entry.categories}
          locale={entry.locale}
          fellBack={entry.fellBack}
        />
      </div>
    </div>
  )
}

function ChangelogNotFound() {
  return (
    <div className="mx-auto max-w-6xl w-full px-4 sm:px-6 py-16 text-center">
      <h1 className="text-2xl font-bold mb-2">
        <FormattedMessage
          id="portal.changelog.entryNotFound.title"
          defaultMessage="Changelog entry not found"
        />
      </h1>
      <p className="text-muted-foreground mb-6">
        <FormattedMessage
          id="portal.changelog.entryNotFound.description"
          defaultMessage="This entry may have been removed or is not yet published."
        />
      </p>
      <BackLink to="/changelog">
        <FormattedMessage id="portal.changelog.entryNotFound.backLink" defaultMessage="Changelog" />
      </BackLink>
    </div>
  )
}
