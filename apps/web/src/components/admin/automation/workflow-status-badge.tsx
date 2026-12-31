import { useIntl } from 'react-intl'
import { Pause } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import type { WorkflowDTO } from '@/lib/server/functions/workflows'

export const workflowStatusLabels = {
  live: { id: 'admin.automation.workflows.live', defaultMessage: 'Live' },
  paused: { id: 'admin.automation.workflows.paused', defaultMessage: 'Paused' },
  draft: { id: 'admin.automation.workflows.draft', defaultMessage: 'Draft' },
}

export function WorkflowStatusBadge({ status }: { status: WorkflowDTO['status'] }) {
  const intl = useIntl()
  return (
    <Badge
      data-status={status}
      variant={status === 'live' ? 'success' : status === 'paused' ? 'ghost' : 'secondary'}
      className="gap-1.5 rounded-full font-medium leading-4 data-[status=paused]:bg-warning/10 data-[status=paused]:text-foreground"
    >
      {status === 'paused' ? (
        <Pause aria-hidden className="size-2.5 fill-current text-warning" />
      ) : (
        <span
          aria-hidden
          className={
            status === 'live'
              ? 'size-1.5 rounded-full bg-success'
              : 'size-1.5 rounded-full border border-current'
          }
        />
      )}
      {intl.formatMessage(workflowStatusLabels[status])}
    </Badge>
  )
}
