import { useEffect, useRef, useState } from 'react'
import { defineMessages, FormattedMessage, useIntl } from 'react-intl'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowUpTrayIcon,
  CheckCircleIcon,
  ExclamationCircleIcon,
  ArrowDownTrayIcon,
} from '@heroicons/react/24/solid'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Badge } from '@/components/ui/badge'
import { toast } from 'sonner'
import { adminQueries } from '@/lib/client/queries/admin'
import { CSV_TEMPLATE } from '@/lib/shared/schemas/import'
import type { ImportRunListItem } from '@/lib/server/functions/data-runs'
import { importRefusalText } from './imports-words'
import { RunTotals } from './run-totals'

type Step = 'idle' | 'reviewing' | 'committing' | 'done' | 'failed'

interface PreviewResponse {
  attemptId?: string
  targetBoardId?: string
  totalRows: number
  counts: {
    byBoard: Record<string, number>
    byStatus: Record<string, number>
    byAuthor: Record<string, number>
  }
  creates: { boards: string[]; statuses: string[]; tags: string[] }
  sample: {
    row: number
    title: string
    board: string | null
    status: string | null
    author: string
    isNewAuthor: boolean
    voteCount: number
    action: 'create' | 'update'
  }[]
  errors: { row: number; message: string; field?: string }[]
  skipped?: number
  updatedCount: number
}

/** The kind of CSV being brought in. Every source follows the same template; the hint says how to map it. */
const SOURCE_WORDS = defineMessages({
  feedbackPortal: {
    id: 'admin.settings.imports.csv.sourceFeedbackPortal',
    defaultMessage: 'Feedback portal CSV',
  },
  feedbackPortalHint: {
    id: 'admin.settings.imports.csv.sourceFeedbackPortalHint',
    defaultMessage: 'Boards, posts, votes and comments from a feedback portal CSV export.',
  },
  supportSuite: {
    id: 'admin.settings.imports.csv.sourceSupportSuite',
    defaultMessage: 'Support suite CSV',
  },
  supportSuiteHint: {
    id: 'admin.settings.imports.csv.sourceSupportSuiteHint',
    defaultMessage: 'Help articles and conversation history from a support suite CSV export.',
  },
  helpCenter: {
    id: 'admin.settings.imports.csv.sourceHelpCenter',
    defaultMessage: 'Help center CSV',
  },
  helpCenterHint: {
    id: 'admin.settings.imports.csv.sourceHelpCenterHint',
    defaultMessage: 'Categories and articles from a help center CSV export.',
  },
})

const IMPORT_SOURCES = [
  {
    value: 'feedback_portal',
    label: SOURCE_WORDS.feedbackPortal,
    hint: SOURCE_WORDS.feedbackPortalHint,
  },
  {
    value: 'support_suite',
    label: SOURCE_WORDS.supportSuite,
    hint: SOURCE_WORDS.supportSuiteHint,
  },
  {
    value: 'help_center',
    label: SOURCE_WORDS.helpCenter,
    hint: SOURCE_WORDS.helpCenterHint,
  },
] as const

const IN_FLIGHT_RUN_STATUSES = new Set(['pending', 'dry_run', 'running'])

// A visible template link must work even before React attaches event handlers.
const TEMPLATE_URL = `data:text/csv;charset=utf-8,${encodeURIComponent(CSV_TEMPLATE)}`

/**
 * Template-driven CSV import: download the template, fill it in, upload,
 * review the dry-run (counts + what would be auto-created), commit. The
 * server contract is the template itself, with no column-mapping step.
 */
