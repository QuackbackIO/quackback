import { useIntl } from 'react-intl'
import type { UseQueryResult } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { useLocalDateFormatter } from '@/components/ui/local-date'

/** Keep a cached result visible, but never invent health or a 404 after a read error. */
export function monitorReadError(...queries: UseQueryResult[]) {
  const failed = queries.filter((query) => query.isError)
  if (!failed.length) return null
  return (
    <MonitorLoadError
      updatedAt={Math.min(...failed.map((query) => query.dataUpdatedAt))}
      busy={failed.some((query) => query.isFetching)}
      retry={() => failed.forEach((query) => void query.refetch())}
    />
  )
}

function MonitorLoadError({
  retry,
  busy,
  updatedAt,
}: {
  retry: () => void
  busy: boolean
  updatedAt: number
}) {
  const intl = useIntl()
  const formatDate = useLocalDateFormatter()
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/40 p-3 text-sm"
    >
      <span>
        {updatedAt
          ? intl.formatMessage(
              {
                id: 'admin.status.monitors.refreshFailed',
                defaultMessage: 'Refresh failed. Showing results from {time}.',
              },
              {
                time: formatDate(new Date(updatedAt), {
                  month: 'short',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                }),
              }
            )
          : intl.formatMessage({
              id: 'admin.status.monitors.loadFailed',
              defaultMessage: 'Could not load monitor data.',
            })}
      </span>
      <Button type="button" variant="outline" size="sm" disabled={busy} onClick={retry}>
        {busy
          ? intl.formatMessage({
              id: 'admin.status.overview.retrying',
              defaultMessage: 'Retrying…',
            })
          : intl.formatMessage({ id: 'admin.status.overview.retry', defaultMessage: 'Try again' })}
      </Button>
    </div>
  )
}
