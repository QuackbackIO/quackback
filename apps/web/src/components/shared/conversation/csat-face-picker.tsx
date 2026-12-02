/**
 * The five rating faces, each with its word, low to high: the Messenger's
 * rating control, matching the rating emails and the rating page. A tap
 * picks that rating. Each face is a button named by its word.
 */
import { useIntl } from 'react-intl'
import { CSAT_FACES } from '@/lib/shared/db-types'
import { CSAT_RATING_MESSAGES } from '@/lib/shared/csat-words'
import { cn } from '@/lib/shared/utils'

export function CsatFacePicker({
  onPick,
  disabled = false,
  className,
}: {
  onPick: (rating: number) => void
  disabled?: boolean
  className?: string
}) {
  const intl = useIntl()
  return (
    <div className={cn('grid grid-cols-5 gap-1', className)}>
      {CSAT_FACES.map((face, i) => (
        <button
          key={face}
          type="button"
          disabled={disabled}
          onClick={() => onPick(i + 1)}
          className="flex min-w-0 flex-col items-center gap-0.5 rounded-md px-0.5 py-1.5 text-[11px] leading-tight text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <span aria-hidden="true" className="text-lg leading-none">
            {face}
          </span>
          <span className="max-w-full break-words">
            {intl.formatMessage(CSAT_RATING_MESSAGES[i]!)}
          </span>
        </button>
      ))}
    </div>
  )
}
