import { useIntl } from 'react-intl'
import { ChevronRightIcon, Squares2X2Icon } from '@heroicons/react/24/solid'
import { workflowMessages as M } from './workflow-messages'

export function TemplateShortcut({ onClick }: { onClick: () => void }) {
  const intl = useIntl()
  return (
    <button
      type="button"
      className="flex w-full items-center gap-3 rounded-xl border bg-card p-3.5 text-start transition-colors hover:border-primary/40"
      onClick={onClick}
    >
      <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-warning/10 text-warning">
        <Squares2X2Icon className="size-[18px]" />
      </span>
      <span className="flex-1">
        <span className="block text-sm font-medium">{intl.formatMessage(M.workflowTemplate)}</span>
        <span className="text-xs text-muted-foreground">{intl.formatMessage(M.templateHint)}</span>
      </span>
      <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground rtl:-scale-x-100" />
    </button>
  )
}
