import { Link } from '@tanstack/react-router'
import { ArrowLeftIcon, ArrowRightIcon } from '@heroicons/react/16/solid'
import { FormattedMessage } from 'react-intl'
import { useHelpCenterMainLanguage } from '@/lib/client/hooks/use-help-center-main-language'
import { hcArticlePath } from '@/lib/shared/help-center-url'
import { contentLangProps } from '@/lib/shared/i18n'

interface ArticleLink {
  id: string
  urlId: number
  slug: string
  title: string
  /** The language the title is in. */
  locale?: string
}

interface HelpCenterPrevNextProps {
  prev: ArticleLink | null
  next: ArticleLink | null
  locale?: string
}

export function HelpCenterPrevNext({ prev, next, locale }: HelpCenterPrevNextProps) {
  const mainLanguage = useHelpCenterMainLanguage()
  if (!prev && !next) return null
  const loc = locale ?? mainLanguage

  const hrefFor = (article: ArticleLink) =>
    hcArticlePath({ locale: loc, urlId: article.urlId, slug: article.slug }) as '/hc'

  return (
    <div className="mt-10 pt-8 border-t border-border/40 flex items-start justify-between gap-4">
      {prev ? (
        <Link to={hrefFor(prev)} className="group text-start">
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground group-hover:text-foreground transition-colors">
            <ArrowLeftIcon className="rtl:-scale-x-100 size-3" aria-hidden />
            <FormattedMessage id="portal.hc.prevNext.previous" defaultMessage="Previous" />
          </span>
          <p
            {...contentLangProps(prev.locale)}
            className="text-sm font-medium text-foreground group-hover:text-primary-ink transition-colors mt-0.5"
          >
            {prev.title}
          </p>
        </Link>
      ) : (
        <div />
      )}
      {next ? (
        <Link to={hrefFor(next)} className="group text-end">
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground group-hover:text-foreground transition-colors">
            <FormattedMessage id="portal.hc.prevNext.next" defaultMessage="Next" />
            <ArrowRightIcon className="rtl:-scale-x-100 size-3" aria-hidden />
          </span>
          <p
            {...contentLangProps(next.locale)}
            className="text-sm font-medium text-foreground group-hover:text-primary-ink transition-colors mt-0.5"
          >
            {next.title}
          </p>
        </Link>
      ) : (
        <div />
      )}
    </div>
  )
}
