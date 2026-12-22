/**
 * Version history + rollback (support platform §4.6): a two-pane Sheet
 * (modeled structurally on ../workflow-runs-sheet.tsx) listing a workflow's
 * saved versions newest-first — one row per meaningful save (see
 * workflow-versions.ts's doc for exactly when a save produces one) — with
 * the selected version's summary + a Restore action on the right.
 *
 * Restore reuses the same updateWorkflow write path a normal save does (see
 * functions/workflows.ts's restoreWorkflowVersionFn), so it re-validates the
 * snapshot and, being an ordinary update, itself produces a fresh version
 * row — the list keeps growing forward, it never "un-does" history. It
 * never touches status: a live/paused/draft workflow stays exactly as it
 * was before the restore.
 */
import type { WorkflowDTO } from '@/lib/server/functions/workflows'
import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useIntl } from 'react-intl'
import { toast } from 'sonner'
import { ClockIcon } from '@heroicons/react/24/outline'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { TimeAgo } from '@/components/ui/time-ago'
import { EmptyState } from '@/components/shared/empty-state'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { MENU_LABEL } from '@/components/ui/menu'
import { cn } from '@/lib/shared/utils'
import { toastError } from '@/lib/client/error-notice'
import { workflowKeys, workflowVersionsQuery } from '@/lib/client/queries/workflows'
import { restoreWorkflowVersionFn, type WorkflowVersionDTO } from '@/lib/server/functions/workflows'
import { triggerText } from '../workflow-graph'

function VersionRow({
  version,
  isCurrent,
  selected,
  onSelect,
}: {
  version: WorkflowVersionDTO
  isCurrent: boolean
  selected: boolean
  onSelect: () => void
}) {
  const intl = useIntl()
  return (
    <button
      type="button"
      onClick={onSelect}
      className={cn(
        'flex w-full flex-col gap-0.5 rounded-md px-2.5 py-2 text-start text-[13px] transition-colors',
        selected ? 'bg-primary/10' : 'hover:bg-muted/60'
      )}
    >
      <div className="flex items-center gap-2">
        <span className="truncate font-medium" dir="auto">
          {version.name}
        </span>
        {isCurrent && (
          <Badge size="sm" variant="outline" className="shrink-0">
            {intl.formatMessage({
              id: 'admin.automation.builder.history.current',
              defaultMessage: 'Current',
            })}
          </Badge>
        )}
      </div>
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <TimeAgo date={version.createdAt} />
        {version.createdByName && (
          <>
            <span aria-hidden>·</span>
            <span className="truncate">{version.createdByName}</span>
          </>
        )}
      </div>
    </button>
  )
}

