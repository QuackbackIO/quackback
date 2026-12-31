import { Link } from '@tanstack/react-router'
import { LinkIcon, ChevronUpIcon } from '@heroicons/react/24/outline'
import { RichTextContent, isRichTextContent } from '@/components/ui/rich-text-content'
import { StatusBadge } from '@/components/ui/status-badge'
import { LocalDate } from '@/components/ui/local-date'
import type { ChangelogId, PostId } from '@quackback/ids'
import type { JSONContent } from '@tiptap/react'
import type { TiptapContent } from '@/lib/shared/db-types'
import { cn } from '@/lib/shared/utils'
import {
  ChangelogLanguageLabel,
  changelogContentLang,
} from '@/components/shared/changelog-language'

interface LinkedPost {
  id: PostId
  title: string
  voteCount: number
  boardSlug: string
  status?: {
    name: string
    color: string
  } | null
}

interface CategoryBadge {
  id: string
  name: string
  color: string
}

interface ChangelogEntryCardProps {
  id: ChangelogId
  title: string
  content: string
  contentJson: TiptapContent | null
  publishedAt: string
  dateOnly?: boolean
  linkedPosts: LinkedPost[]
  categories?: CategoryBadge[]
  /** The language the title and body are written in. */
  locale?: string
  /** No version in the reader's language: its own text shows, labelled with its language. */
  fellBack?: boolean
  className?: string
}

/** Stored calendar overrides use UTC. Only publication times follow the reader's zone. */
const ENTRY_DATE: Intl.DateTimeFormatOptions = { month: 'long', day: 'numeric', year: 'numeric' }

export function ChangelogEntryCard({
  id,
  title,
  content,
  contentJson,
  publishedAt,
  dateOnly,
  linkedPosts,
  categories = [],
  locale,
  fellBack = false,
  className,
}: ChangelogEntryCardProps) {
  return (
    <article className={cn('flex gap-8 lg:gap-16', className)}>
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
          <div className="mb-2 flex flex-wrap gap-1.5">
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

        {/* Title with permalink */}
        <Link
          to="/changelog/$entryId"
          params={{ entryId: id }}
          className="group inline-flex items-center gap-2"
          {...changelogContentLang(locale)}
        >
          <h2 className="text-2xl font-bold group-hover:text-primary transition-colors">{title}</h2>
          <LinkIcon className="h-4 w-4 text-muted-foreground/40 opacity-0 group-hover:opacity-100 transition-opacity shrink-0" />
        </Link>
        {fellBack && locale && <ChangelogLanguageLabel locale={locale} className="ms-2" />}

        {/* Rich content body */}
        <div className="written mt-4" {...changelogContentLang(locale)}>
          {contentJson && isRichTextContent(contentJson) ? (
            <RichTextContent content={contentJson as JSONContent} />
          ) : (
            <p className="whitespace-pre-wrap">{content}</p>
          )}
        </div>

        {/* Linked posts */}
        {linkedPosts.length > 0 && (
          <div className="mt-6 grid gap-2">
            {linkedPosts.map((post) => (
              <Link
                key={post.id}
                to="/b/$slug/posts/$postId"
                params={{ slug: post.boardSlug, postId: post.id }}
                className="flex items-center gap-3 px-3 py-2.5 rounded-lg border border-border/50 hover:border-border hover:bg-muted/30 transition-all group/post"
              >
                <div className="flex items-center gap-0.5 text-muted-foreground">
                  <ChevronUpIcon className="h-3.5 w-3.5" />
                  <span className="text-xs font-medium">{post.voteCount}</span>
                </div>
                <span className="flex-1 min-w-0 text-sm font-medium truncate group-hover/post:text-primary transition-colors">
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
        )}
      </div>
    </article>
  )
}