export function ImportCsv() {
  const intl = useIntl()
  const queryClient = useQueryClient()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [step, setStep] = useState<Step>('idle')
  const [file, setFile] = useState<File | null>(null)
  const [source, setSource] = useState<string>(IMPORT_SOURCES[0].value)
  const [boardId, setBoardId] = useState<string>('')
  const [preview, setPreview] = useState<PreviewResponse | null>(null)
  const [runId, setRunId] = useState<string | null>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)

  const boardsQuery = useQuery(adminQueries.boardsForSettings())
  const boards = boardsQuery.data ?? []

  const runQuery = useQuery({
    queryKey: ['import-run', runId],
    enabled: step === 'committing' && runId != null,
    refetchInterval: (query) => {
      const run = query.state.data as ImportRunListItem | undefined
      return run && IN_FLIGHT_RUN_STATUSES.has(run.status) ? 1500 : false
    },
    queryFn: async () => {
      const res = await fetch(`/api/import/runs/${runId}`)
      if (!res.ok) throw new Error('Failed to load import run')
      const body = (await res.json()) as { run: ImportRunListItem }
      return body.run
    },
  })
  const run = runQuery.data as ImportRunListItem | undefined

  // Flip out of the polling step once the run settles.
  useEffect(() => {
    if (step === 'committing' && run && !IN_FLIGHT_RUN_STATUSES.has(run.status)) {
      setStep(run.status === 'completed' ? 'done' : 'failed')
      void queryClient.invalidateQueries({ queryKey: ['import-runs'] })
      void queryClient.invalidateQueries({ queryKey: adminQueries.boardsForSettings().queryKey })
      void queryClient.invalidateQueries({ queryKey: adminQueries.boardsWithCounts().queryKey })
    }
  }, [step, run, queryClient])

  function reset() {
    setStep('idle')
    setFile(null)
    setPreview(null)
    setRunId(null)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  async function handleFileChosen(chosen: File) {
    setIsSubmitting(true)
    try {
      const res = await fetch('/api/import', {
        method: 'POST',
        body: buildFormDataFor(chosen, boardId, 'dry_run'),
      })
      const body = await res.json()
      if (!res.ok) {
        toast.error(
          importRefusalText(
            intl,
            body,
            intl.formatMessage({
              id: 'admin.settings.imports.csv.couldNotRead',
              defaultMessage: 'Could not read that CSV',
            })
          )
        )
        if (fileInputRef.current) fileInputRef.current.value = ''
        return
      }
      setFile(chosen)
      setPreview(body as PreviewResponse)
      setStep('reviewing')
    } catch {
      toast.error(
        intl.formatMessage({
          id: 'admin.settings.imports.csv.couldNotRead',
          defaultMessage: 'Could not read that CSV',
        })
      )
    } finally {
      setIsSubmitting(false)
    }
  }

  async function handleCommit() {
    if (!file || !preview) return
    setIsSubmitting(true)
    try {
      // Retry the same review, even when the workspace's default board
      // changed after the preview. A new review gets its own attempt ID.
      const data = buildFormDataFor(file, boardId || preview.targetBoardId || '', 'commit')
      if (preview.attemptId) data.set('attemptId', preview.attemptId)
      const res = await fetch('/api/import', { method: 'POST', body: data })
      const body = await res.json()
      if (res.status !== 202) {
        toast.error(
          importRefusalText(
            intl,
            body,
            intl.formatMessage({
              id: 'admin.settings.imports.csv.couldNotStart',
              defaultMessage: 'Could not start the import',
            })
          )
        )
        return
      }
      setRunId(body.runId as string)
      setStep('committing')
    } catch {
      toast.error(
        intl.formatMessage({
          id: 'admin.settings.imports.csv.couldNotStart',
          defaultMessage: 'Could not start the import',
        })
      )
    } finally {
      setIsSubmitting(false)
    }
  }

  if (step === 'committing' || step === 'done' || step === 'failed') {
    return <ImportProgress step={step} run={run} onReset={reset} />
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <label>
          <span className="sr-only">
            <FormattedMessage id="admin.settings.imports.csv.source" defaultMessage="Source" />
          </span>
          <Select value={source} onValueChange={setSource}>
            <SelectTrigger className="min-w-[200px] max-w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {IMPORT_SOURCES.map((s) => (
                <SelectItem key={s.value} value={s.value}>
                  {intl.formatMessage(s.label)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>
        <Select value={boardId} onValueChange={setBoardId}>
          <SelectTrigger className="min-w-[240px] max-w-full">
            <SelectValue
              placeholder={intl.formatMessage({
                id: 'admin.settings.imports.csv.defaultBoard',
                defaultMessage: 'Default board (optional)',
              })}
            />
          </SelectTrigger>
          <SelectContent>
            {boards.map((b) => (
              <SelectItem key={b.id} value={b.id}>
                <span dir="auto">{b.name}</span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button variant="outline" size="sm" asChild>
          <a href={TEMPLATE_URL} download="import-template.csv">
            <ArrowDownTrayIcon className="size-4" />
            <FormattedMessage
              id="admin.settings.imports.csv.downloadTemplate"
              defaultMessage="Download template"
            />
          </a>
        </Button>
      </div>

      {step === 'idle' && (
        <p className="text-[13px] text-muted-foreground">
          {intl.formatMessage(
            (IMPORT_SOURCES.find((s) => s.value === source) ?? IMPORT_SOURCES[0]).hint
          )}
        </p>
      )}

      {step === 'idle' && (
        <label className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border p-8 text-center transition-colors hover:bg-muted/40">
          <ArrowUpTrayIcon className="size-6 text-muted-foreground" />
          <span className="text-sm font-medium">
            {isSubmitting
              ? intl.formatMessage({
                  id: 'admin.settings.imports.csv.reading',
                  defaultMessage: 'Reading CSV…',
                })
              : file
                ? file.name
                : intl.formatMessage({
                    id: 'admin.settings.imports.csv.dropHere',
                    defaultMessage: 'Drop your CSV here, or click to browse',
                  })}
          </span>
          <span className="text-xs text-muted-foreground">
            <FormattedMessage
              id="admin.settings.imports.csv.requirements"
              defaultMessage="Needs {title} and {content} columns, up to 10MB and 10,000 rows. Each row needs {authorEmail} or {authorName}. Keep {sourceId} filled to re-run without duplicates."
              values={{
                title: <span dir="ltr">title</span>,
                content: <span dir="ltr">content</span>,
                authorEmail: <span dir="ltr">author_email</span>,
                authorName: <span dir="ltr">author_name</span>,
                sourceId: <span dir="ltr">source_id</span>,
              }}
            />
          </span>
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,text/csv"
            className="hidden"
            disabled={isSubmitting}
            onChange={(e) => {
              const chosen = e.target.files?.[0]
              if (chosen) void handleFileChosen(chosen)
            }}
          />
        </label>
      )}

      {step === 'reviewing' && preview && (
        <ImportReview
          preview={preview}
          fileName={file?.name ?? ''}
          isSubmitting={isSubmitting}
          onCommit={handleCommit}
          onReset={reset}
        />
      )}
    </div>
  )
}

function buildFormDataFor(file: File, boardId: string, mode: 'dry_run' | 'commit'): FormData {
  const formData = new FormData()
  formData.append('file', file)
  if (boardId) formData.append('boardId', boardId)
  formData.append('mode', mode)
  return formData
}

function ImportReview({
  preview,
  fileName,
  isSubmitting,
  onCommit,
  onReset,
}: {
  preview: PreviewResponse
  fileName: string
  isSubmitting: boolean
  onCommit: () => void
  onReset: () => void
}) {
  const intl = useIntl()
  const creations = [
    ...preview.creates.boards.map((name) =>
      intl.formatMessage(
        { id: 'admin.settings.imports.csv.createsBoard', defaultMessage: '{name} (board)' },
        { name }
      )
    ),
    ...preview.creates.statuses.map((name) =>
      intl.formatMessage(
        { id: 'admin.settings.imports.csv.createsStatus', defaultMessage: '{name} (status)' },
        { name }
      )
    ),
    ...preview.creates.tags.map((name) =>
      intl.formatMessage(
        { id: 'admin.settings.imports.csv.createsTag', defaultMessage: '{name} (tag)' },
        { name }
      )
    ),
  ]
  const skipped = preview.skipped ?? preview.errors.length
  const willCreate = preview.totalRows - preview.updatedCount - skipped
  const defaultWord = intl.formatMessage({
    id: 'admin.settings.imports.csv.default',
    defaultMessage: 'default',
  })

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border p-4">
        <p className="text-sm font-medium" dir="auto">
          {fileName}
        </p>
        <p className="mt-1 text-sm text-muted-foreground">
          <FormattedMessage
            id="admin.settings.imports.csv.reviewCounts"
            defaultMessage="{rows, plural, one {# row} other {# rows}}: {created, plural, one {# new post} other {# new posts}}, {updated, plural, one {# update} other {# updates}}, {skipped} skipped with errors."
            values={{
              rows: preview.totalRows,
              created: willCreate,
              updated: preview.updatedCount,
              skipped,
            }}
          />
        </p>
        {creations.length > 0 && (
          <p className="mt-2 text-xs text-muted-foreground">
            <FormattedMessage
              id="admin.settings.imports.csv.willCreate"
              defaultMessage="Will create: {names}. Anything not already in your workspace is created on import."
              values={{ names: intl.formatList(creations, { type: 'unit' }) }}
            />
          </p>
        )}
      </div>

      {preview.errors.length > 0 && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs">
          {preview.errors.slice(0, 5).map((err) => (
            <p key={err.row} className="text-destructive">
              <FormattedMessage
                id="admin.settings.imports.csv.rowError"
                defaultMessage="Row {row}: {message}"
                values={{ row: err.row, message: <span dir="auto">{err.message}</span> }}
              />
            </p>
          ))}
          {preview.errors.length > 5 && skipped === preview.errors.length && (
            <p className="mt-1 text-muted-foreground">
              <FormattedMessage
                id="admin.settings.imports.csv.moreErrors"
                defaultMessage="…and {count} more (full list available in import history after the run)."
                values={{ count: preview.errors.length - 5 }}
              />
            </p>
          )}
        </div>
      )}

      {preview.sample.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>
                  <FormattedMessage
                    id="admin.settings.imports.csv.columnRow"
                    defaultMessage="Row"
                  />
                </TableHead>
                <TableHead>
                  <FormattedMessage
                    id="admin.settings.imports.csv.columnTitle"
                    defaultMessage="Title"
                  />
                </TableHead>
                <TableHead>
                  <FormattedMessage
                    id="admin.settings.imports.csv.columnBoard"
                    defaultMessage="Board"
                  />
                </TableHead>
                <TableHead>
                  <FormattedMessage
                    id="admin.settings.imports.csv.columnStatus"
                    defaultMessage="Status"
                  />
                </TableHead>
                <TableHead>
                  <FormattedMessage
                    id="admin.settings.imports.csv.columnAuthor"
                    defaultMessage="Author"
                  />
                </TableHead>
                <TableHead className="text-end">
                  <FormattedMessage
                    id="admin.settings.imports.csv.columnAction"
                    defaultMessage="Action"
                  />
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {preview.sample.map((row) => (
                <TableRow key={row.row}>
                  <TableCell className="text-muted-foreground">{row.row}</TableCell>
                  <TableCell className="max-w-[220px] truncate" title={row.title} dir="auto">
                    {row.title}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {row.board ? <span dir="auto">{row.board}</span> : defaultWord}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {row.status ? <span dir="auto">{row.status}</span> : defaultWord}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    <span dir="auto">{row.author}</span>
                    {row.isNewAuthor && (
                      <Badge variant="secondary" className="ms-1.5">
                        <FormattedMessage
                          id="admin.settings.imports.csv.newAuthor"
                          defaultMessage="new"
                        />
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="text-end">
                    <Badge variant={row.action === 'update' ? 'default' : 'outline'}>
                      {row.action === 'update'
                        ? intl.formatMessage({
                            id: 'admin.settings.imports.csv.actionUpdate',
                            defaultMessage: 'Update',
                          })
                        : intl.formatMessage({
                            id: 'admin.settings.imports.csv.actionCreate',
                            defaultMessage: 'Create',
                          })}
                    </Badge>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <div className="flex items-center gap-3">
        <Button onClick={onCommit} disabled={isSubmitting}>
          {isSubmitting
            ? intl.formatMessage({
                id: 'admin.settings.imports.csv.starting',
                defaultMessage: 'Starting…',
              })
            : intl.formatMessage(
                {
                  id: 'admin.settings.imports.csv.importPosts',
                  defaultMessage: 'Import {count, plural, one {# post} other {# posts}}',
                },
                { count: willCreate }
              )}
        </Button>
        <Button variant="ghost" onClick={onReset} disabled={isSubmitting}>
          <FormattedMessage
            id="admin.settings.imports.csv.chooseAnother"
            defaultMessage="Choose a different file"
          />
        </Button>
      </div>
    </div>
  )
}

function ImportProgress({
  step,
  run,
  onReset,
}: {
  step: Step
  run: ImportRunListItem | undefined
  onReset: () => void
}) {
  if (step === 'committing') {
    return (
      <div className="flex items-center gap-3 rounded-lg border border-border p-4">
        <ArrowDownTrayIcon className="size-5 animate-pulse text-muted-foreground" />
        <p className="text-sm text-muted-foreground">
          <FormattedMessage
            id="admin.settings.imports.csv.importing"
            defaultMessage="Importing… this usually takes a few seconds."
          />
        </p>
      </div>
    )
  }

  if (step === 'done' && run?.totals) {
    return (
      <div className="space-y-3 rounded-lg border border-border p-4">
        <div className="flex items-center gap-2">
          <CheckCircleIcon className="size-5 text-success" />
          <p className="text-sm font-medium">
            <FormattedMessage
              id="admin.settings.imports.csv.complete"
              defaultMessage="Import complete"
            />
          </p>
        </div>
        <p className="text-sm text-muted-foreground">
          {run.totals.errors > 0 ? (
            <FormattedMessage
              id="admin.settings.imports.csv.completeWithErrors"
              defaultMessage="{totals} ({errors} row errors, see import history)."
              values={{ totals: <RunTotals totals={run.totals} />, errors: run.totals.errors }}
            />
          ) : (
            <FormattedMessage
              id="admin.settings.imports.csv.completeTotals"
              defaultMessage="{totals}."
              values={{ totals: <RunTotals totals={run.totals} /> }}
            />
          )}
        </p>
        <Button variant="outline" size="sm" onClick={onReset}>
          <FormattedMessage
            id="admin.settings.imports.csv.importAnother"
            defaultMessage="Import another file"
          />
        </Button>
      </div>
    )
  }

  return (
    <div className="space-y-3 rounded-lg border border-destructive/30 p-4">
      <div className="flex items-center gap-2">
        <ExclamationCircleIcon className="size-5 text-destructive" />
        <p className="text-sm font-medium">
          <FormattedMessage id="admin.settings.imports.csv.failed" defaultMessage="Import failed" />
        </p>
      </div>
      <p className="text-sm text-muted-foreground">
        {run?.errorReport?.[0]?.message ? (
          <span dir="auto">{run.errorReport[0].message}</span>
        ) : (
          <FormattedMessage
            id="admin.settings.imports.csv.failedFallback"
            defaultMessage="Something went wrong while importing."
          />
        )}
      </p>
      <Button variant="outline" size="sm" onClick={onReset}>
        <FormattedMessage id="admin.settings.imports.csv.tryAgain" defaultMessage="Try again" />
      </Button>
    </div>
  )
}