export function VersionHistorySheet({
  workflowId,
  open,
  onOpenChange,
  onRestore,
  revision,
  dirty,
}: {
  workflowId: string
  onRestore?: (workflow: WorkflowDTO) => void
  revision?: Pick<WorkflowDTO, 'status' | 'updatedAt'>
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Disables Restore while the builder has unsaved changes — restoring
   *  would otherwise silently discard them. */
  dirty: boolean
}) {
  const intl = useIntl()
  const queryClient = useQueryClient()
  const [selectedVersionId, setSelectedVersionId] = useState<string | null>(null)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const { data: versions, isLoading } = useQuery(workflowVersionsQuery(open ? workflowId : null))

  // Default to the newest version whenever the list (re)loads.
  useEffect(() => {
    if (!open) {
      setSelectedVersionId(null)
      return
    }
    if (versions && versions.length > 0 && !versions.some((v) => v.id === selectedVersionId)) {
      setSelectedVersionId(versions[0]!.id)
    }
    if (versions && versions.length === 0) setSelectedVersionId(null)
    // Only re-derive off `versions`/`open`; selectedVersionId is intentionally read, not depended on.
  }, [versions, open])

  const restoreMutation = useMutation({
    mutationFn: (versionId: string) =>
      restoreWorkflowVersionFn({ data: { workflowId, versionId, revision } }),
    onSuccess: (row) => {
      onRestore?.(row)
      queryClient.invalidateQueries({ queryKey: workflowKeys.detail(workflowId) })
      queryClient.invalidateQueries({ queryKey: workflowKeys.versions(workflowId) })
      queryClient.invalidateQueries({ queryKey: workflowKeys.all() })
      toast.success(
        intl.formatMessage({
          id: 'admin.automation.builder.history.restored',
          defaultMessage: 'Workflow restored',
        })
      )
      setConfirmOpen(false)
      onOpenChange(false)
    },
    onError: (error) =>
      toastError(
        error,
        intl.formatMessage({
          id: 'admin.automation.builder.history.restoreFailed',
          defaultMessage: 'Could not restore this version. Try again.',
        })
      ),
  })

  const selected = versions?.find((v) => v.id === selectedVersionId) ?? null
  const isNewest = (id: string) =>
    Boolean(versions && versions.length > 0 && versions[0]!.id === id)

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent className="w-full gap-0 p-0 sm:max-w-2xl">
          <SheetHeader className="border-b">
            <SheetTitle>
              {intl.formatMessage({
                id: 'admin.automation.builder.history.title',
                defaultMessage: 'Version history',
              })}
            </SheetTitle>
            <p className="text-xs text-muted-foreground">
              {intl.formatMessage({
                id: 'admin.automation.builder.history.description',
                defaultMessage: 'Saved states of this workflow, newest first.',
              })}
            </p>
          </SheetHeader>

          {isLoading ? (
            <div className="p-4 text-sm text-muted-foreground">
              {intl.formatMessage({
                id: 'admin.automation.runs.loading',
                defaultMessage: 'Loading…',
              })}
            </div>
          ) : !versions || versions.length === 0 ? (
            <EmptyState
              icon={ClockIcon}
              title={intl.formatMessage({
                id: 'admin.automation.builder.history.emptyTitle',
                defaultMessage: 'No versions yet',
              })}
              description={intl.formatMessage({
                id: 'admin.automation.builder.history.emptyDescription',
                defaultMessage:
                  'A version is saved every time this workflow’s trigger, settings, or steps meaningfully change.',
              })}
            />
          ) : (
            <div className="grid min-h-0 flex-1 grid-cols-2 divide-x">
              <div className="min-h-0 overflow-y-auto p-2">
                {versions.map((version) => (
                  <VersionRow
                    key={version.id}
                    version={version}
                    isCurrent={isNewest(version.id)}
                    selected={version.id === selectedVersionId}
                    onSelect={() => setSelectedVersionId(version.id)}
                  />
                ))}
              </div>
              <div className="flex min-h-0 flex-col overflow-y-auto p-3">
                {selected ? (
                  <>
                    <div className={cn('mb-2 px-1', MENU_LABEL)}>
                      {intl.formatMessage({
                        id: 'admin.automation.builder.history.summary',
                        defaultMessage: 'Version summary',
                      })}
                    </div>
                    <dl className="space-y-2 px-1 text-[13px]">
                      <div className="flex items-center justify-between gap-2">
                        <dt className="text-muted-foreground">
                          {intl.formatMessage({
                            id: 'admin.automation.builder.history.name',
                            defaultMessage: 'Name',
                          })}
                        </dt>
                        <dd className="truncate font-medium" dir="auto">
                          {selected.name}
                        </dd>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <dt className="text-muted-foreground">
                          {intl.formatMessage({
                            id: 'admin.automation.builder.card.trigger',
                            defaultMessage: 'Trigger',
                          })}
                        </dt>
                        <dd className="truncate">{triggerText(intl, selected.triggerType)}</dd>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <dt className="text-muted-foreground">
                          {intl.formatMessage({
                            id: 'admin.automation.builder.history.steps',
                            defaultMessage: 'Steps',
                          })}
                        </dt>
                        <dd>
                          {intl.formatMessage(
                            {
                              id: 'admin.automation.builder.history.nodesAndConnections',
                              defaultMessage:
                                '{nodes, plural, one {# node} other {# nodes}} · {edges, plural, one {# connection} other {# connections}}',
                            },
                            { nodes: selected.nodeCount, edges: selected.edgeCount }
                          )}
                        </dd>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <dt className="text-muted-foreground">
                          {intl.formatMessage({
                            id: 'admin.automation.builder.topBar.saved',
                            defaultMessage: 'Saved',
                          })}
                        </dt>
                        <dd>
                          <TimeAgo date={selected.createdAt} />
                        </dd>
                      </div>
                    </dl>

                    <div className="mt-4 px-1">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={isNewest(selected.id) || dirty}
                        onClick={() => setConfirmOpen(true)}
                      >
                        {intl.formatMessage({
                          id: 'admin.automation.builder.history.restore',
                          defaultMessage: 'Restore this version',
                        })}
                      </Button>
                      {dirty && (
                        <p className="mt-1.5 text-xs text-muted-foreground">
                          {intl.formatMessage({
                            id: 'admin.automation.builder.history.saveFirst',
                            defaultMessage: 'Save or discard changes first.',
                          })}
                        </p>
                      )}
                    </div>
                  </>
                ) : (
                  <div className="px-1 text-sm text-muted-foreground">
                    {intl.formatMessage({
                      id: 'admin.automation.builder.history.selectVersion',
                      defaultMessage: 'Select a version.',
                    })}
                  </div>
                )}
              </div>
            </div>
          )}
        </SheetContent>
      </Sheet>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={intl.formatMessage({
          id: 'admin.automation.builder.history.confirmTitle',
          defaultMessage: 'Restore this version?',
        })}
        description={intl.formatMessage({
          id: 'admin.automation.builder.history.confirmDescription',
          defaultMessage:
            'The workflow’s name, trigger, and steps will be replaced with this saved state. Its status (live, paused or draft) won’t change, and this creates a new version too, so nothing is lost.',
        })}
        confirmLabel={intl.formatMessage({
          id: 'admin.automation.builder.history.confirmRestore',
          defaultMessage: 'Restore',
        })}
        isPending={restoreMutation.isPending}
        onConfirm={() => {
          if (selected) restoreMutation.mutate(selected.id)
        }}
      />
    </>
  )
}
