import { FormattedMessage, useIntl } from 'react-intl'
import { useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowPathIcon,
  ChevronDownIcon,
  ArrowTopRightOnSquareIcon,
} from '@heroicons/react/24/solid'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState } from '@/components/shared/empty-state'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog'
import { TimeAgo } from '@/components/ui/time-ago'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { adminQueries } from '@/lib/client/queries/admin'
import {
  listIntegrationSyncHistoryFn,
  inspectIntegrationSyncFn,
  recoverIntegrationSyncFn,
  verifyIntegrationSyncReferenceFn,
} from '@/lib/server/functions/integration-sync'
import {
  type SyncAction,
  type SyncFilter,
  type SyncHistoryItem,
} from '@/lib/shared/integration-sync'
import { toastError } from '@/lib/client/error-notice'
import { errorText } from '@/lib/client/error-text'
import { ACTIONS, FILTERS, attemptWord, syncKindWord, syncStateWord } from './sync-words'

type Cursor = { at: string; id: string }
const ALL_DESTINATIONS = 'all'

export function IntegrationSyncHistory({ provider }: { provider: string }) {
  const intl = useIntl()
  const [filter, setFilter] = useState<SyncFilter>('all')
  const [destinationId, setDestinationId] = useState<string>(ALL_DESTINATIONS)
  const [cursors, setCursors] = useState<Cursor[]>([])
  const [expanded, setExpanded] = useState<string | null>(null)
  const queryClient = useQueryClient()
  const actionIds = useRef(new Map<string, string>())
  // A connection serving several repositories can narrow the history to one.
  const destinations = useQuery(adminQueries.integrationDestinations(provider)).data ?? []
  const scoped = destinationId === ALL_DESTINATIONS ? undefined : destinationId
  const history = useQuery({
    queryKey: ['integration-sync', provider, filter, scoped, cursors.at(-1)],
    queryFn: () =>
      listIntegrationSyncHistoryFn({
        data: { provider, filter, cursor: cursors.at(-1), destinationId: scoped },
      }),
    refetchInterval: 10_000,
  })
  const action = useMutation({
    mutationFn: ({ item, kind }: { item: SyncHistoryItem; kind: SyncAction }) => {
      const key = `${item.id}:${item.version}:${kind}`
      const actionId = actionIds.current.get(key) ?? crypto.randomUUID()
      actionIds.current.set(key, actionId)
      return recoverIntegrationSyncFn({
        data: { id: item.id, version: item.version, action: kind, actionId },
      })
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['integration-sync'] })
      await queryClient.invalidateQueries({ queryKey: ['integration-sync-detail'] })
      await queryClient.invalidateQueries({ queryKey: ['admin', 'integrations'] })
    },
    onError: (error) => {
      toastError(
        error,
        intl.formatMessage({
          id: 'admin.settings.integrations.integrationSyncHistory.couldNotUpdate',
          defaultMessage: 'Could not update this sync',
        })
      )
    },
  })
  if (history.data?.available === false) return null
  return (
    <section
      aria-label={intl.formatMessage({
        id: 'admin.settings.integrations.integrationSyncHistory.syncHistory',
        defaultMessage: 'Sync history',
      })}
      className="space-y-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div
          className="flex min-w-0 flex-1 flex-wrap gap-1"
          aria-label={intl.formatMessage({
            id: 'admin.settings.integrations.integrationSyncHistory.filterSyncHistory',
            defaultMessage: 'Filter sync history',
          })}
        >
          {FILTERS.map(([value, label]) => (
            <Button
              key={value}
              size="sm"
              variant={filter === value ? 'secondary' : 'ghost'}
              aria-pressed={filter === value}
              onClick={() => {
                setFilter(value)
                setCursors([])
                setExpanded(null)
              }}
            >
              {intl.formatMessage(label)}
            </Button>
          ))}
          {destinations.length > 1 && (
            <Select
              value={destinationId}
              onValueChange={(value) => {
                setDestinationId(value)
                setCursors([])
                setExpanded(null)
              }}
            >
              <SelectTrigger
                className="h-8 w-48 text-xs"
                aria-label={intl.formatMessage({
                  id: 'admin.syncHistory.repository',
                  defaultMessage: 'Repository',
                })}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL_DESTINATIONS}>
                  {intl.formatMessage({
                    id: 'admin.syncHistory.allRepositories',
                    defaultMessage: 'All repositories',
                  })}
                </SelectItem>
                {destinations.map((destination) => (
                  <SelectItem key={destination.id} value={destination.id}>
                    {destination.externalId}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
        <Button
          size="sm"
          variant="ghost"
          aria-label={intl.formatMessage({
            id: 'admin.settings.integrations.integrationSyncHistory.refreshSyncHistory',
            defaultMessage: 'Refresh sync history',
          })}
          onClick={() => void history.refetch()}
          disabled={history.isFetching}
        >
          <ArrowPathIcon className="h-4 w-4" />
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        <FormattedMessage
          id="admin.settings.integrations.integrationSyncHistory.activityFromTheLast"
          defaultMessage="Activity from the last 90 days, plus unresolved syncs. Cancelling stops future attempts; it does not undo changes on the platform."
        />
      </p>
      {history.isPending ? (
        <div
          role="status"
          aria-label={intl.formatMessage({
            id: 'admin.settings.integrations.integrationSyncHistory.loadingSyncHistory',
            defaultMessage: 'Loading sync history',
          })}
          className="space-y-3"
        >
          {[0, 1, 2].map((row) => (
            <Skeleton key={row} className="h-16 w-full" />
          ))}
        </div>
      ) : history.isError ? (
        <p role="alert" className="py-8 text-sm text-destructive">
          <FormattedMessage
            id="admin.settings.integrations.integrationSyncHistory.couldNotLoadSync"
            defaultMessage="Could not load sync history. Try refreshing."
          />
        </p>
      ) : !history.data.items.length ? (
        <EmptyState
          icon={ArrowPathIcon}
          title={intl.formatMessage({
            id: 'admin.settings.integrations.integrationSyncHistory.noSyncsToShow',
            defaultMessage: 'No syncs to show',
          })}
          description={
            filter === 'all'
              ? intl.formatMessage({
                  id: 'admin.settings.integrations.integrationSyncHistory.emptyAll',
                  defaultMessage: 'New integration activity will appear here.',
                })
              : intl.formatMessage({
                  id: 'admin.settings.integrations.integrationSyncHistory.emptyFiltered',
                  defaultMessage: 'No syncs match this filter.',
                })
          }
          className="py-8"
        />
      ) : (
        <div className="divide-y divide-border/50 overflow-hidden border-y border-t-transparent">
          {history.data.items.map((item) => (
            <div key={item.id}>
              <div className="flex flex-wrap items-start gap-3 p-4">
                <button
                  type="button"
                  disabled={!item.sourceTitle}
                  aria-expanded={item.sourceTitle ? expanded === item.id : undefined}
                  aria-controls={item.sourceTitle ? `sync-detail-${item.id}` : undefined}
                  onClick={() => setExpanded(expanded === item.id ? null : item.id)}
                  className="min-w-0 basis-full rounded-sm text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:basis-60 sm:flex-1"
                >
                  <span className="flex items-center gap-2 text-sm font-medium">
                    {item.sourceTitle && (
                      <ChevronDownIcon
                        className={`h-4 w-4 shrink-0 transition-transform ${expanded === item.id ? 'rotate-180' : ''}`}
                      />
                    )}
                    <span className="truncate" title={item.sourceTitle ?? undefined}>
                      {item.fieldCounts ? (
                        intl.formatMessage(
                          {
                            id: 'admin.settings.integrations.customerFields.counts',
                            defaultMessage: 'Synced {synced} · Skipped {skipped}',
                          },
                          item.fieldCounts
                        )
                      ) : item.sourceTitle ? (
                        <bdi>{item.sourceTitle}</bdi>
                      ) : (
                        intl.formatMessage({
                          id: 'admin.settings.integrations.integrationSyncHistory.restrictedItem',
                          defaultMessage: 'Restricted or deleted item',
                        })
                      )}
                    </span>
                  </span>
                  <span className="mt-1 block text-xs text-muted-foreground">
                    {item.direction === 'outbound'
                      ? intl.formatMessage({
                          id: 'admin.settings.integrations.integrationSyncHistory.toPlatform',
                          defaultMessage: 'To platform',
                        })
                      : intl.formatMessage({
                          id: 'admin.settings.integrations.integrationSyncHistory.fromPlatform',
                          defaultMessage: 'From platform',
                        })}{' '}
                    · {syncKindWord(intl, item.kind)} · <TimeAgo date={item.updatedAt} />
                  </span>
                  {item.destinationLabel && (
                    <span
                      className="mt-1 block truncate text-xs text-muted-foreground"
                      title={item.destinationLabel}
                    >
                      {item.destinationLabel}
                    </span>
                  )}
                  {item.cancelRequested && ['running', 'uncertain'].includes(item.state) && (
                    <span className="mt-1 block text-xs text-muted-foreground">
                      <FormattedMessage
                        id="admin.settings.integrations.integrationSyncHistory.furtherAttemptsStopped"
                        defaultMessage="Further attempts stopped"
                      />
                    </span>
                  )}
                </button>
                <Badge
                  variant={
                    ['failed', 'auth_required'].includes(item.state)
                      ? 'destructive'
                      : item.state === 'succeeded'
                        ? 'outline'
                        : 'secondary'
                  }
                >
                  {syncStateWord(intl, item.state)}
                </Badge>
                <div className="flex flex-wrap gap-1">
                  {item.actions.map((kind) =>
                    kind === 'link_existing' ? (
                      <LinkExistingSyncItem key={kind} item={item} />
                    ) : (
                      <Button
                        key={kind}
                        size="sm"
                        variant="outline"
                        disabled={action.isPending}
                        onClick={() => action.mutate({ item, kind })}
                      >
                        {kind === 'keep_remote' &&
                        item.direction === 'outbound' &&
                        item.kind !== 'create'
                          ? intl.formatMessage({
                              id: 'admin.settings.integrations.integrationSyncHistory.keepRemote',
                              defaultMessage: 'Keep remote content',
                            })
                          : intl.formatMessage(ACTIONS[kind])}
                      </Button>
                    )
                  )}
                </div>
              </div>
              {expanded === item.id && item.sourceTitle && <SyncDetail item={item} />}
            </div>
          ))}
        </div>
      )}
      {(cursors.length > 0 || history.data?.nextCursor) && (
        <div className="flex justify-end gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={!cursors.length}
            onClick={() => setCursors((c) => c.slice(0, -1))}
          >
            <FormattedMessage
              id="admin.settings.integrations.integrationSyncHistory.previous"
              defaultMessage="Previous"
            />
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!history.data?.nextCursor}
            onClick={() => {
              if (history.data?.nextCursor) setCursors((c) => [...c, history.data.nextCursor!])
            }}
          >
            <FormattedMessage
              id="admin.settings.integrations.integrationSyncHistory.next"
              defaultMessage="Next"
            />
          </Button>
        </div>
      )}
    </section>
  )
}

function SyncDetail({ item }: { item: SyncHistoryItem }) {
  const intl = useIntl()
  const incomingStatus = item.direction === 'inbound' && item.kind === 'status'
  const detail = useQuery({
    queryKey: ['integration-sync-detail', item.id, item.version],
    queryFn: () => inspectIntegrationSyncFn({ data: { id: item.id } }),
  })
  return (
    <div
      id={`sync-detail-${item.id}`}
      className="space-y-3 border-t border-border/50 bg-muted/20 p-4 text-sm"
    >
      {item.error && <p role="status">{item.error}</p>}
      <div className="flex gap-4">
        {item.sourceId && (
          <a
            className="text-xs underline"
            href={
              item.sourceType === 'post'
                ? `/admin/feedback?post=${encodeURIComponent(item.sourceId)}`
                : `/admin/inbox?i=${encodeURIComponent(item.sourceId)}`
            }
          >
            <FormattedMessage
              id="admin.settings.integrations.integrationSyncHistory.viewSource"
              defaultMessage="View source"
            />
          </a>
        )}
        {item.remoteUrl && (
          <a
            className="inline-flex items-center gap-1 text-xs underline"
            href={item.remoteUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            {item.remoteDisplayId ??
              intl.formatMessage({
                id: 'admin.settings.integrations.integrationSyncHistory.viewRemote',
                defaultMessage: 'View remote item',
              })}
            <ArrowTopRightOnSquareIcon className="h-3 w-3" />
          </a>
        )}
      </div>
      {detail.isPending && (
        <Skeleton
          aria-label={intl.formatMessage({
            id: 'admin.settings.integrations.integrationSyncHistory.loadingSyncDetails',
            defaultMessage: 'Loading sync details',
          })}
          className="h-16 w-full"
        />
      )}
      {detail.isError && (
        <p role="alert">
          <FormattedMessage
            id="admin.settings.integrations.integrationSyncHistory.couldNotLoadDetails"
            defaultMessage="Could not load details."
          />
        </p>
      )}
      {detail.data?.remote && (
        <div className="space-y-2">
          <p className="text-xs font-medium">
            <FormattedMessage
              id="admin.settings.integrations.integrationSyncHistory.currentRemoteContent"
              defaultMessage="Current remote content"
            />
          </p>
          {detail.data.remote.externalUrl && (
            <a
              className="text-xs underline"
              href={detail.data.remote.externalUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              <FormattedMessage
                id="admin.settings.integrations.integrationSyncHistory.openOnPlatform"
                defaultMessage="Open on platform"
              />
            </a>
          )}
          <Textarea
            aria-label={intl.formatMessage({
              id: 'admin.settings.integrations.integrationSyncHistory.currentRemoteContent2',
              defaultMessage: 'Current remote content',
            })}
            readOnly
            value={`${detail.data.remote.title}\n\n${detail.data.remote.content}`}
            className="min-h-40"
          />
        </div>
      )}
      {detail.data?.preview && (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            {incomingStatus
              ? intl.formatMessage({
                  id: 'admin.settings.integrations.integrationSyncHistory.receivedStatusHint',
                  defaultMessage:
                    'Received status from the platform. Review the source item and update its status manually if appropriate.',
                })
              : intl.formatMessage({
                  id: 'admin.settings.integrations.integrationSyncHistory.proposedHint',
                  defaultMessage:
                    'Proposed content. Review the remote item and apply changes there to preserve its edits.',
                })}
          </p>
          <Textarea
            aria-label={
              incomingStatus
                ? intl.formatMessage({
                    id: 'admin.settings.integrations.integrationSyncHistory.receivedStatus',
                    defaultMessage: 'Received platform status',
                  })
                : intl.formatMessage({
                    id: 'admin.settings.integrations.integrationSyncHistory.proposedContent',
                    defaultMessage: 'Proposed sync content',
                  })
            }
            readOnly
            value={
              incomingStatus
                ? detail.data.preview.content
                : `${detail.data.preview.title}\n\n${detail.data.preview.content}`
            }
            className={incomingStatus ? 'min-h-16' : 'min-h-40'}
          />
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              const preview = detail.data?.preview
              if (preview)
                void navigator.clipboard
                  .writeText(
                    incomingStatus ? preview.content : `${preview.title}\n\n${preview.content}`
                  )
                  .then(() =>
                    toast.success(
                      intl.formatMessage({
                        id: 'admin.settings.integrations.integrationSyncHistory.contentCopied',
                        defaultMessage: 'Content copied',
                      })
                    )
                  )
                  .catch(() =>
                    toast.error(
                      intl.formatMessage({
                        id: 'admin.settings.integrations.integrationSyncHistory.selectTheContentTo',
                        defaultMessage: 'Select the content to copy it',
                      })
                    )
                  )
            }}
          >
            {incomingStatus
              ? intl.formatMessage({
                  id: 'admin.settings.integrations.integrationSyncHistory.copyReceived',
                  defaultMessage: 'Copy received status',
                })
              : intl.formatMessage({
                  id: 'admin.settings.integrations.integrationSyncHistory.copyProposed',
                  defaultMessage: 'Copy proposed content',
                })}
          </Button>
        </div>
      )}
      {!!detail.data?.attempts.length && (
        <ol className="space-y-2 text-xs text-muted-foreground">
          {detail.data.attempts.map((attempt) => (
            <li key={attempt.id}>
              <FormattedMessage
                id="admin.settings.integrations.integrationSyncHistory.attempt"
                defaultMessage="Attempt {number} · {outcome} · {time}"
                values={{
                  number: attempt.number,
                  outcome: attemptWord(intl, attempt.state),
                  time: <TimeAgo date={attempt.startedAt} />,
                }}
              />
              {attempt.error && (
                <span className="block" dir="auto">
                  {attempt.error}
                </span>
              )}
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

function LinkExistingSyncItem({ item }: { item: SyncHistoryItem }) {
  const intl = useIntl()
  const [open, setOpen] = useState(false)
  const [reference, setReference] = useState('')
  const request = useRef<{ key: string; id: string } | null>(null)
  const queryClient = useQueryClient()
  const verify = useMutation({
    mutationFn: () => verifyIntegrationSyncReferenceFn({ data: { id: item.id, reference } }),
    onError: () =>
      toast.error(
        intl.formatMessage({
          id: 'admin.settings.integrations.integrationSyncHistory.couldNotVerifyThis',
          defaultMessage: 'Could not verify this item in the original destination.',
        })
      ),
  })
  const link = useMutation({
    mutationFn: () => {
      const key = `${item.id}:${item.version}:${reference}:${verify.data?.externalId}`
      if (request.current?.key !== key) request.current = { key, id: crypto.randomUUID() }
      return recoverIntegrationSyncFn({
        data: {
          id: item.id,
          version: item.version,
          actionId: request.current.id,
          action: 'link_existing',
          reference,
          expectedRemoteId: verify.data?.externalId,
        },
      })
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['integration-sync'] })
      await queryClient.invalidateQueries({ queryKey: ['integration-sync-detail'] })
      await queryClient.invalidateQueries({ queryKey: ['admin', 'integrations'] })
      toast.success(
        intl.formatMessage({
          id: 'admin.settings.integrations.integrationSyncHistory.remoteItemLinked',
          defaultMessage: 'Remote item linked',
        })
      )
      setOpen(false)
    },
    onError: (error) =>
      toastError(
        error,
        intl.formatMessage({
          id: 'admin.settings.integrations.integrationSyncHistory.linkFailed',
          defaultMessage: "Couldn't link the remote item",
        })
      ),
  })
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        <FormattedMessage
          id="admin.settings.integrations.integrationSyncHistory.linkExistingItem"
          defaultMessage="Link existing item"
        />
      </Button>
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!link.isPending) setOpen(value)
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              <FormattedMessage
                id="admin.settings.integrations.integrationSyncHistory.linkExistingItem2"
                defaultMessage="Link existing item"
              />
            </DialogTitle>
            <DialogDescription>
              <FormattedMessage
                id="admin.settings.integrations.integrationSyncHistory.findTheItemCreated"
                defaultMessage="Find the item created by this sync. Verify its reference, then confirm the link to avoid creating another item."
              />
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <Label htmlFor={`sync-reference-${item.id}`}>
              <FormattedMessage
                id="admin.settings.integrations.integrationSyncHistory.remoteIssueReference"
                defaultMessage="Remote issue reference"
              />
            </Label>
            <Input
              id={`sync-reference-${item.id}`}
              value={reference}
              onChange={(e) => {
                setReference(e.target.value)
                verify.reset()
              }}
              disabled={verify.isPending || link.isPending}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={!reference.trim() || verify.isPending || link.isPending}
              onClick={() => verify.mutate()}
            >
              <FormattedMessage
                id="admin.settings.integrations.integrationSyncHistory.verifyItem"
                defaultMessage="Verify item"
              />
            </Button>
            {verify.data && (
              <div className="space-y-2">
                <p>
                  {verify.data.externalDisplayId}: {verify.data.title}
                </p>
                {verify.data.externalUrl && (
                  <a
                    href={verify.data.externalUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs underline"
                  >
                    <FormattedMessage
                      id="admin.settings.integrations.integrationSyncHistory.openOnPlatform2"
                      defaultMessage="Open on platform"
                    />
                  </a>
                )}
              </div>
            )}
            {verify.isError && (
              <p role="alert" className="text-sm text-destructive">
                <FormattedMessage
                  id="admin.settings.integrations.integrationSyncHistory.couldNotVerifyThis2"
                  defaultMessage="Could not verify this item. Check the reference and try again."
                />
              </p>
            )}
            {link.isError && (
              <p role="alert" className="text-sm text-destructive">
                {errorText(
                  link.error,
                  intl.formatMessage({
                    id: 'admin.settings.integrations.integrationSyncHistory.linkFailed',
                    defaultMessage: "Couldn't link the remote item",
                  })
                )}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={link.isPending} onClick={() => setOpen(false)}>
              <FormattedMessage
                id="admin.settings.integrations.integrationSyncHistory.cancel"
                defaultMessage="Cancel"
              />
            </Button>
            <Button disabled={!verify.data || link.isPending} onClick={() => link.mutate()}>
              {link.isPending
                ? intl.formatMessage({
                    id: 'admin.settings.integrations.integrationSyncHistory.linking',
                    defaultMessage: 'Linking…',
                  })
                : intl.formatMessage({
                    id: 'admin.settings.integrations.integrationSyncHistory.confirmLink',
                    defaultMessage: 'Confirm link',
                  })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
