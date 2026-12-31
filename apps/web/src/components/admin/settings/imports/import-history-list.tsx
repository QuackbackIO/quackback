import { useQuery } from '@tanstack/react-query'
import { ArrowDownTrayIcon } from '@heroicons/react/24/outline'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { EmptyState } from '@/components/shared/empty-state'
import { TimeAgo } from '@/components/ui/time-ago'
import { ArchiveBoxIcon } from '@heroicons/react/24/solid'
import { FormattedMessage, useIntl } from 'react-intl'
import { settingsQueries } from '@/lib/client/queries/settings'
import { RUN_STATUS } from './imports-words'
import { RunTotals } from './run-totals'
import type { ImportRunListItem } from '@/lib/server/functions/data-runs'

const IN_FLIGHT_STATUSES = new Set(['pending', 'dry_run', 'running'])

const STATUS_VARIANT: Record<
  ImportRunListItem['status'],
  'secondary' | 'default' | 'destructive' | 'success'
> = {
  pending: 'secondary',
  dry_run: 'secondary',
  running: 'default',
  completed: 'secondary',
  failed: 'destructive',
}

const SOURCE_LABEL: Record<ImportRunListItem['source'], string> = {
  csv: 'CSV',
  uservoice: 'UserVoice',
  canny: 'Canny',
  api: 'API',
}

function downloadErrorReport(run: ImportRunListItem): void {
  const blob = new Blob([JSON.stringify(run.errorReport ?? [], null, 2)], {
    type: 'application/json',
  })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `import-errors-${run.id}.json`
  a.click()
  URL.revokeObjectURL(url)
}

export function ImportHistoryList() {
  const intl = useIntl()
  const statusLabel = (status: ImportRunListItem['status']) =>
    intl.formatMessage(RUN_STATUS[status === 'running' ? 'importing' : status])
  const { data: runs, isLoading } = useQuery({
    ...settingsQueries.importRuns(),
    refetchInterval: (query) => {
      const rows = query.state.data
      return rows?.some((r) => IN_FLIGHT_STATUSES.has(r.status)) ? 2000 : false
    },
  })

  if (isLoading) {
    return (
      <p className="text-sm text-muted-foreground">
        <FormattedMessage
          id="admin.settings.imports.importHistory.loading"
          defaultMessage="Loading import history…"
        />
      </p>
    )
  }

  if (!runs || runs.length === 0) {
    return (
      <EmptyState
        icon={ArchiveBoxIcon}
        title={intl.formatMessage({
          id: 'admin.settings.imports.importHistory.emptyTitle',
          defaultMessage: 'No imports yet',
        })}
        description={intl.formatMessage({
          id: 'admin.settings.imports.importHistory.emptyDescription',
          defaultMessage: 'Runs you start above show up here with their status and counts.',
        })}
        className="py-8"
      />
    )
  }

  return (
    <div className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>
              <FormattedMessage
                id="admin.settings.imports.importHistory.source"
                defaultMessage="Source"
              />
            </TableHead>
            <TableHead>
              <FormattedMessage
                id="admin.settings.imports.importHistory.file"
                defaultMessage="File"
              />
            </TableHead>
            <TableHead>
              <FormattedMessage
                id="admin.settings.imports.importHistory.status"
                defaultMessage="Status"
              />
            </TableHead>
            <TableHead>
              <FormattedMessage
                id="admin.settings.imports.importHistory.counts"
                defaultMessage="Counts"
              />
            </TableHead>
            <TableHead>
              <FormattedMessage
                id="admin.settings.imports.importHistory.started"
                defaultMessage="Started"
              />
            </TableHead>
            <TableHead className="text-end">
              <FormattedMessage
                id="admin.settings.imports.importHistory.errors"
                defaultMessage="Errors"
              />
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {runs.map((run) => (
            <TableRow key={run.id}>
              <TableCell>{SOURCE_LABEL[run.source]}</TableCell>
              <TableCell className="max-w-[220px] truncate" title={run.fileName} dir="auto">
                {run.fileName}
              </TableCell>
              <TableCell>
                {run.status === 'completed' ? (
                  <span className="text-sm text-muted-foreground">{statusLabel(run.status)}</span>
                ) : (
                  <Badge variant={STATUS_VARIANT[run.status]}>{statusLabel(run.status)}</Badge>
                )}
              </TableCell>
              <TableCell className="text-sm text-muted-foreground">
                {run.totals ? <RunTotals totals={run.totals} /> : '-'}
              </TableCell>
              <TableCell className="text-sm text-muted-foreground">
                <TimeAgo date={run.createdAt} />
              </TableCell>
              <TableCell className="text-end">
                {run.errorReport && run.errorReport.length > 0 ? (
                  <Button variant="ghost" size="sm" onClick={() => downloadErrorReport(run)}>
                    <ArrowDownTrayIcon className="size-4" />
                    {run.errorReport.length}
                  </Button>
                ) : (
                  <span className="text-sm text-muted-foreground">0</span>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}
