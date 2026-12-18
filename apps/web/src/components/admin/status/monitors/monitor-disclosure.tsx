import { useEffect, useId, useState, type ReactNode } from 'react'
import { ChevronDownIcon, ChevronRightIcon } from '@heroicons/react/20/solid'

/** A named setting with its effective value still readable when closed. Form values live above it. */
export function MonitorDisclosure({
  title,
  summary,
  icon,
  invalid = false,
  hideSummaryWhenOpen = false,
  children,
}: {
  title: string
  summary?: ReactNode
  icon?: ReactNode
  invalid?: boolean
  hideSummaryWhenOpen?: boolean
  children: ReactNode
}) {
  const id = useId()
  const [open, setOpen] = useState(false)
  // Keep the editor open when the last error is corrected.
  useEffect(() => {
    if (invalid) setOpen(true)
  }, [invalid])
  const expanded = open || invalid
  return (
    <div className="min-w-0">
      <button
        type="button"
        aria-controls={id}
        aria-expanded={expanded}
        aria-disabled={invalid || undefined}
        onClick={() => {
          if (!invalid) setOpen(!open)
        }}
        className="flex w-full min-w-0 items-center gap-2 rounded-lg px-3 py-3 text-start hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-ring sm:px-4"
      >
        {icon && (
          <span aria-hidden="true" className="shrink-0 text-muted-foreground">
            {icon}
          </span>
        )}
        <span className="flex min-w-0 flex-1 flex-col gap-0.5 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
          <span className="text-sm font-medium [overflow-wrap:anywhere] sm:max-w-[45%] sm:shrink-0">
            {title}
          </span>
          {summary && !(expanded && hideSummaryWhenOpen) && (
            <span className="min-w-0 text-xs text-muted-foreground [overflow-wrap:anywhere] sm:text-end">
              {summary}
            </span>
          )}
        </span>
        {expanded ? (
          <ChevronDownIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronRightIcon
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground rtl:-scale-x-100"
          />
        )}
      </button>
      <div id={id} hidden={!expanded}>
        {expanded && (
          <div className="min-w-0 space-y-3 border-t border-border/50 p-3 sm:p-4">{children}</div>
        )}
      </div>
    </div>
  )
}
