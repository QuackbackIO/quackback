import { createFileRoute, getRouteApi, notFound, redirect } from '@tanstack/react-router'
import { FormattedMessage, useIntl } from 'react-intl'
import { getPublicArticlePageFn } from '@/lib/server/functions/help-center'
import { RichTextContent, isRichTextContent } from '@/components/ui/rich-text-content'
import { EmbedHydration } from '@/components/shared/embed-hydration'
import { HelpCenterBreadcrumbs } from '@/components/help-center/help-center-breadcrumbs'
import { HelpCenterPrevNext } from '@/components/help-center/help-center-prev-next'
import { HelpCenterArticleFeedback } from '@/components/help-center/help-center-article-feedback'
import { HelpCenterRelatedArticles } from '@/components/help-center/help-center-related-articles'
import { HelpCenterToc } from '@/components/help-center/help-center-toc'
import { useRecordArticleView } from '@/components/help-center/use-record-article-view'
import { buildCategoryBreadcrumbs } from '@/components/help-center/help-center-utils'
import {
  extractHeadings,
  generateArticleHTML,
  computePrevNext,
} from '@/components/help-center/help-center-article-utils'
import { Avatar } from '@/components/ui/avatar'
import { TimeAgo } from '@/components/ui/time-ago'
import { JsonLd } from '@/components/json-ld'
import { buildArticleJsonLd, buildBreadcrumbJsonLd } from '@/lib/shared/json-ld'
import { cn, stripMarkdownPreview } from '@/lib/shared/utils'
import { isPortalSupportSurfaceEnabled } from '@/lib/shared/support-surfaces'
import { hcArticlePath, hcCollectionPath, hcLocationHref } from '@/lib/shared/help-center-url'
import { helpCenterHeadPortal } from '@/components/help-center/help-center-head'
import { HelpCenterFallbackNotice } from '@/components/help-center/help-center-category-grid'
import { contentLangProps } from '@/lib/shared/i18n'
import type { JSONContent } from '@tiptap/react'
import {
  useBaseUrl,
  useSectionLinks,
  useWorkspaceSettings,
} from '@/lib/client/hooks/use-root-context'

const helpCenterApi = getRouteApi('/_portal/hc')

export const Route = createFileRoute('/_portal/hc/$locale/articles/$idSlug/')({
  loader: async ({ params }) => {
    let data
    try {
      data = await getPublicArticlePageFn({
        data: { idSlug: params.idSlug, locale: params.locale },
      })
    } catch {
      throw notFound()
    }
    if (data.canonicalIdSlug !== params.idSlug) {
      throw redirect({
        href: hcLocationHref(
          hcArticlePath({
            locale: params.locale,
            urlId: data.article.urlId,
            slug: data.article.slug,
          })
        ),
        statusCode: 301,
      })
    }
    return data
  },
  head: ({ loaderData, matches }) => {
    if (!loaderData) return {}
    const { article } = loaderData
    const { workspaceName, helpUrl } = helpCenterHeadPortal(matches)
    const description =
      article.description ||
      (article.content ? stripMarkdownPreview(article.content, 160) : undefined)
    const pageTitle = `${article.title} - ${workspaceName}`
    // An article shown in another language than the page's is canonical on
    // its own language's page.
    const canonicalUrl = helpUrl(
      hcArticlePath({
        locale: loaderData.canonicalLocale,
        urlId: article.urlId,
        slug: article.slug,
      })
    )

    return {
      meta: [
        { title: pageTitle },
        ...(description ? [{ name: 'description', content: description }] : []),
        { property: 'og:title', content: pageTitle },
        ...(description ? [{ property: 'og:description', content: description }] : []),
        { property: 'og:type', content: 'article' },
        ...(canonicalUrl ? [{ property: 'og:url', content: canonicalUrl }] : []),
        { property: 'og:site_name', content: workspaceName },
        { name: 'twitter:card', content: 'summary' },
        { name: 'twitter:title', content: pageTitle },
        ...(description ? [{ name: 'twitter:description', content: description }] : []),
      ],
      links: canonicalUrl ? [{ rel: 'canonical', href: canonicalUrl }] : [],
    }
  },
  component: ArticleDetailPage,
})

