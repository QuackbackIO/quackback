/**
 * Import monitors from a CSV or JSON file. Choosing a file runs a dry run,
 * so the preview is the server's own reading: every row with what is wrong
 * with it, and what stops the whole file (too many rows, over the plan).
 * Import creates them only when nothing is wrong. A template with one row of
 * each type can be downloaded.
 */
import { useRef, useState } from 'react'
import { useIntl } from 'react-intl'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Written } from '@/components/shared/written'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { toastError } from '@/lib/client/error-notice'
import { useImportStatusMonitors } from '@/lib/client/mutations/status'
import {
  MAX_MONITOR_IMPORT_CHARS,
  MONITOR_IMPORT_CSV_TEMPLATE,
  type MonitorImportInput,
  type MonitorImportResult,
} from '@/lib/shared/status-monitor-import'
import { cn } from '@/lib/shared/utils'
import { failedLine } from './monitor-labels'

function formatOf(name: string, content: string): MonitorImportInput['format'] {
  if (/\.json$/i.test(name)) return 'json'
  if (/\.csv$/i.test(name)) return 'csv'
  return /^\s*[[{]/.test(content) ? 'json' : 'csv'
}

function downloadTemplate() {
  const url = URL.createObjectURL(new Blob([MONITOR_IMPORT_CSV_TEMPLATE], { type: 'text/csv' }))
  const a = document.createElement('a')
  a.href = url
  a.download = 'monitors.csv'
  a.click()
  URL.revokeObjectURL(url)
}

export default function MonitorImportDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const intl = useIntl()
  const importMonitors = useImportStatusMonitors()
  const fileInput = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<{ name: string; input: MonitorImportInput } | null>(null)
  const [preview, setPreview] = useState<MonitorImportResult | null>(null)
  const [tooLarge, setTooLarge] = useState(false)

  function reset() {
    setFile(null)
    setPreview(null)
    setTooLarge(false)
    if (fileInput.current) fileInput.current.value = ''
  }

  async function choose(chosen: File | undefined) {
    reset()
    if (!chosen) return
    const content = await chosen.text()
    if (content.length > MAX_MONITOR_IMPORT_CHARS) {
      setTooLarge(true)
      return
    }
    const input = { format: formatOf(chosen.name, content), content }
    setFile({ name: chosen.name, input })
    try {
      setPreview(await importMonitors.mutateAsync({ ...input, dryRun: true }))
    } catch (error) {
      toastError(error, failedLine(intl))
    }
  }

  async function run() {
    if (!file) return
    try {
      const result = await importMonitors.mutateAsync({ ...file.input, dryRun: false })
      if (result.created > 0 && result.errors.length === 0) {
        toast.success(
          intl.formatMessage(
            {
              id: 'admin.status.monitors.import.done',
              defaultMessage:
                '{count, plural, one {# monitor imported} other {# monitors imported}}',
            },
            { count: result.created }
          )
        )
        reset()
        onOpenChange(false)
      } else {
        setPreview(result)
      }
    } catch (error) {
      toastError(error, failedLine(intl))
    }
  }

  const ready =
    preview !== null &&
    preview.errors.length === 0 &&
    preview.rows.length > 0 &&
    preview.rows.every((r) => r.errors.length === 0)
  const wrongRows = preview?.rows.filter((r) => r.errors.length > 0).length ?? 0

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset()
        onOpenChange(next)
      }}
    >
      <DialogContent className="sm:max-w-2xl" data-monitor-import="">
        <DialogHeader>
          <DialogTitle>
            {intl.formatMessage({
              id: 'admin.status.monitors.import.title',
              defaultMessage: 'Import monitors',
            })}
          </DialogTitle>
          <DialogDescription>
            {intl.formatMessage({
              id: 'admin.status.monitors.import.description',
              defaultMessage:
                'A CSV or JSON file with name, type, url, interval, keyword, group, public_name and visibility.',
            })}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInput}
            type="file"
            accept=".csv,.json,text/csv,application/json"
            className="text-sm"
            aria-label={intl.formatMessage({
              id: 'admin.status.monitors.import.file',
              defaultMessage: 'File to import',
            })}
            onChange={(e) => void choose(e.target.files?.[0])}
          />
          <Button
            type="button"
            variant="link"
            size="sm"
            className="ms-auto"
            onClick={downloadTemplate}
          >
            {intl.formatMessage({
              id: 'admin.status.monitors.import.template',
              defaultMessage: 'Download template',
            })}
          </Button>
        </div>

        {tooLarge && (
          <p role="alert" className="text-sm text-destructive">
            {intl.formatMessage({
              id: 'admin.status.monitors.import.tooLarge',
              defaultMessage: 'This file is too large. Import at most 200 monitors at a time.',
            })}
          </p>
        )}

        {preview && (
          <div className="space-y-2" data-import-preview="">
            {preview.errors.map((error) => (
              <p key={error} role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ))}
            {preview.rows.length > 0 && (
              <p className="text-xs text-muted-foreground">
                {wrongRows > 0
                  ? intl.formatMessage(
                      {
                        id: 'admin.status.monitors.import.wrongRows',
                        defaultMessage:
                          '{count, plural, one {# row needs fixing} other {# rows need fixing}}. Nothing is imported until every row is right.',
                      },
                      { count: wrongRows }
                    )
                  : intl.formatMessage(
                      {
                        id: 'admin.status.monitors.import.readyRows',
                        defaultMessage:
                          '{count, plural, one {# monitor is ready} other {# monitors are ready}} to import.',
                      },
                      { count: preview.rows.length }
                    )}
              </p>
            )}
            <div className="max-h-80 overflow-auto rounded-md border border-border/60">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-muted/60 text-start text-muted-foreground">
                  <tr>
                    <th className="px-2 py-1.5 font-medium">
                      {intl.formatMessage({
                        id: 'admin.status.monitors.import.row',
                        defaultMessage: 'Row',
                      })}
                    </th>
                    <th className="px-2 py-1.5 font-medium">
                      {intl.formatMessage({
                        id: 'admin.status.monitors.form.name',
                        defaultMessage: 'Friendly name',
                      })}
                    </th>
                    <th className="px-2 py-1.5 font-medium">
                      {intl.formatMessage({
                        id: 'admin.status.monitors.page.type',
                        defaultMessage: 'Type',
                      })}
                    </th>
                    <th className="px-2 py-1.5 font-medium">
                      {intl.formatMessage({
                        id: 'admin.status.monitors.import.target',
                        defaultMessage: 'URL or host',
                      })}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {preview.rows.map((row) => (
                    <tr
                      key={row.row}
                      data-import-row={row.row}
                      className={cn(
                        'border-t border-border/50 align-top',
                        row.errors.length > 0 && 'bg-destructive/5'
                      )}
                    >
                      <td className="px-2 py-1.5 tabular-nums text-muted-foreground">{row.row}</td>
                      <td className="px-2 py-1.5">
                        <Written as="div" className="font-medium">
                          {row.name}
                        </Written>
                        {row.errors.map((error) => (
                          <div key={error} className="text-destructive">
                            {error}
                          </div>
                        ))}
                      </td>
                      <td className="px-2 py-1.5">{row.type}</td>
                      <td className="px-2 py-1.5 break-all font-mono">{row.target ?? ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            {intl.formatMessage({ id: 'admin.status.monitors.cancel', defaultMessage: 'Cancel' })}
          </Button>
          <Button
            type="button"
            onClick={() => void run()}
            disabled={!ready || importMonitors.isPending}
          >
            {intl.formatMessage(
              {
                id: 'admin.status.monitors.import.run',
                defaultMessage:
                  '{count, plural, =0 {Import} one {Import # monitor} other {Import # monitors}}',
              },
              { count: ready ? preview.rows.length : 0 }
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
