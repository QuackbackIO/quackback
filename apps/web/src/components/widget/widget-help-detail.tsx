import { useCallback, useEffect, type MouseEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { FormattedMessage, useIntl } from 'react-intl'
import { ChevronRightIcon } from '@heroicons/react/24/outline'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  widgetRecordArticleViewFn,
  widgetResolvePublicArticleRefFn,
} from '@/lib/server/functions/widget/help'
import { generateOneTimeToken, getWidgetAuthHeaders } from '@/lib/client/widget-auth'
import { appendWidgetOtt } from './build-portal-url'
import { hcArticlePath } from '@/lib/shared/help-center-url'
import { widgetHelpLinkTarget } from '@/lib/shared/widget/help-link'
import { useSectionLinks } from '@/lib/client/hooks/use-root-context'
import { contentLangProps } from '@/lib/shared/i18n'
import { cn } from '@/lib/shared/utils'
import { widgetQueryKeys, widgetQueryKeyPrefixEquals } from '@/lib/client/hooks/use-widget-vote'
import { RichTextContent, isRichTextContent } from '@/components/ui/rich-text-content'
import type { JSONContent } from '@tiptap/react'
import { WidgetPortalTitle } from './widget-portal-title'
import { WidgetArticleFooter } from './widget-article-footer'
import { sendToHost } from '@/lib/client/widget-bridge'
import { WidgetArticleSkeleton } from './widget-skeletons'
import { useWidgetAuth } from './widget-auth-provider'
import { widgetHelpCategoriesQuery } from './widget-help-query'

interface WidgetHelpDetailProps {
  /** `article_` / `kb_article_` TypeID or public slug — same as `open({ articleId })`. */
  articleRef: string
  /** Tapping the category eyebrow browses the rest of that collection. */
  onCategorySelect?: (categoryId: string, categoryName: string) => void
  /** A link in the article to another article of this help center. */
  onArticleLink?: (articleSlug: string) => void
  /** "Still stuck?" exit ramp — opens a new conversation. Omitted when the
   *  visitor can't start one (messenger off, or tickets-only). */
  onAskQuestion?: () => void
}