function ArticleDetailPage() {
  const intl = useIntl()
  const { article, related, category, articles, allCategories } = Route.useLoaderData()
  useRecordArticleView(article.id)
  const { locale } = Route.useParams()
  const { helpCenterConfig } = helpCenterApi.useLoaderData()
  // Structured data names the help center's own host once it has one.
  const requestBaseUrl = useBaseUrl()
  const baseUrl = useSectionLinks()?.origins.help ?? requestBaseUrl
  const settings = useWorkspaceSettings()
  const supportEnabled = isPortalSupportSurfaceEnabled(
    settings?.featureFlags,
    settings?.portalConfig
  )

  const breadcrumbs = buildCategoryBreadcrumbs({
    allCategories,
    categoryId: category.id,
    articleTitle: article.title,
    articleLocale: article.locale,
    locale,
    rootLabel: intl.formatMessage({
      id: 'portal.hc.breadcrumbs.root',
      defaultMessage: 'Help Center',
    }),
  })

  const headings = extractHeadings(article.contentJson)
  const { prev, next } = computePrevNext(articles, article.slug)

  const seoEnabled = helpCenterConfig?.seo?.structuredDataEnabled !== false
  const resolvedBaseUrl = baseUrl ?? ''
  const collectionHref = hcCollectionPath({
    locale,
    urlId: category.urlId,
    slug: category.slug,
  })
  const articleHref = hcArticlePath({ locale, urlId: article.urlId, slug: article.slug })
  // The title, description and body read in the article's language and its
  // direction, whatever the page's language is.
  const textLang = contentLangProps(article.locale)

  return (
    <>
      {seoEnabled && (
        <>
          <JsonLd
            data={buildArticleJsonLd({
              title: article.title,
              description: article.description ?? null,
              content: article.content ?? null,
              authorName: article.author?.name ?? null,
              publishedAt: article.publishedAt ?? null,
              updatedAt: article.updatedAt,
              baseUrl: resolvedBaseUrl,
              categorySlug: category.slug,
              categoryName: category.name,
              articleSlug: article.slug,
            })}
          />
          <JsonLd
            data={buildBreadcrumbJsonLd([
              { name: 'Help Center', url: resolvedBaseUrl || '/' },
              {
                name: category.name,
                url: `${resolvedBaseUrl}${collectionHref}`,
              },
              {
                name: article.title,
                url: `${resolvedBaseUrl}${articleHref}`,
              },
            ])}
          />
        </>
      )}

      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <div className="relative flex gap-8 xl:gap-12">
          <article className="min-w-0 max-w-2xl flex-1 py-10">
            <HelpCenterBreadcrumbs items={breadcrumbs.slice(0, -1)} />

            <HelpCenterFallbackNotice kind="article" locale={article.locale} pageLocale={locale} />

            <h1
              {...textLang}
              className="mt-6 text-3xl sm:text-4xl font-bold leading-tight tracking-tight"
            >
              {article.title}
            </h1>

            {article.description && (
              <p {...textLang} className="mt-4 text-lg text-muted-foreground leading-relaxed">
                {article.description}
              </p>
            )}

            {(article.author || article.updatedAt) && (
              <div className="mt-6 mb-8 flex items-center gap-3">
                <Avatar
                  className="h-10 w-10 shrink-0 border border-border"
                  src={article.author?.avatarUrl}
                  name={article.author?.name}
                  fallback={article.author?.name ? undefined : '?'}
                  fallbackClassName="text-sm font-semibold"
                />
                <div className="flex flex-col gap-0.5">
                  {article.author && (
                    <span className="text-sm text-muted-foreground">
                      <FormattedMessage
                        id="portal.hc.article.writtenBy"
                        defaultMessage="Written By {name}"
                        values={{
                          name: (
                            <span className="font-semibold text-foreground">
                              {article.author.name}
                            </span>
                          ),
                        }}
                      />
                    </span>
                  )}
                  {article.updatedAt && (
                    <span className="text-sm text-muted-foreground">
                      <FormattedMessage
                        id="portal.hc.article.lastUpdated"
                        defaultMessage="Last updated {time}"
                        values={{
                          time: (
                            <TimeAgo
                              date={article.updatedAt}
                              className="font-semibold text-foreground"
                            />
                          ),
                        }}
                      />
                    </span>
                  )}
                </div>
              </div>
            )}

            <div
              {...textLang}
              className={cn(
                !textLang.dir && 'written',
                'prose prose-neutral dark:prose-invert max-w-none'
              )}
            >
              {article.contentJson && isRichTextContent(article.contentJson) ? (
                <EmbedHydration>
                  <RichTextContent
                    content={article.contentJson as JSONContent}
                    toHtml={generateArticleHTML}
                  />
                </EmbedHydration>
              ) : (
                <p className="whitespace-pre-wrap">{article.content}</p>
              )}
            </div>

            <HelpCenterArticleFeedback
              key={article.id}
              articleId={article.id}
              supportHref={supportEnabled ? '/support/new' : null}
            />

            <HelpCenterPrevNext locale={locale} prev={prev} next={next} />

            <HelpCenterRelatedArticles articles={related} locale={locale} />
          </article>

          <div className="hidden w-56 shrink-0 xl:block">
            <HelpCenterToc headings={headings} locale={article.locale} />
          </div>
        </div>
      </div>
    </>
  )
}
