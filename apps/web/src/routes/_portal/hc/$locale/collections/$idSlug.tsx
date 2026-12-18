import { createFileRoute, getRouteApi, Link, notFound, redirect } from '@tanstack/react-router'
import { useMemo } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { getPublicCollectionPageFn } from '@/lib/server/functions/help-center'
import { HelpCenterHero } from '@/components/help-center/help-center-hero'
import { HelpCenterHeroSearch } from '@/components/help-center/help-center-search'
import { HelpCenterBreadcrumbs } from '@/components/help-center/help-center-breadcrumbs'
import { buildCategoryBreadcrumbs } from '@/components/help-center/help-center-utils'
import { JsonLd } from '@/components/json-ld'
import { buildCollectionPageJsonLd, buildBreadcrumbJsonLd } from '@/lib/shared/json-ld'
import { CategoryIcon } from '@/components/help-center/category-icon'
import { Avatar } from '@/components/ui/avatar'
import { hcArticlePath, hcCollectionPath, hcLocationHref } from '@/lib/shared/help-center-url'
import { helpCenterHeadPortal } from '@/components/help-center/help-center-head'
import {
  HelpCenterFallbackNotice,
  HelpCenterLanguageLabel,
} from '@/components/help-center/help-center-category-grid'
import { contentLangProps } from '@/lib/shared/i18n'
import { HelpCenterArticleRow as ArticleRow } from '@/components/help-center/help-center-article-row'
import {
  useBaseUrl,
  useSectionLinks,
  useWorkspaceSettings,
} from '@/lib/client/hooks/use-root-context'
import { Written } from '@/components/shared/written'

const MAX_ARTICLES_SHOWN = 8
const AUTHOR_COLORS = [
  'bg-emerald-500',
  'bg-blue-500',
  'bg-violet-500',
  'bg-amber-500',
  'bg-rose-500',
]

const helpCenterApi = getRouteApi('/_portal/hc')

export const Route = createFileRoute('/_portal/hc/$locale/collections/$idSlug')({
  loader: async ({ params }) => {
    let data
    try {
      data = await getPublicCollectionPageFn({
        data: { idSlug: params.idSlug, locale: params.locale },
      })
    } catch {
      throw notFound()
    }
    if (data.canonicalIdSlug !== params.idSlug) {
      throw redirect({
        href: hcLocationHref(
          hcCollectionPath({
            locale: params.locale,
            urlId: data.category.urlId,
            slug: data.category.slug,
          })
        ),
        statusCode: 301,
      })
    }
    return data
  },
  head: ({ loaderData, matches }) => {
    if (!loaderData) return {}
    const { category } = loaderData
    const { workspaceName, helpUrl } = helpCenterHeadPortal(matches)
    const pageTitle = `${category.name} - ${workspaceName}`
    const description = category.description || undefined
    // A collection shown in another language than the page's is canonical on
    // its own language's page.
    const canonicalUrl = helpUrl(
      hcCollectionPath({
        locale: loaderData.canonicalLocale,
        urlId: category.urlId,
        slug: category.slug,
      })
    )

    return {
      meta: [
        { title: pageTitle },
        ...(description ? [{ name: 'description', content: description }] : []),
        { property: 'og:title', content: pageTitle },
        ...(description ? [{ property: 'og:description', content: description }] : []),
        ...(canonicalUrl ? [{ property: 'og:url', content: canonicalUrl }] : []),
        { property: 'og:site_name', content: workspaceName },
        { name: 'twitter:card', content: 'summary' },
        { name: 'twitter:title', content: pageTitle },
        ...(description ? [{ name: 'twitter:description', content: description }] : []),
      ],
      links: canonicalUrl ? [{ rel: 'canonical', href: canonicalUrl }] : [],
    }
  },
  component: CollectionPage,
})

interface Author {
  name: string
  avatarUrl: string | null
}

