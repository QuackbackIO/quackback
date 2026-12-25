/**
 * The status picker on an incident's page: the path an incident
 * (investigating → identified → monitoring → resolved) or maintenance window
 * (scheduled → in progress → verifying → completed) moves through, drawn as
 * a row of joined chevrons. Any step can be picked, forwards or back; the
 * next update posts as the picked one. It starts on the current status.
 */
import { useRef, type KeyboardEvent } from 'react'
import { useIntl } from 'react-intl'
import { cn } from '@/lib/shared/utils'
import { arrowStep } from '@/lib/client/arrow-step'
import {
  LIFECYCLE_COLORS,
  lifecycleLabel,
  isTerminalLifecycle,
  lifecycleValuesForKind,
  type StatusIncidentKind,
  type StatusIncidentLifecycle,
} from './status-admin-colors'

interface StatusLifecycleStepperProps {
  kind: StatusIncidentKind
  /** The incident's current lifecycle status. */
  current: StatusIncidentLifecycle
  /** The status the next posted update will carry. */
  target: StatusIncidentLifecycle
  onSelect: (stage: StatusIncidentLifecycle) => void
  disabled?: boolean
  /** False keeps a resolved/completed row closed: earlier stages, which
   *  would reopen it, can't be picked (a logged past incident). */
  canReopen?: boolean
  className?: string
}

/** A step's outline: flat at the row's ends, a point towards the next step, a notch from the last. */
function chevron(first: boolean, last: boolean): string {
  const right = last
    ? '100% 0, 100% 100%'
    : 'calc(100% - var(--tip)) 0, 100% 50%, calc(100% - var(--tip)) 100%'
  const left = first ? '0 100%' : '0 100%, var(--tip) 50%'
  return `polygon(0 0, ${right}, ${left})`
}

export function StatusLifecycleStepper({
  kind,
  current,
  target,
  onSelect,
  disabled,
  canReopen = true,
  className,
}: StatusLifecycleStepperProps) {
  const intl = useIntl()
  const group = useRef<HTMLDivElement>(null)
  const stages = lifecycleValuesForKind(kind)
  const currentIndex = stages.indexOf(current)
  const closed = !canReopen && isTerminalLifecycle(current)

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = arrowStep(event, { vertical: true })
    if (step === 0) return
    event.preventDefault()
    const radios = Array.from(
      group.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)') ?? []
    )
    const from = radios.indexOf(document.activeElement as HTMLButtonElement)
    const next = radios[(from + step + radios.length) % radios.length]
    next?.focus()
    next?.click()
  }

  return (
    // Sized by its own width: the menu and details columns can leave it narrow on a wide screen.
    <div className={cn('@container overflow-hidden', className)}>
      <div
        ref={group}
        role="radiogroup"
        aria-label={intl.formatMessage({
          id: 'admin.status.lifecycleStepper.lifecycleStage',
          defaultMessage: 'Lifecycle stage',
        })}
        onKeyDown={onKeyDown}
        // The gaps between steps show this fill, as the dividing hairlines.
        className="grid grid-cols-4 bg-[color-mix(in_srgb,var(--foreground)_18%,var(--card))] [--tip:9px] @lg:[--tip:12px]"
      >
        {stages.map((stage, i) => {
          const selected = stage === target
          const first = i === 0
          const last = i === stages.length - 1
          const label = lifecycleLabel(intl, stage)
          return (
            <button
              key={stage}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-current={i === currentIndex ? 'step' : undefined}
              tabIndex={selected ? 0 : -1}
              disabled={disabled || (closed && i < currentIndex)}
              onClick={() => onSelect(stage)}
              className={cn(
                'group relative isolate flex h-14 min-w-0 flex-col items-center justify-center gap-1.5 text-xs outline-none transition-colors @lg:h-9 @lg:flex-row @lg:text-[13px]',
                'enabled:cursor-pointer enabled:hover:text-foreground disabled:opacity-60',
                !first && 'ms-[calc(1.5px-var(--tip))]',
                first ? 'ps-1' : 'ps-[calc(var(--tip)+1px)] @lg:ps-[calc(var(--tip)+4px)]',
                last ? 'pe-1' : 'pe-[var(--tip)]',
                selected ? 'font-semibold text-foreground' : 'font-medium text-muted-foreground'
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  'absolute inset-0 -z-10 rtl:-scale-x-100',
                  selected
                    ? 'bg-[color-mix(in_srgb,var(--foreground)_12%,var(--card))]'
                    : i <= currentIndex
                      ? 'bg-muted'
                      : 'bg-card'
                )}
                style={{ clipPath: chevron(first, last) }}
              />
              <span
                aria-hidden="true"
                className={cn(
                  'size-2 shrink-0 rounded-full',
                  i < currentIndex ? 'bg-muted-foreground' : 'bg-muted-foreground/40'
                )}
                // Colour only where things are and where they are going.
                style={
                  selected || i === currentIndex
                    ? { backgroundColor: LIFECYCLE_COLORS[stage] }
                    : undefined
                }
              />
              <span
                title={label}
                className="line-clamp-2 max-w-full rounded-xs text-center leading-tight outline-offset-2 outline-ring [overflow-wrap:anywhere] group-focus-visible:outline-2 @lg:block @lg:truncate"
              >
                {label}
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