export function WidgetHelpDetail({
  articleRef,
  onCategorySelect,
  onArticleLink,
  onAskQuestion,
}: WidgetHelpDetailProps) {
  const { isIdentified, canPortalHandoff, sessionVersion } = useWidgetAuth()
  const { locale } = useIntl()
  const sectionLinks = useSectionLinks()
  // Links to a collection open it by id, which the visitor's collection list has.
  const { data: categories } = useQuery({
    ...widgetHelpCategoriesQuery(sessionVersion, locale),
    enabled: !!onCategorySelect,
  })
  const { data: article, isLoading } = useQuery({
    queryKey: widgetQueryKeys.articleDetail.byRef(articleRef, sessionVersion, locale),
    queryFn: () =>
      widgetResolvePublicArticleRefFn({
        data: { ref: articleRef, locale },
        headers: getWidgetAuthHeaders(),
      }),
    // A new session (a fresh visitor's first vote mints one) refetches the
    // same article: keep it on screen meanwhile, or the footer is unmounted
    // mid-vote and the visitor never sees their vote land.
    placeholderData: (prev, prevQuery) =>
      widgetQueryKeyPrefixEquals(
        // The key without its trailing session version.
        widgetQueryKeys.articleDetail.byRef(articleRef, sessionVersion, locale).slice(0, -1),
        prevQuery?.queryKey
      )
        ? prev
        : undefined,
    staleTime: 30 * 1000,
  })

  const handleViewOnPortal = useCallback(async () => {
    if (!article) return
    const ott = isIdentified && canPortalHandoff ? await generateOneTimeToken() : null
    const url = appendWidgetOtt(
      `${window.location.origin}${hcArticlePath({
        locale: article.resolvedLocale,
        urlId: article.urlId,
        slug: article.slug,
      })}`,
      isIdentified && canPortalHandoff,
      ott
    )
    sendToHost({ type: 'quackback:navigate', url })
  }, [article, isIdentified, canPortalHandoff])

  // Links to this help center's articles and collections open in the widget.
  // Anything else, and a click that asks for a new tab or window, keeps the
  // link's own target.
  const handleContentClick = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      if (event.defaultPrevented || event.button !== 0) return
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      const anchor = (event.target as Element).closest('a[href]')
      const href = anchor?.getAttribute('href')
      if (!href) return
      const target = widgetHelpLinkTarget(href, window.location.href, [
        sectionLinks?.origins.help,
        sectionLinks?.origins.primary,
      ])
      if (target?.kind === 'article' && onArticleLink) {
        event.preventDefault()
        onArticleLink(target.slug)
        return
      }
      const category =
        target?.kind === 'collection' && categories?.find((c) => c.urlId === target.urlId)
      if (category && onCategorySelect) {
        event.preventDefault()
        onCategorySelect(category.id, category.name)
      }
    },
    [sectionLinks, categories, onArticleLink, onCategorySelect]
  )

  // One view per open. Keyed by the article, so the refetch a new session
  // triggers does not count again.
  const articleId = article?.id
  useEffect(() => {
    if (!articleId) return
    widgetRecordArticleViewFn({
      data: { articleId },
      headers: getWidgetAuthHeaders(),
    }).catch(() => {
      // A missed view count never gets in the reader's way.
    })
  }, [articleId])

  if (isLoading) {
    return <WidgetArticleSkeleton />
  }

  if (!article) {
    return (
      <div className="flex items-center justify-center py-10">
        <div className="text-sm text-muted-foreground">
          <FormattedMessage id="widget.helpDetail.notFound" defaultMessage="Article not found" />
        </div>
      </div>
    )
  }

  const eyebrowClass = 'text-[11px] text-muted-foreground/60 uppercase tracking-wide'
  // An article with no version in the visitor's language reads in its own.
  const untranslated = article.locale !== article.resolvedLocale
  // The title and body read in the article's language and its direction
  // (its tables and lists too), whatever the widget's language is: an Arabic
  // title that opens with a Latin word still reads right to left.
  const textLang = contentLangProps(article.locale)

  return (
    <div className="flex flex-col h-full">
      <ScrollArea scrollBarClassName="w-1.5" className="flex-1 min-h-0">
        {/* Readable column when the host panel expands for long-form content. */}
        <div className="mx-auto w-full max-w-2xl px-4 py-3">
          {onCategorySelect ? (
            <button
              type="button"
              onClick={() => onCategorySelect(article.category.id, article.category.name)}
              className={`${eyebrowClass} -ms-1 inline-flex items-center gap-0.5 rounded px-1 py-0.5 transition-colors hover:bg-muted/40 hover:text-muted-foreground`}
            >
              <span>{article.category.name}</span>
              <ChevronRightIcon className="size-3 rtl:rotate-180" aria-hidden />
              <span className="sr-only">
                <FormattedMessage
                  id="widget.helpDetail.browseCategory"
                  defaultMessage="Browse this collection"
                />
              </span>
            </button>
          ) : (
            <span className={eyebrowClass}>{article.category.name}</span>
          )}
          <WidgetPortalTitle
            title={article.title}
            onClick={handleViewOnPortal}
            lang={textLang.lang}
            dir={textLang.dir}
          />

          {untranslated && (
            <p
              role="note"
              data-testid="widget-help-untranslated"
              className="mt-2 rounded-md bg-muted/60 px-2.5 py-1.5 text-[12px] text-muted-foreground"
            >
              <FormattedMessage
                id="widget.helpDetail.untranslated"
                defaultMessage="This article is not translated into your language yet, so it shows in its original language."
              />
            </p>
          )}

          <div
            {...textLang}
            className={cn(!textLang.dir && 'written', 'mt-3')}
            onClick={handleContentClick}
          >
            {article.contentJson && isRichTextContent(article.contentJson) ? (
              <RichTextContent
                content={article.contentJson as JSONContent}
                className="prose-sm [&_h1]:text-base [&_h2]:text-[15px] [&_h3]:text-sm [&_h4]:text-sm [&_p]:text-[13px] [&_li]:text-[13px]"
              />
            ) : (
              <p className="whitespace-pre-wrap text-[13px] text-muted-foreground">
                {article.content}
              </p>
            )}
          </div>

          <WidgetArticleFooter articleId={article.id} onAskQuestion={onAskQuestion} />
        </div>
      </ScrollArea>
    </div>
  )
}
