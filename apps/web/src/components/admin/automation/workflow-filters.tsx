import { useIntl } from 'react-intl'
import { useState } from 'react'
import { AdjustmentsHorizontalIcon, BoltIcon } from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/button'
import { workflowMessages as M } from './workflow-messages'
import { FilterChip } from '@/components/shared/filter-chip'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'

interface FilterOption {
  id: string
  label: string
}

interface WorkflowFiltersProps {
  statuses: ReadonlyArray<FilterOption & { count: number }>
  types: ReadonlyArray<FilterOption>
  status: string | null
  type: string | null
  children?: React.ReactNode
  onStatus: (status: string | null) => void
  onType: (type: string | null) => void
}

export function WorkflowFilters({
  statuses,
  types,
  status,
  type,
  onStatus,
  onType,
  children,
}: WorkflowFiltersProps) {
  const [open, setOpen] = useState(false)
  const intl = useIntl()
  const typeLabel = types.find((option) => option.id === type)?.label
  const filterLabel = intl.formatMessage(M.filter)
  const typeName = intl.formatMessage({
    id: 'admin.automation.workflowFilters.type',
    defaultMessage: 'Type',
  })

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div
        role="group"
        aria-label={intl.formatMessage({
          id: 'admin.automation.workflowFilters.status',
          defaultMessage: 'Status',
        })}
        className="me-auto flex max-w-full items-center gap-0.5 overflow-x-auto"
      >
        {[
          {
            id: null,
            label: intl.formatMessage(M.all),
            count: statuses.reduce((n, item) => n + item.count, 0),
          },
          ...statuses,
        ].map(({ id, label, count }) => (
          <button
            type="button"
            key={id ?? 'all'}
            aria-pressed={id === status}
            className="shrink-0 rounded-md px-2 py-1.5 text-[13px] font-medium text-muted-foreground hover:bg-muted/50 hover:text-foreground aria-pressed:bg-muted aria-pressed:text-foreground"
            onClick={() => onStatus(id)}
          >
            {label}{' '}
            <span className="ms-0.5 text-xs font-normal tabular-nums text-muted-foreground">
              {intl.formatNumber(count)}
            </span>
          </button>
        ))}
      </div>
      <div className="flex min-w-0 flex-1 basis-64 flex-wrap items-center gap-2 @3xl:flex-none @3xl:justify-end">
        {children}
        {type !== null && typeLabel ? (
          <FilterChip
            icon={BoltIcon}
            label={typeName}
            value={typeLabel}
            valueId={type}
            options={[...types]}
            onChange={onType}
            onRemove={() => onType(null)}
          />
        ) : (
          <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
              <Button size="icon-sm" variant="ghost" aria-label={filterLabel} title={filterLabel}>
                <AdjustmentsHorizontalIcon className="size-4" />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-48 p-1">
              <p className="px-2 py-1.5 text-xs font-medium text-muted-foreground">{typeName}</p>
              {types.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  className="flex w-full items-center rounded-md px-2 py-1.5 text-[13px] hover:bg-muted"
                  onClick={() => {
                    onType(option.id)
                    setOpen(false)
                  }}
                >
                  {option.label}
                </button>
              ))}
            </PopoverContent>
          </Popover>
        )}
      </div>
    </div>
  )
}
