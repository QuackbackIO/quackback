import { useInfiniteQuery } from '@tanstack/react-query'
import { FormattedMessage, useIntl } from 'react-intl'
import { contentPreview } from '@/lib/shared/utils/string'
import { LocalDate } from '@/components/ui/local-date'
import { widgetChangelogListQuery } from './widget-changelog-query'
import { useWidgetAuth } from './widget-auth-provider'
import { contentLangProps } from '@/lib/shared/i18n'

/** Stored calendar overrides use UTC. Only publication times follow the reader's zone. */
const ENTRY_DATE: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' }

interface WidgetChangelogTeaserProps {
  /** Open a single changelog entry (changelog-detail view). */
  onOpenEntry: (entryId: string) => void
  /** Open the full changelog. */
  onSeeAll: () => void
}

/**
 * Ambient "we ship" teaser for the Home overview: the single newest published
 * changelog entry. Renders nothing when there are no entries yet, so the Home
 * never shows an empty changelog section (the Changelog tab owns the empty
 * state). Reads the first page of the same query the Changelog tab uses, so
 * they never disagree about whether content exists.
 */
export function WidgetChangelogTeaser({ onOpenEntry, onSeeAll }: WidgetChangelogTeaserProps) {
  const { sessionVersion } = useWidgetAuth()
  const { locale } = useIntl()
  const { data } = useInfiniteQuery(widgetChangelogListQuery(sessionVersion, locale))
  const latest = data?.pages[0]?.items[0]
  if (!latest) return null

  return (
    <div className="rounded-2xl border border-border/60 bg-card p-2">
      <div className="flex items-center justify-between px-2 pt-1.5 pb-1">
        <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground/60">
          <FormattedMessage id="widget.launcher.changelog.heading" defaultMessage="What's new" />
        </p>
        <button
          type="button"
          onClick={onSeeAll}
          className="text-[11px] text-primary-ink hover:underline"
        >
          <FormattedMessage id="widget.launcher.changelog.seeAll" defaultMessage="See all" />
        </button>
      </div>
      <button
        type="button"
        onClick={() => onOpenEntry(latest.id)}
        className="relative w-full overflow-hidden rounded-xl bg-primary/5 p-3 pe-6 text-start transition-colors hover:bg-accent after:absolute after:end-0 after:top-0 after:size-5 after:bg-primary/60 after:[clip-path:polygon(0_0,100%_0,100%_100%)] rtl:after:-scale-x-100"
      >
        <LocalDate
          date={latest.publishedAt}
          options={latest.dateOnly ? { ...ENTRY_DATE, timeZone: 'UTC' } : ENTRY_DATE}
          className="text-[11px] font-medium text-muted-foreground/60 uppercase tracking-wide"
        />
        {/* The language only: direction stays with the page and the written-text rules. */}
        <div lang={contentLangProps(latest.locale).lang}>
          <h3 className="mt-0.5 text-sm font-semibold text-foreground line-clamp-2 leading-snug">
            {latest.title}
          </h3>
          <p className="mt-0.5 text-xs text-muted-foreground/70 line-clamp-2 leading-relaxed">
            {contentPreview(latest.content, 120)}
          </p>
        </div>
      </button>
    </div>
  )
}
