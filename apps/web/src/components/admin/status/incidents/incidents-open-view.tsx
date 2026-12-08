/**
 * The top card of the Incidents page. "Needs a decision": Not posted
 * incidents, each with its deadline and Post, Snooze and Not an outage on
 * the row (they wrap below it on narrow screens). "Open": posted incidents
 * still open on the status page, one line each. With nothing in either, the
 * card is one quiet line. The page's search filters both sections.
 */
import { useCallback, useEffect, useMemo, useState, startTransition } from 'react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { useIntl } from 'react-intl'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/shared/spinner'
import { SortMenu } from '@/components/shared/sort-menu'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useLocalDateFormatter } from '@/components/ui/local-date'
import { TimeAgo } from '@/components/ui/time-ago'
import { useInfiniteScroll } from '@/lib/client/hooks/use-infinite-scroll'
import { useDeleteStatusIncident } from '@/lib/client/mutations/status'
import {
  statusDowntimeQueries,
  statusIncidentQueries,
  type StatusIncidentAdmin,
  type StatusNotPostedIncident,
} from '@/lib/client/queries/status'
import { Route } from '@/routes/admin/status'
import { LifecycleText } from '../status-incident-fields'
import {
  IMPACT_COLORS,
  componentStatusLabel,
  impactLabel,
  type StatusIncidentLifecycle,
} from '../status-admin-colors'
import { StatusTable, StatusTableMenu, StatusTableRow, StatusTableSection } from '../status-table'
import { TIME, deadlineLine, notPostedTitle } from './incident-labels'
import { useNow } from './incident-model'
import { NotPostedActions } from './not-posted-actions'
import { groupMonitorsLine } from './group-monitors'
import { dotLine, writtenName } from '../written-parts'
import { rootCauseText } from '../root-cause-text'

/** Needs a decision: the row and its actions share one cell and wrap inside it. */
const DECISION_GRID = 'grid-cols-[2.25rem_minmax(0,1fr)_0]'
/** Open: title and meta, the lifecycle, the last update (from `md`), the menu. */
const OPEN_GRID =
  'grid-cols-[2.25rem_minmax(0,1fr)_auto_2rem] md:grid-cols-[2.25rem_minmax(0,1fr)_7.5rem_6.5rem_2rem]'

type SortMode = 'newest' | 'impact'

const IMPACT_RANK: Record<string, number> = {
  critical: 3,
  major: 2,
  minor: 1,
  maintenance: 0,
  none: 0,
}

/** Whether a Not posted incident matches the search, on the names its row shows. */
export function matchesSearch(item: StatusNotPostedIncident, search: string): boolean {
  const term = search.trim().toLowerCase()
  if (!term) return true
  return [item.monitorName, item.publicName, item.rootCause, item.group?.name].some((s) =>
    s?.toLowerCase().includes(term)
  )
}

