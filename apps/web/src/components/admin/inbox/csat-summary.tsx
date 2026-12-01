/**
 * A customer's rating as the team reads it: the face and word they picked,
 * the score, and their comment. The same faces and words the customer saw in
 * the rating email and on the rating page.
 */
import { CSAT_FACES } from '@/lib/shared/db-types'
import { CSAT_WORDS } from '@/lib/shared/csat-words'
import { cn } from '@/lib/shared/utils'
import { useOptionalIntl } from '@/components/ui/use-optional-intl'

/**
 * "🙂 Good" on one line, named "Good, 4 of 5" for screen readers and on hover.
 * `compact` shows only the face; `wordClassName` hides the word where space is
 * tight (the name keeps it either way).
 */
export function CsatBadge({
  rating,
  className,
  compact = false,
  wordClassName,
}: {
  rating: number
  className?: string
  compact?: boolean
  wordClassName?: string
}) {
  const intl = useOptionalIntl()
  const word = CSAT_WORDS[rating - 1]
  if (!word) return null
  const name = intl.formatMessage(
    { id: 'admin.shell.csatBadge.name', defaultMessage: '{word}, {rating} of 5' },
    { word, rating }
  )
  return (
    <span
      role="img"
      aria-label={name}
      title={name}
      className={cn(
        'inline-flex shrink-0 items-center gap-1 whitespace-nowrap normal-case text-foreground',
        className
      )}
    >
      <span aria-hidden="true">{CSAT_FACES[rating - 1]}</span>
      {compact ? null : (
        <span aria-hidden="true" className={wordClassName}>
          {word}
        </span>
      )}
    </span>
  )
}

export function CsatSummary({ rating, comment }: { rating: number; comment?: string | null }) {
  return (
    <div className="min-w-0 space-y-1">
      <span className="text-sm font-medium text-foreground">
        <CsatBadge rating={rating} />
        <span className="ms-1 text-xs font-normal text-muted-foreground">{rating}/5</span>
      </span>
      {comment ? (
        <blockquote className="whitespace-pre-wrap break-words border-s-2 border-border ps-2 text-sm text-muted-foreground">
          {comment}
        </blockquote>
      ) : null}
    </div>
  )
}
