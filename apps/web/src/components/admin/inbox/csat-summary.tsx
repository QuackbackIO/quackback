/**
 * A customer's rating as the team reads it: the face and word they picked,
 * the score, and their comment. The same faces and words the customer saw in
 * the rating email and on the rating page.
 */
import { CSAT_FACES } from '@/lib/shared/db-types'
import { CSAT_WORDS } from '@/lib/shared/csat-words'
import { cn } from '@/lib/shared/utils'

/** "🙂 Good" with the score for screen readers and on hover. */
export function CsatBadge({ rating, className }: { rating: number; className?: string }) {
  const word = CSAT_WORDS[rating - 1]
  if (!word) return null
  return (
    <span
      className={cn('inline-flex items-center gap-1 normal-case text-foreground', className)}
      title={`${word}, ${rating} of 5`}
    >
      <span aria-hidden="true">{CSAT_FACES[rating - 1]}</span>
      <span>{word}</span>
      <span className="sr-only">, {rating} of 5</span>
    </span>
  )
}

export function CsatSummary({ rating, comment }: { rating: number; comment?: string | null }) {
  return (
    <div className="min-w-0 space-y-1">
      <span className="text-sm font-medium text-foreground">
        <CsatBadge rating={rating} />
        <span className="ml-1 text-xs font-normal text-muted-foreground">{rating}/5</span>
      </span>
      {comment ? (
        <blockquote className="whitespace-pre-wrap break-words border-l-2 border-border pl-2 text-sm text-muted-foreground">
          {comment}
        </blockquote>
      ) : null}
    </div>
  )
}