function AuthorAvatar({ author, index }: { author: Author; index: number }) {
  const bg = AUTHOR_COLORS[index % AUTHOR_COLORS.length]
  return (
    <Avatar
      className={`size-6 border-2 border-background ${bg}`}
      src={author.avatarUrl}
      name={author.name}
      fallbackClassName={`text-xs font-bold text-white ${bg}`}
      style={{ marginLeft: index === 0 ? 0 : -8 }}
      title={author.name}
    />
  )
}

function CollectionPage() {
  const intl = useIntl()
  const { locale } = Route.useParams()
  const { category, articles, allCategories, subcategories } = Route.useLoaderData()
  const { helpCenterConfig } = helpCenterApi.useLoaderData()
  // Structured data names the help center's own host once it has one.
  const requestBaseUrl = useBaseUrl()
  const baseUrl = useSectionLinks()?.origins.help ?? requestBaseUrl
  const settings = useWorkspaceSettings()
  const askAiEnabled = !!settings?.featureFlags?.helpCenter

  const breadcrumbs = buildCategoryBreadcrumbs({
    allCategories,
    categoryId: category.id,
    locale,
    rootLabel: intl.formatMessage({
      id: 'portal.hc.breadcrumbs.root',
      defaultMessage: 'Help Center',
    }),
  })

  const seoEnabled = helpCenterConfig?.seo?.structuredDataEnabled !== false
  const resolvedBaseUrl = baseUrl ?? ''
  const collectionHref = hcCollectionPath({
    locale,
    urlId: category.urlId,
    slug: category.slug,
  })

  const totalArticles =
    articles.length +
    subcategories.reduce((sum: number, s: { articles: unknown[] }) => sum + s.articles.length, 0)

  const editors = useMemo(() => {
    const result: Author[] = []
    const seen = new Set<string>()
    for (const a of articles) {
      if (a.authorName && !seen.has(a.authorName)) {
        seen.add(a.authorName)
        result.push({ name: a.authorName, avatarUrl: a.authorAvatarUrl ?? null })
        if (result.length >= 3) break
      }
    }
    return result
  }, [articles])

  return (
    <>
      <HelpCenterHero variant="compact">
        <HelpCenterHeroSearch locale={locale} askAiEnabled={askAiEnabled} />
      </HelpCenterHero>

      {seoEnabled && (
        <>
          <JsonLd
            data={buildCollectionPageJsonLd({
              name: category.name,
              description: category.description ?? null,
            })}
          />
          <JsonLd
            data={buildBreadcrumbJsonLd([
              { name: 'Help Center', url: resolvedBaseUrl || '/' },
              {
                name: category.name,
                url: `${resolvedBaseUrl}${collectionHref}`,
              },
            ])}
          />
        </>
      )}

      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <div className="min-w-0 py-10">
          <HelpCenterBreadcrumbs items={breadcrumbs} />

          <div className="mt-6 mb-8">
            <div className="w-14 h-14 rounded-xl bg-primary flex items-center justify-center mb-5">
              <CategoryIcon icon={category.icon} className="w-8 h-8 text-primary-foreground" />
            </div>
            <h1
              {...contentLangProps(category.locale)}
              className="text-3xl font-bold text-foreground tracking-tight"
            >
              {category.name}
            </h1>
            {category.description && (
              <p
                {...contentLangProps(category.locale)}
                className="mt-2 text-muted-foreground leading-relaxed"
              >
                {category.description}
              </p>
            )}
            <HelpCenterFallbackNotice
              kind="collection"
              locale={category.locale}
              pageLocale={locale}
            />

            {editors.length > 0 && (
              <div className="mt-4 flex items-center gap-2.5 text-sm text-muted-foreground">
                <div className="flex">
                  {editors.map((e, i) => (
                    <AuthorAvatar key={e.name} author={e} index={i} />
                  ))}
                </div>
                <span>
                  {editors.length > 1 ? (
                    <FormattedMessage
                      id="portal.hc.collection.byAuthors"
                      defaultMessage="By {name} and {count, plural, one {# other} other {# others}}"
                      values={{
                        name: (
                          <Written className="font-semibold text-foreground">
                            {editors[0].name}
                          </Written>
                        ),
                        count: editors.length - 1,
                      }}
                    />
                  ) : (
                    <FormattedMessage
                      id="portal.hc.collection.byAuthor"
                      defaultMessage="By {name}"
                      values={{
                        name: (
                          <Written className="font-semibold text-foreground">
                            {editors[0].name}
                          </Written>
                        ),
                      }}
                    />
                  )}
                </span>
                <span className="text-muted-foreground/40">·</span>
                <span>
                  <FormattedMessage
                    id="portal.hc.articleCount"
                    defaultMessage="{count, plural, one {# article} other {# articles}}"
                    values={{ count: totalArticles }}
                  />
                </span>
              </div>
            )}
          </div>

          {subcategories && subcategories.length > 0 && (
            <div className="mb-8 space-y-8">
              {subcategories.map((sub) => {
                const shown = sub.articles.slice(0, MAX_ARTICLES_SHOWN)
                const remaining = sub.articles.length - shown.length
                return (
                  <section key={sub.id}>
                    <div className="border-y border-t-transparent border-border/50 overflow-hidden divide-y divide-border/50">
                      <div className="flex items-center gap-2.5 px-5 py-3 bg-muted/40">
                        <CategoryIcon icon={sub.icon} className="w-5 h-5 shrink-0" />
                        <h2
                          {...contentLangProps(sub.locale)}
                          className="text-sm font-semibold text-foreground"
                        >
                          {sub.name}
                        </h2>
                        <HelpCenterLanguageLabel locale={sub.locale} pageLocale={locale} />
                      </div>
                      {shown.length > 0 ? (
                        <>
                          {shown.map((article) => (
                            <ArticleRow
                              key={article.id}
                              href={hcArticlePath({
                                locale,
                                urlId: article.urlId,
                                slug: article.slug,
                              })}
                              title={article.title}
                              description={article.description}
                              readingTimeMinutes={article.readingTimeMinutes}
                              textLocale={article.locale}
                              pageLocale={locale}
                            />
                          ))}
                          {remaining > 0 && (
                            <Link
                              to={
                                hcCollectionPath({
                                  locale,
                                  urlId: sub.urlId,
                                  slug: sub.slug,
                                }) as '/hc'
                              }
                              className="flex items-center justify-center px-5 py-3 text-xs text-muted-foreground hover:text-foreground hover:bg-accent/40 transition-colors"
                            >
                              <FormattedMessage
                                id="portal.hc.collection.viewAll"
                                defaultMessage="View all {count, plural, one {# article} other {# articles}}"
                                values={{ count: sub.articles.length }}
                              />
                            </Link>
                          )}
                        </>
                      ) : (
                        <p className="px-5 py-3.5 text-sm text-muted-foreground">
                          <FormattedMessage
                            id="portal.hc.collection.sectionEmpty"
                            defaultMessage="No articles yet."
                          />
                        </p>
                      )}
                    </div>
                  </section>
                )
              })}
            </div>
          )}

          {articles.length === 0 && (!subcategories || subcategories.length === 0) ? (
            <p className="text-muted-foreground">
              <FormattedMessage
                id="portal.hc.collection.empty"
                defaultMessage="No articles in this category yet."
              />
            </p>
          ) : articles.length > 0 ? (
            <div className="border-y border-t-transparent border-border/50 overflow-hidden divide-y divide-border/50">
              {articles.map((article) => (
                <ArticleRow
                  key={article.id}
                  href={hcArticlePath({ locale, urlId: article.urlId, slug: article.slug })}
                  title={article.title}
                  description={article.description}
                  readingTimeMinutes={article.readingTimeMinutes}
                  textLocale={article.locale}
                  pageLocale={locale}
                />
              ))}
            </div>
          ) : null}
        </div>
      </div>
    </>
  )
}
