/**
 * Confirms archiving a custom field, listing first the saved views and
 * workflows that use it. Loaded when it is asked for.
 */
import type { ReactNode } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { useQuery } from '@tanstack/react-query'
import { AreaMessages } from '@/components/shared/area-messages'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { WarningBox } from '@/components/shared/warning-box'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'

export interface FieldUsage {
  views: string[]
  hiddenViews: number
  workflows: { name: string; live: boolean }[]
  hiddenWorkflows: number
  live: number
}

interface ArchiveFieldDialogProps {
  /** Tells one field's usage from another's. */
  field: string
  loadUsage: () => Promise<FieldUsage>
  title: string
  description: string
  confirmLabel: string
  isPending?: boolean
  onConfirm: () => void | Promise<void>
  onClose: () => void
}

export default function ArchiveFieldDialog({
  field,
  loadUsage,
  onClose,
  ...dialog
}: ArchiveFieldDialogProps) {
  const { data, isFetching, isError, refetch } = useQuery({
    queryKey: ['admin', 'field-usage', field],
    queryFn: loadUsage,
    gcTime: 0,
  })
  return (
    <ConfirmDialog
      {...dialog}
      open
      onOpenChange={(open) => !open && onClose()}
      confirmDisabled={!data || isFetching}
    >
      <AreaMessages area="adminFieldArchive" fallback={<Skeleton className="h-5 w-40" />}>
        {data ? (
          <Usage usage={data} />
        ) : isError && !isFetching ? (
          <div className="flex items-center gap-3 text-sm" role="alert">
            <FormattedMessage
              id="admin.settings.fieldArchive.failed"
              defaultMessage="Couldn’t check where this field is used."
            />
            <Button type="button" variant="outline" size="sm" onClick={() => void refetch()}>
              <FormattedMessage id="admin.settings.fieldArchive.retry" defaultMessage="Try again" />
            </Button>
          </div>
        ) : (
          <Skeleton className="h-5 w-40" />
        )}
      </AreaMessages>
    </ConfirmDialog>
  )
}

function Usage({ usage }: { usage: FieldUsage }) {
  const intl = useIntl()
  return (
    <div className="space-y-4">
      {usage.live > 0 && (
        <WarningBox
          variant="warning"
          title={intl.formatMessage(
            {
              id: 'admin.settings.fieldArchive.pauses',
              defaultMessage:
                '{count, plural, one {# live workflow will be paused} other {# live workflows will be paused}}',
            },
            { count: usage.live }
          )}
          description={
            <FormattedMessage
              id="admin.settings.fieldArchive.staysPaused"
              defaultMessage="Restoring the field won’t turn workflows back on."
            />
          }
        />
      )}
      <UsageList
        title={
          <FormattedMessage id="admin.settings.fieldArchive.views" defaultMessage="Saved views" />
        }
        names={usage.views}
        hidden={usage.hiddenViews}
      />
      <UsageList
        title={
          <FormattedMessage id="admin.settings.fieldArchive.workflows" defaultMessage="Workflows" />
        }
        names={usage.workflows.map((workflow) => workflow.name)}
        hidden={usage.hiddenWorkflows}
      />
    </div>
  )
}

function UsageList({
  title,
  names,
  hidden,
}: {
  title: ReactNode
  names: string[]
  hidden: number
}) {
  if (!names.length && !hidden) return null
  return (
    <div className="space-y-1 text-sm">
      <p className="text-xs font-medium text-muted-foreground">{title}</p>
      <ul className="max-h-40 space-y-1 overflow-y-auto [overflow-wrap:anywhere]">
        {names.map((name, i) => (
          <li key={i} dir="auto">
            {name}
          </li>
        ))}
        {hidden > 0 && (
          <li className="text-muted-foreground">
            <FormattedMessage
              id="admin.settings.fieldArchive.hidden"
              defaultMessage="{count} not visible to you"
              values={{ count: hidden }}
            />
          </li>
        )}
      </ul>
    </div>
  )
}
