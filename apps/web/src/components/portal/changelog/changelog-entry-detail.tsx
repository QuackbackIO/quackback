import { Link } from '@tanstack/react-router'
import { FormattedMessage } from 'react-intl'
import { RichTextContent, isRichTextContent } from '@/components/ui/rich-text-content'
import { EmbedHydration } from '@/components/shared/embed-hydration'
import { StatusBadge } from '@/components/ui/status-badge'
import { LocalDate } from '@/components/ui/local-date'
import { BackLink } from '@/components/ui/back-link'
import { ChevronUpIcon } from '@heroicons/react/24/outline'
import type { ChangelogId, PostId } from '@quackback/ids'
import type { JSONContent } from '@tiptap/react'
import type { TiptapContent } from '@/lib/shared/db-types'
import {
  ChangelogFallbackNotice,
  changelogLanguageName,
  changelogContentLang,
} from '@/components/shared/changelog-language'

interface LinkedPost {
  id: PostId
  title: string
  voteCount: number
  boardSlug: string
  status: {
    name: string
    color: string
  } | null
}

interface CategoryBadge {
  id: string
  name: string
  color: string
}

interface ChangelogEntryDetailProps {
  id: ChangelogId
  title: string
  content: string
  contentJson: TiptapContent | null
  publishedAt: string
  dateOnly?: boolean
  featuredImageUrl: string | null
  linkedPosts: LinkedPost[]
  categories?: CategoryBadge[]
  /** The language the title and body are written in. */
  locale?: string
  /** No version in the reader's language: the entry's own text shows, with a notice. */
  fellBack?: boolean
}

/** Stored calendar overrides use UTC. Only publication times follow the reader's zone. */
const ENTRY_DATE: Intl.DateTimeFormatOptions = { month: 'long', day: 'numeric', year: 'numeric' }

export function ChangelogEntryDetail({
  title,
  content,
  contentJson,
  publishedAt,
  dateOnly,
  featuredImageUrl,
  linkedPosts,
  categories = [],
  locale,
  fellBack = false,
}: ChangelogEntryDetailProps) {
  return (
    <article>
      {/* Back link */}
      <BackLink to="/changelog" className="mb-8">
        <FormattedMessage id="portal.changelog.entry.backLink" defaultMessage="Changelog" />
      </BackLink>

      <div className="flex gap-8 lg:gap-16">
        {/* Date sidebar */}
        <div className="hidden md:block w-40 shrink-0 pt-1">
          <LocalDate
            date={publishedAt}
            options={dateOnly ? { ...ENTRY_DATE, timeZone: 'UTC' } : ENTRY_DATE}
            className="text-sm text-muted-foreground"
          />
        </div>

        {/* Main content */}
        <div className="flex-1 min-w-0">
          {/* Mobile date */}
          <LocalDate
            date={publishedAt}
            options={dateOnly ? { ...ENTRY_DATE, timeZone: 'UTC' } : ENTRY_DATE}
            className="md:hidden text-sm text-muted-foreground mb-4 block"
          />

          {/* Category labels */}
          {categories.length > 0 && (
            <div className="mb-3 flex flex-wrap gap-1.5">
              {categories.map((category) => (
                <span
                  key={category.id}
                  className="inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium"
                  style={{ backgroundColor: category.color + '1a', color: category.color }}
                >
                  {category.name}
                </span>
              ))}
            </div>
          )}

          {fellBack && locale && (
            <ChangelogFallbackNotice className="mb-4">
              <FormattedMessage
                id="portal.changelog.entry.fallback"
                defaultMessage="This entry is not translated yet, so it shows in its original language: {language}."
                values={{ language: changelogLanguageName(locale) }}
              />
            </ChangelogFallbackNotice>
          )}

          <div {...changelogContentLang(locale)}>
            {/* Title */}
            <h1 className="text-3xl font-bold leading-tight">{title}</h1>

            {/* Featured hero image */}
            {featuredImageUrl && (
              <img
                src={featuredImageUrl}
                alt={title}
                className="mt-6 w-full rounded-xl border border-border/40 object-cover aspect-[2/1]"
              />
            )}

            {/* Rich content body */}
            <div className="written mt-6">
              {contentJson && isRichTextContent(contentJson) ? (
                <EmbedHydration>
                  <RichTextContent content={contentJson as JSONContent} />
                </EmbedHydration>
              ) : (
                <p className="whitespace-pre-wrap">{content}</p>
              )}
            </div>
          </div>

          {/* Linked posts */}
          {linkedPosts.length > 0 && (
            <section className="mt-8 pt-8 border-t border-border/40">
              <h2 className="text-lg font-semibold mb-4">
                <FormattedMessage
                  id="portal.changelog.entry.shippedFeatures"
                  defaultMessage="Shipped Features"
                />
              </h2>
              <div className="grid gap-2">
                {linkedPosts.map((post) => (
                  <Link
                    key={post.id}
                    to="/b/$slug/posts/$postId"
                    params={{ slug: post.boardSlug, postId: post.id }}
                    className="flex items-center gap-3 px-3 py-2.5 rounded-lg border border-border/50 hover:border-border hover:bg-muted/30 transition-all group"
                  >
                    <div className="flex items-center gap-0.5 text-muted-foreground">
                      <ChevronUpIcon className="h-3.5 w-3.5" />
                      <span className="text-xs font-medium">{post.voteCount}</span>
                    </div>
                    <span className="flex-1 min-w-0 text-sm font-medium truncate group-hover:text-primary transition-colors">
                      {post.title}
                    </span>
                    {post.status && (
                      <StatusBadge
                        name={post.status.name}
                        color={post.status.color}
                        className="shrink-0"
                      />
                    )}
                  </Link>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    </article>
  )
}
