import { useIntl, type MessageDescriptor } from 'react-intl'
import { ChevronDownIcon } from '@heroicons/react/24/solid'
import { SegmentedControl } from '@/components/shared/segmented-control'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import type { ConnectorToolPolicy } from '@/lib/shared/assistant/connectors'

const OPTIONS: Array<{ value: ConnectorToolPolicy; label: MessageDescriptor }> = [
  { value: 'always', label: { id: 'admin.automation.policyDial.allow', defaultMessage: 'Allow' } },
  { value: 'approval', label: { id: 'admin.automation.policyDial.ask', defaultMessage: 'Ask' } },
  { value: 'never', label: { id: 'admin.automation.policyDial.never', defaultMessage: 'Never' } },
]

/** The three choices in the page language. */
function useOptions(): Array<{ value: ConnectorToolPolicy; label: string }> {
  const intl = useIntl()
  return OPTIONS.map((option) => ({ value: option.value, label: intl.formatMessage(option.label) }))
}

/** Allow / Ask / Never for one tool. Stored values are always / approval / never. */
export function PolicyDial({
  value,
  onChange,
  labelledBy,
}: {
  value: ConnectorToolPolicy
  onChange: (next: ConnectorToolPolicy) => void
  labelledBy?: string
}) {
  const intl = useIntl()
  const options = useOptions()
  return (
    <SegmentedControl
      label={
        labelledBy ??
        intl.formatMessage({
          id: 'admin.automation.policyDial.permission',
          defaultMessage: 'Permission',
        })
      }
      options={options}
      value={value}
      onChange={onChange}
    />
  )
}

export function PolicyDefaultSelect({
  value,
  onChange,
}: {
  value: ConnectorToolPolicy
  onChange: (next: ConnectorToolPolicy) => void
}) {
  const options = useOptions()
  const current = options.find((option) => option.value === value) ?? options[0]!
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 text-[13px] font-medium">
        {current.label}
        <ChevronDownIcon className="size-3.5 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {options.map((option) => (
          <DropdownMenuItem key={option.value} onClick={() => onChange(option.value)}>
            {option.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