export function IncidentsOpenView({
  search,
  onSettled,
}: {
  search?: string
  /** Called once both lists have loaded, so the page can scroll below the card. */
  onSettled?: () => void
}) {
  const intl = useIntl()
  const navigate = useNavigate({ from: Route.fullPath })
  const routeSearch = Route.useSearch()
  const [deleteTarget, setDeleteTarget] = useState<StatusIncidentAdmin | null>(null)
  const [sort, setSort] = useState<SortMode>('newest')
  const deleteMutation = useDeleteStatusIncident()

  const notPosted = useQuery(statusDowntimeQueries.notPosted())
  const open = useInfiniteQuery(
    statusIncidentQueries.list({ kind: 'incident', state: 'active', search: search || undefined })
  )
  const loadMoreRef = useInfiniteScroll({
    hasMore: !!open.hasNextPage,
    isFetching: open.isLoading || open.isFetchingNextPage,
    onLoadMore: open.fetchNextPage,
    rootMargin: '0px',
    threshold: 0.1,
  })

  const deciding = (notPosted.data?.items ?? []).filter((i) => matchesSearch(i, search ?? ''))
  // Search filters on the server; only the impact sort is local.
  const incidents = useMemo(() => {
    const all = open.data?.pages.flatMap((p) => p.items) ?? []
    if (sort !== 'impact') return all
    return [...all].sort((a, b) => (IMPACT_RANK[b.impact] ?? 0) - (IMPACT_RANK[a.impact] ?? 0))
  }, [open.data, sort])
  const sortOptions = useMemo(
    () => [
      {
        value: 'newest',
        label: intl.formatMessage({
          id: 'admin.status.incidentList.newest',
          defaultMessage: 'Newest',
        }),
      },
      {
        value: 'impact',
        label: intl.formatMessage({
          id: 'admin.status.incidentList.impact',
          defaultMessage: 'Impact',
        }),
      },
    ],
    [intl]
  )
  const onSortChange = useCallback((v: string) => setSort(v as SortMode), [])
  const loading = notPosted.isLoading || open.isLoading

  useEffect(() => {
    if (!loading) onSettled?.()
  }, [loading, onSettled])

  const openIncident = (id: string) =>
    startTransition(() => {
      void navigate({ to: '/admin/status', search: { ...routeSearch, incident: id } })
    })

  return (
    <>
      <StatusTable data-open-incidents="">
        {loading ? (
          <div className="p-3">
            <Skeleton className="h-5 w-1/2" />
          </div>
        ) : deciding.length === 0 && incidents.length === 0 ? (
          <p className="px-4 py-3 text-sm text-muted-foreground">
            {intl.formatMessage({
              id: 'admin.status.incidents.emptyOpen',
              defaultMessage: 'No open incidents',
            })}
          </p>
        ) : (
          <>
            {deciding.length > 0 && (
              <div data-needs-decision="">
                <StatusTableSection
                  grid={DECISION_GRID}
                  className="border-t-0"
                  label={intl.formatMessage({
                    id: 'admin.status.incidents.needsDecision',
                    defaultMessage: 'Needs a decision',
                  })}
                  count={deciding.length}
                />
                {deciding.map((item) => (
                  <NotPostedRow key={item.id} item={item} />
                ))}
              </div>
            )}
            {incidents.length > 0 && (
              <div data-open-section="">
                <StatusTableSection
                  grid={OPEN_GRID}
                  className={deciding.length === 0 ? 'border-t-0' : undefined}
                  label={intl.formatMessage({
                    id: 'admin.status.incidents.tabOpen',
                    defaultMessage: 'Open',
                  })}
                  count={open.hasNextPage ? `${incidents.length}+` : incidents.length}
                  actions={
                    incidents.length > 1 ? (
                      <SortMenu options={sortOptions} value={sort} onChange={onSortChange} />
                    ) : undefined
                  }
                />
                {incidents.map((incident) => (
                  <OpenRow
                    key={incident.id}
                    incident={incident}
                    routeSearch={routeSearch}
                    onOpen={openIncident}
                    onDelete={setDeleteTarget}
                  />
                ))}
              </div>
            )}
          </>
        )}
        {open.hasNextPage && (
          <div ref={loadMoreRef} className="flex justify-center p-2">
            {open.isFetchingNextPage && <Spinner />}
          </div>
        )}
      </StatusTable>

      <ConfirmDialog
        open={!!deleteTarget}
        onOpenChange={(o) => !o && setDeleteTarget(null)}
        title={intl.formatMessage({
          id: 'admin.status.incidentList.deleteIncident',
          defaultMessage: 'Delete incident?',
        })}
        description={intl.formatMessage({
          id: 'admin.status.incidentList.itWillBeRemoved',
          defaultMessage:
            'It will be removed from your status page and incident history. Any services it affects go back to the status set by your other open incidents.',
        })}
        confirmLabel={intl.formatMessage({
          id: 'admin.status.incidentList.delete',
          defaultMessage: 'Delete',
        })}
        variant="destructive"
        isPending={deleteMutation.isPending}
        onConfirm={() => {
          if (!deleteTarget) return
          deleteMutation.mutate(deleteTarget.id, { onSuccess: () => setDeleteTarget(null) })
        }}
      />
    </>
  )
}

