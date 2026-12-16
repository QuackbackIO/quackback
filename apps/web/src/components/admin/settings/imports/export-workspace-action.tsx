import { useRef, useState } from 'react'
import { createId, type ExportRunId } from '@quackback/ids'
import { FormattedMessage, useIntl } from 'react-intl'
import { useQuery } from '@tanstack/react-query'
import { ArrowDownTrayIcon } from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/button'
import { TimeAgo } from '@/components/ui/time-ago'
import { toast } from 'sonner'
import { settingsQueries } from '@/lib/client/queries/settings'

const IN_FLIGHT_STATUSES = new Set(['pending', 'running'])

/**
 * The workspace export action: starts the async export and reflects
 * the in-flight run. Shares the ['export-runs'] query cache with the history
 * list, so starting a run here immediately polls/disables everywhere.
 */
export function ExportWorkspaceAction() {
  const intl = useIntl()
  const unconfirmed = useRef<ExportRunId | null>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)

  const { data: runs, refetch } = useQuery({
    ...settingsQueries.exportRuns(),
    refetchInterval: (query) =>
      query.state.data?.some((r) => IN_FLIGHT_STATUSES.has(r.status)) ? 2000 : false,
  })
  const activeRun = runs?.find((r) => IN_FLIGHT_STATUSES.has(r.status))

  async function startExport() {
    setIsSubmitting(true)
    try {
      // A background refresh may have found the original run since our
      // last check. Keep retrying its id until we can acknowledge it.
      const pending = unconfirmed.current
      const id = pending ?? createId('export_run')
      const response = await fetch('/api/export/workspace', {
        method: 'POST',
        headers: { 'X-Quackback-Export-Id': id },
      }).catch(() => null)
      const history = await refetch()
      const status = response?.status
      const uncertain = status === undefined || status === 408 || status >= 500
      const run = history.data?.find((item) => item.id === id)
      // A busy workspace can block a retry even though the earlier POST
      // is still in flight. A conflict says nothing about our own request.
      const unresolved = pending !== null && status !== 202 && status !== 400 && status !== 422
      unconfirmed.current = !run && (uncertain || unresolved) ? id : null
      const confirmed = run && (uncertain || status === 409)
      if (run?.status !== 'failed' && (status === 202 || confirmed)) {
        toast.success(
          intl.formatMessage({
            id: 'admin.settings.imports.export.started',
            defaultMessage: 'Export started. It will appear below in a moment.',
          })
        )
      } else if (status === 409) {
        toast.info(
          intl.formatMessage({
            id: 'admin.settings.imports.export.alreadyRunning',
            defaultMessage: 'An export is already running.',
          })
        )
      } else if (status === 403) {
        toast.error(
          intl.formatMessage({
            id: 'admin.settings.imports.export.notAllowed',
            defaultMessage: 'Only admins can export workspace data.',
          })
        )
      } else {
        toast.error(
          intl.formatMessage({
            id: 'admin.settings.imports.export.failed',
            defaultMessage: 'Could not start the export. Please try again.',
          })
        )
      }
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <div className="flex items-center gap-3">
      <Button onClick={startExport} disabled={isSubmitting || activeRun != null}>
        <ArrowDownTrayIcon className="size-4" />
        {activeRun
          ? intl.formatMessage({
              id: 'admin.settings.imports.export.exporting',
              defaultMessage: 'Exporting…',
            })
          : intl.formatMessage({
              id: 'admin.settings.imports.export.export',
              defaultMessage: 'Export',
            })}
      </Button>
      {activeRun && (
        <span className="text-sm text-muted-foreground">
          <FormattedMessage
            id="admin.settings.imports.export.startedAgo"
            defaultMessage="started {time}"
            values={{ time: <TimeAgo date={activeRun.createdAt} /> }}
          />
        </span>
      )}
    </div>
  )
}
