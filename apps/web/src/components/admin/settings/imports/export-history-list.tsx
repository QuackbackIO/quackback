import { useReducer, useEffect } from 'react'
import { useHydrated } from '@tanstack/react-router'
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
import { FormattedMessage, useIntl } from 'react-intl'
import { formatBytesIn, RUN_STATUS, summarizeEntityCountsIn } from './imports-words'
import { ArchiveBoxIcon } from '@heroicons/react/24/solid'
import { settingsQueries } from '@/lib/client/queries/settings'
import type { ExportRunListItem } from '@/lib/server/functions/data-runs'

const IN_FLIGHT_STATUSES = new Set<ExportRunListItem['status']>(['pending', 'running'])

const STATUS_VARIANT: Record<
  ExportRunListItem['status'],
  'secondary' | 'default' | 'destructive' | 'success'
> = {
  pending: 'secondary',
  running: 'default',
  completed: 'secondary',
  failed: 'destructive',
}

function isExpired(run: ExportRunListItem): boolean {
  return run.expiresAt != null && new Date(run.expiresAt).getTime() < Date.now()
}

function ExportExpiry({ expiresAt }: { expiresAt: string }) {
  const intl = useIntl()
  const hydrated = useHydrated()
  const expiry = new Date(expiresAt)
  if (!Number.isFinite(expiry.getTime())) return null

  // Even the same zone can be spelled differently by the server and the
  // browser (GMT vs GMT+0). Keep a readable UTC value until hydration.
  const date = hydrated
    ? intl.formatDate(expiry, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        timeZoneName: 'short',
      })
    : `${expiry.toISOString().slice(0, 16).replace('T', ' ')} UTC`

  return (
    <FormattedMessage
      id="admin.settings.imports.archive.until"
      defaultMessage="Available until {date}"
      values={{ date }}
    />
  )
}

export function ExportHistoryList() {
  const intl = useIntl()
  const statusLabel = (status: ExportRunListItem['status']) =>
    intl.formatMessage(RUN_STATUS[status === 'running' ? 'exporting' : status])
  const { data: runs, isLoading } = useQuery({
    ...settingsQueries.exportRuns(),
    refetchInterval: (query) => {
      const rows = query.state.data
      return rows?.some((r) => IN_FLIGHT_STATUSES.has(r.status)) ? 2000 : false
    },
  })

  const [tick, refresh] = useReducer((i: number) => i + 1, 0)
  const nextExpiry = Math.min(
    ...(runs ?? [])
      .filter((r) => r.status === 'completed' && r.expiresAt && !isExpired(r))
      .map((r) => new Date(r.expiresAt!).getTime())
  )
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return
    const timer = setTimeout(
      () => refresh(),
      Math.min(2147483647, Math.max(0, nextExpiry - Date.now() + 50))
    )
    return () => clearTimeout(timer)
  }, [nextExpiry, tick])
  const newest = runs?.find((r) => r.status === 'completed' && !isExpired(r))
  if (isLoading) {
    return (
      <p className="text-sm text-muted-foreground">
        <FormattedMessage
          id="admin.settings.imports.exportHistory.loading"
          defaultMessage="Loading export history…"
        />
      </p>
    )
  }

  if (!runs || runs.length === 0) {
    return (
      <EmptyState
        icon={ArchiveBoxIcon}
        title={intl.formatMessage({
          id: 'admin.settings.imports.exportHistory.emptyTitle',
          defaultMessage: 'No exports yet',
        })}
        description={intl.formatMessage({
          id: 'admin.settings.imports.exportHistory.emptyDescription',
          defaultMessage: 'Workspace exports you start above show up here with a download link.',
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
                id="admin.settings.imports.exportHistory.started"
                defaultMessage="Started"
              />
            </TableHead>
            <TableHead>
              <FormattedMessage
                id="admin.settings.imports.exportHistory.size"
                defaultMessage="Size"
              />
            </TableHead>
            <TableHead>
              <FormattedMessage
                id="admin.settings.imports.exportHistory.contents"
                defaultMessage="Contents"
              />
            </TableHead>
            <TableHead>
              <FormattedMessage
                id="admin.settings.imports.exportHistory.status"
                defaultMessage="Status"
              />
            </TableHead>
            <TableHead className="text-end">
              <FormattedMessage
                id="admin.settings.imports.exportHistory.download"
                defaultMessage="Download"
              />
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {runs.map((run) => (
            <TableRow key={run.id}>
              <TableCell className="text-sm text-muted-foreground">
                <TimeAgo date={run.createdAt} />
              </TableCell>
              <TableCell className="text-sm text-muted-foreground">
                {run.sizeBytes != null ? formatBytesIn(intl, run.sizeBytes) : '-'}
              </TableCell>
              <TableCell
                className="max-w-[260px] truncate text-sm text-muted-foreground"
                title={
                  run.error ??
                  (run.entityCounts ? summarizeEntityCountsIn(intl, run.entityCounts) : '')
                }
              >
                {run.status === 'failed' ? (
                  run.error ? (
                    <span dir="auto">{run.error}</span>
                  ) : (
                    <FormattedMessage
                      id="admin.settings.imports.exportHistory.failed"
                      defaultMessage="Export failed"
                    />
                  )
                ) : run.entityCounts ? (
                  summarizeEntityCountsIn(intl, run.entityCounts)
                ) : (
                  '-'
                )}
              </TableCell>
              <TableCell>
                {run.status === 'completed' ? (
                  <span className="text-sm text-muted-foreground">{statusLabel(run.status)}</span>
                ) : (
                  <Badge variant={STATUS_VARIANT[run.status]}>{statusLabel(run.status)}</Badge>
                )}
              </TableCell>
              <TableCell className="text-end">
                {run.status === 'completed' && !isExpired(run) ? (
                  <>
                    <Button variant="ghost" size="sm" asChild>
                      <a href={`/api/export/runs/${run.id}/download`}>
                        {run === newest ? (
                          <img alt="" src="/illustrations/zip.svg" className="size-6" />
                        ) : (
                          <ArrowDownTrayIcon className="size-4" />
                        )}
                        <FormattedMessage
                          id="admin.settings.imports.archive.zip"
                          defaultMessage="Download ZIP"
                        />
                      </a>
                    </Button>
                    {run.expiresAt && (
                      <div className="text-xs text-muted-foreground">
                        <ExportExpiry expiresAt={run.expiresAt} />
                      </div>
                    )}
                  </>
                ) : run.status === 'completed' && isExpired(run) ? (
                  <span className="text-sm text-muted-foreground">
                    <FormattedMessage
                      id="admin.settings.imports.exportHistory.expired"
                      defaultMessage="Expired"
                    />
                  </span>
                ) : (
                  <span className="text-sm text-muted-foreground">-</span>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}
