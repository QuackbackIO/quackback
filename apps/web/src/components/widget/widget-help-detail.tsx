import { useCallback, useEffect } from 'react'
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
import { isRtlLocale } from '@/lib/shared/i18n'
import { cn } from '@/lib/shared/utils'
import { widgetQueryKeys, widgetQueryKeyPrefixEquals } from '@/lib/client/hooks/use-widget-vote'
import { RichTextContent, isRichTextContent } from '@/components/ui/rich-text-content'
import type { JSONContent } from '@tiptap/react'
import { WidgetPortalTitle } from './widget-portal-title'
import { WidgetArticleFooter } from './widget-article-footer'
import { sendToHost } from '@/lib/client/widget-bridge'
import { WidgetArticleSkeleton } from './widget-skeletons'
import { useWidgetAuth } from './widget-auth-provider'

interface WidgetHelpDetailProps {
  /** `article_` / `kb_article_` TypeID or public slug — same as `open({ articleId })`. */
  articleRef: string
  /** Tapping the category eyebrow browses the rest of that collection. */
  onCategorySelect?: (categoryId: string, categoryName: string) => void
  /** "Still stuck?" exit ramp — opens a new conversation. Omitted when the
   *  visitor can't start one (messenger off, or tickets-only). */
  onAskQuestion?: () => void
}

export function WidgetHelpDetail({
  articleRef,
  onCategorySelect,
  onAskQuestion,
}: WidgetHelpDetailProps) {
  const { isIdentified, canPortalHandoff, sessionVersion } = useWidgetAuth()
  const { locale } = useIntl()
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
  // An article with no version in the visitor's language reads in its own:
  // its body lays out tables and lists in that language's direction, while
  // `written` keeps each line in its own.
  const untranslated = article.locale !== article.resolvedLocale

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
              <span className="written">{article.category.name}</span>
              <ChevronRightIcon className="size-3 rtl:rotate-180" aria-hidden />
              <span className="sr-only">
                <FormattedMessage
                  id="widget.helpDetail.browseCategory"
                  defaultMessage="Browse this collection"
                />
              </span>
            </button>
          ) : (
            <span className={`written ${eyebrowClass}`}>{article.category.name}</span>
          )}
          <WidgetPortalTitle title={article.title} onClick={handleViewOnPortal} />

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
            className={cn(!untranslated && 'written', 'mt-3')}
            lang={untranslated ? article.locale : undefined}
            dir={
              untranslated && article.locale
                ? isRtlLocale(article.locale)
                  ? 'rtl'
                  : 'ltr'
                : undefined
            }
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
