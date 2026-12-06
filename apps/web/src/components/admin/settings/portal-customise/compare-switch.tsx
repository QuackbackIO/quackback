import { FormattedMessage, useIntl } from 'react-intl'
import { cn } from '@/lib/shared/utils'
import type { CompareView } from './use-portal-editor'

const VIEWS: readonly CompareView[] = ['before', 'after', 'live']

interface CompareSwitchProps {
  view: CompareView
  /** There is a step before the last change to look back at. */
  canBefore: boolean
  /** The draft differs from what is live. */
  canLive: boolean
  onView: (view: CompareView) => void
}

/**
 * Before, After, Live: which look the preview shows. It never changes the
 * draft; After is the draft itself.
 */
export function CompareSwitch({ view, canBefore, canLive, onView }: CompareSwitchProps) {
  const intl = useIntl()
  return (
    <div
      role="group"
      aria-label={intl.formatMessage({
        id: 'admin.settings.portal.compareSwitch.compare',
        defaultMessage: 'Compare',
      })}
      className="flex items-center gap-0.5 rounded-lg border border-border bg-card p-0.5"
    >
      {VIEWS.map((option) => {
        const pressed = option === view
        const disabled = (option === 'before' && !canBefore) || (option === 'live' && !canLive)
        return (
          <button
            key={option}
            type="button"
            aria-pressed={pressed}
            disabled={disabled}
            onClick={() => onView(option)}
            className={cn(
              'h-7 rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50',
              pressed
                ? 'bg-muted text-foreground'
                : 'text-muted-foreground enabled:hover:text-foreground'
            )}
          >
            <FormattedMessage
              id="admin.settings.portal.compareSwitch.view"
              defaultMessage="{view, select, before {Before} after {After} other {Live}}"
              values={{ view: option }}
            />
          </button>
        )
      })}
    </div>
  )
}

/**
 * The label on the preview while it shows anything but the draft, at its foot
 * so it never covers the header being compared. It keeps its own size
 * whatever the frame is scaled to.
 */
export function CompareLabel({ view }: { view: CompareView }) {
  if (view === 'after') return null
  return (
    <div
      className="absolute inset-x-0 bottom-4 mx-auto w-fit origin-bottom whitespace-nowrap rounded-full bg-foreground px-3 py-1 text-xs font-medium text-background shadow-md"
      style={{ transform: 'scale(calc(1 / var(--preview-scale, 1)))' }}
    >
      <FormattedMessage
        id="admin.settings.portal.compareSwitch.label"
        defaultMessage="{view, select, before {Before this change} other {Live: what visitors see now}}"
        values={{ view }}
      />
    </div>
  )
}