function NotPostedRow({ item }: { item: StatusNotPostedIncident }) {
  const intl = useIntl()
  const formatDate = useLocalDateFormatter()
  const navigate = useNavigate()
  const now = useNow()
  const deadline = deadlineLine(intl, formatDate, item, now)
  const others = groupMonitorsLine(intl, item.group, item.id)
  const meta = dotLine([
    item.publicName && writtenName(item.publicName),
    intl.formatMessage(
      { id: 'admin.status.incidents.ifPosted', defaultMessage: '{impact} if posted' },
      { impact: componentStatusLabel(intl, item.downStatus) }
    ),
    item.rootCause && rootCauseText(intl, item.rootCause),
    formatDate(new Date(item.startedAt), TIME),
  ])

  return (
    <StatusTableRow
      grid={DECISION_GRID}
      data-not-posted-row=""
      className="cursor-pointer py-2"
      handle={<span aria-hidden="true" className="size-2 rounded-full bg-destructive" />}
      onClick={() =>
        void navigate({
          to: '/admin/status/incidents/$incidentId',
          params: { incidentId: item.id },
        })
      }
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-0 flex-[1_1_18rem]">
          {/* The title truncates last. The meta carries the cause, so it keeps
              some room: short of that it wraps under the title, never to nothing. */}
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <h3 className="max-w-full shrink-0 truncate text-sm font-medium">
              <Link
                to="/admin/status/incidents/$incidentId"
                params={{ incidentId: item.id }}
                onClick={(e) => e.stopPropagation()}
                className="hover:underline"
              >
                {notPostedTitle(intl, item.monitorName, true)}
              </Link>
            </h3>
            <span className="min-w-40 max-w-full flex-1 truncate text-xs text-muted-foreground">
              {meta}
            </span>
          </div>
          {deadline && <p className="text-xs text-warning">{deadline}</p>}
          {others && (
            <p data-group-line="" className="text-xs text-muted-foreground">
              {others}
            </p>
          )}
        </div>
        <div className="min-w-0 max-w-full" onClick={(e) => e.stopPropagation()}>
          <NotPostedActions incident={item} />
        </div>
      </div>
    </StatusTableRow>
  )
}

function OpenRow({
  incident,
  routeSearch,
  onOpen,
  onDelete,
}: {
  incident: StatusIncidentAdmin
  routeSearch: ReturnType<typeof Route.useSearch>
  onOpen: (id: string) => void
  onDelete: (incident: StatusIncidentAdmin) => void
}) {
  const intl = useIntl()
  const lastUpdate = incident.updates[incident.updates.length - 1]
  const components = incident.affectedComponents.map((c, i) => (
    <span key={c.componentId}>
      {i > 0 && ', '}
      {writtenName(c.name)}
    </span>
  ))
  const line = dotLine([
    components.length > 0 && components,
    impactLabel(intl, incident.impact),
    intl.formatMessage(
      {
        id: 'admin.status.incidentList.updateCount',
        defaultMessage: '{count, plural, one {# update} other {# updates}}',
      },
      { count: incident.updates.length }
    ),
  ])

  return (
    <StatusTableRow
      grid={OPEN_GRID}
      data-open-row=""
      className="cursor-pointer"
      handle={
        <span
          aria-hidden="true"
          className="size-2 rounded-full"
          style={{ backgroundColor: IMPACT_COLORS[incident.impact] }}
        />
      }
      onClick={() => onOpen(incident.id)}
      menu={
        <StatusTableMenu
          label={intl.formatMessage({
            id: 'admin.shell.settingsList.actions',
            defaultMessage: 'Actions',
          })}
        >
          <DropdownMenuItem
            onClick={() => onDelete(incident)}
            className="text-destructive focus:text-destructive"
          >
            {intl.formatMessage({
              id: 'admin.status.incidentList.delete',
              defaultMessage: 'Delete',
            })}
          </DropdownMenuItem>
        </StatusTableMenu>
      }
    >
      {/* The title truncates last: the meta gives way first. */}
      <div className="flex min-w-0 items-baseline gap-2">
        <h3 dir="auto" className="max-w-full shrink-0 truncate text-sm font-medium">
          <Link
            to="/admin/status"
            search={{ ...routeSearch, incident: incident.id }}
            onClick={(e) => e.stopPropagation()}
            className="hover:underline"
          >
            {incident.title}
          </Link>
        </h3>
        <span className="min-w-0 truncate text-xs text-muted-foreground">{line}</span>
      </div>
      <span className="flex">
        <LifecycleText status={incident.status as StatusIncidentLifecycle} />
      </span>
      <TimeAgo
        date={lastUpdate?.createdAt ?? incident.startedAt}
        className="hidden truncate text-xs text-muted-foreground md:block"
      />
    </StatusTableRow>
  )
}
