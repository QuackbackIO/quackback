/**
 * The Incidents History tab: posted incidents and Not posted ones in one
 * list, newest first, with All, Posted and Not posted filters, search and a
 * date range. A posted row opens its report; a Not posted row says how it
 * ended (recovered on its own, dismissed by someone, snoozed by someone) and
 * offers Post as past incident, or Undo dismissal once dismissed. Beyond three,
 * Not posted rows in a section fold into one row.
 */
import { useMemo, useState } from 'react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useIntl } from 'react-intl'
import { ExclamationTriangleIcon } from '@heroicons/react/24/outline'
import { EmptyState } from '@/components/shared/empty-state'
import { Spinner } from '@/components/shared/spinner'
import { AdminListHeader } from '@/components/admin/admin-list-header'
import { Skeleton } from '@/components/ui/skeleton'
import { useLocalDateFormatter } from '@/components/ui/local-date'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useInfiniteScroll } from '@/lib/client/hooks/use-infinite-scroll'
import { useDebouncedSearch } from '@/lib/client/hooks/use-debounced-search'
import { cn } from '@/lib/shared/utils'
import {
  statusDowntimeQueries,
  type StatusHistoryDowntime,
  type StatusHistoryItem,
  type StatusHistoryParams,
  type StatusIncidentAdmin,
} from '@/lib/client/queries/status'
import { Written } from '@/components/shared/written'
import { ReportIncidentDialog } from '../status-report-incident-dialog'
import { LifecycleBadge } from '../status-incident-fields'
import { IMPACT_COLORS, impactLabel, type StatusIncidentLifecycle } from '../status-admin-colors'
import { durationLabel } from '../monitors/monitor-labels'
import { notPostedLabel, notPostedTitle, outcomeLabel, snoozedByLine } from './incident-labels'
import { dotLine, writtenName } from '../written-parts'
import { historySections, notPostedOutcome, useNow } from './incident-model'
import { PastIncidentAction } from './not-posted-actions'

const DAY_TIME: Intl.DateTimeFormatOptions = {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
}

type Filter = StatusHistoryParams['filter']
type Range = 'all' | '7' | '30' | '90'

export function IncidentsHistoryView() {
  const intl = useIntl()
  const now = useNow(60_000)
  const [filter, setFilter] = useState<Filter>('all')
  const [range, setRange] = useState<Range>('all')
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const [search, setSearch] = useState<string | undefined>(undefined)
  const { value: searchValue, setValue: setSearchValue } = useDebouncedSearch({
    externalValue: search,
    onChange: setSearch,
  })

  const params: StatusHistoryParams = {
    filter,
    search: search || undefined,
    days: range === 'all' ? undefined : Number(range),
  }
  const { data, fetchNextPage, hasNextPage, isFetchingNextPage, isLoading } = useInfiniteQuery(
    statusDowntimeQueries.history(params)
  )
  const recent = useQuery(statusDowntimeQueries.notPosted())
  const loadMoreRef = useInfiniteScroll({
    hasMore: !!hasNextPage,
    isFetching: isLoading || isFetchingNextPage,
    onLoadMore: fetchNextPage,
    rootMargin: '0px',
    threshold: 0.1,
  })

  const items = useMemo(() => data?.pages.flatMap((p) => p.items) ?? [], [data])
  const sections = historySections(items, now, {
    fold: filter === 'all' && !search,
    expanded,
  })

  const filters: Array<{ value: Filter; label: string }> = [
    {
      value: 'all',
      label: intl.formatMessage({ id: 'admin.status.incidents.filter.all', defaultMessage: 'All' }),
    },
    {
      value: 'posted',
      label: intl.formatMessage({
        id: 'admin.status.incidents.filter.posted',
        defaultMessage: 'Posted',
      }),
    },
    { value: 'not_posted', label: notPostedLabel(intl) },
  ]
  const ranges: Array<{ value: Range; label: string }> = [
    {
      value: 'all',
      label: intl.formatMessage({
        id: 'admin.status.incidents.range.all',
        defaultMessage: 'All time',
      }),
    },
    ...(['7', '30', '90'] as const).map((days) => ({
      value: days,
      label: intl.formatMessage(
        { id: 'admin.status.incidents.range.days', defaultMessage: 'Last {days} days' },
        { days }
      ),
    })),
  ]
  const recentCount = recent.data?.notPostedLast7d ?? 0

  return (
    <div className="max-w-5xl w-full flex flex-col flex-1 min-h-0">
      <AdminListHeader
        searchValue={searchValue}
        onSearchChange={setSearchValue}
        searchPlaceholder={intl.formatMessage({
          id: 'admin.status.incidents.search',
          defaultMessage: 'Search incidents…',
        })}
        filters={
          <div className="flex flex-wrap items-center gap-1.5">
            {filters.map((f) => (
              <button
                key={f.value}
                type="button"
                aria-pressed={filter === f.value}
                onClick={() => setFilter(f.value)}
                className={cn(
                  'rounded-full border px-3 py-1 text-xs transition-colors',
                  filter === f.value
                    ? 'border-foreground bg-foreground text-background'
                    : 'border-border text-muted-foreground hover:text-foreground'
                )}
              >
                {f.label}
              </button>
            ))}
            <Select value={range} onValueChange={(v) => setRange(v as Range)}>
              <SelectTrigger
                size="sm"
                className="w-32"
                aria-label={intl.formatMessage({
                  id: 'admin.status.incidents.range.label',
                  defaultMessage: 'Date range',
                })}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ranges.map((r) => (
                  <SelectItem key={r.value} value={r.value}>
                    {r.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        }
        action={
          <div className="ms-auto">
            <ReportIncidentDialog />
          </div>
        }
      />

      {recentCount > 0 && (
        <p className="px-6 text-xs text-muted-foreground">
          {intl.formatMessage(
            {
              id: 'admin.status.incidents.notPostedLast7d',
              defaultMessage: '{count} not posted in the last 7 days',
            },
            { count: recentCount }
          )}
        </p>
      )}
      {isLoading ? (
        <div className="p-3 space-y-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-14 w-full" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          icon={ExclamationTriangleIcon}
          title={
            searchValue
              ? intl.formatMessage({
                  id: 'admin.status.incidents.noMatch',
                  defaultMessage: 'No incidents match your search',
                })
              : intl.formatMessage({
                  id: 'admin.status.incidents.emptyHistory',
                  defaultMessage: 'No incidents yet.',
                })
          }
          className="h-48"
        />
      ) : (
        <div className="space-y-3 p-3">
          {sections.map((section) => (
            <section
              key={section.key}
              className="overflow-hidden rounded-lg border border-border/60 bg-card"
            >
              <h2 className="border-b border-border/50 bg-muted/30 px-4 py-2 text-xs font-medium">
                {section.key === 'recent'
                  ? intl.formatMessage({
                      id: 'admin.status.incidents.section.recent',
                      defaultMessage: 'Last 7 days',
                    })
                  : intl.formatMessage({
                      id: 'admin.status.incidents.section.earlier',
                      defaultMessage: 'Earlier',
                    })}
              </h2>
              <ul className="divide-y divide-border/50">
                {section.rows.map((row) =>
                  row.type === 'item' ? (
                    <HistoryRow key={rowKey(row.item)} item={row.item} now={now} />
                  ) : (
                    <FoldRow
                      key={`fold-${section.key}`}
                      hidden={row.hidden}
                      onShow={() => setExpanded(new Set([...expanded, section.key]))}
                    />
                  )
                )}
              </ul>
            </section>
          ))}
        </div>
      )}

      {hasNextPage && (
        <div ref={loadMoreRef} className="px-3 pb-3 flex justify-center">
          {isFetchingNextPage && <Spinner />}
        </div>
      )}
    </div>
  )
}

function rowKey(item: StatusHistoryItem): string {
  return item.type === 'incident' ? item.incident.id : item.downtime.id
}

function HistoryRow({ item, now }: { item: StatusHistoryItem; now: number }) {
  return item.type === 'incident' ? (
    <PostedRow incident={item.incident} now={now} />
  ) : (
    <NotPostedRow downtime={item.downtime} now={now} />
  )
}

const ROW =
  'grid grid-cols-[auto_minmax(0,1fr)_auto] md:grid-cols-[auto_minmax(0,1fr)_6rem_8.5rem_9.5rem] items-center gap-x-4 gap-y-1 px-4 py-3 text-sm hover:bg-muted/20 cursor-pointer'

function PostedRow({ incident, now }: { incident: StatusIncidentAdmin; now: number }) {
  const intl = useIntl()
  const formatDate = useLocalDateFormatter()
  const navigate = useNavigate()
  const end = incident.resolvedAt ? Date.parse(incident.resolvedAt) : now
  const lasted = durationLabel(intl, end - Date.parse(incident.startedAt))
  const open = () =>
    void navigate({
      to: '/admin/status/incidents/$incidentId',
      params: { incidentId: incident.id },
    })
  return (
    <li data-history-row="posted" className={ROW} onClick={open}>
      <span
        aria-hidden="true"
        className="size-2 rounded-full"
        style={{ backgroundColor: IMPACT_COLORS[incident.impact] }}
      />
      <div className="min-w-0">
        <Written as="h3" className="truncate font-medium">
          {incident.title}
        </Written>
        <p className="truncate text-xs text-muted-foreground">
          {[
            incident.affectedComponents.map((c) => c.name).join(', '),
            impactLabel(intl, incident.impact),
            incident.resolvedAt
              ? intl.formatMessage(
                  { id: 'admin.status.incidents.lasted', defaultMessage: 'lasted {duration}' },
                  { duration: lasted }
                )
              : intl.formatMessage(
                  {
                    id: 'admin.status.monitors.outcome.ongoing',
                    defaultMessage: '{duration}, ongoing',
                  },
                  { duration: lasted }
                ),
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      </div>
      <span className="hidden md:block">
        <LifecycleBadge status={incident.status as StatusIncidentLifecycle} />
      </span>
      <span className="hidden text-xs text-muted-foreground md:block">
        {formatDate(new Date(incident.startedAt), DAY_TIME)}
      </span>
      <span className="text-end">
        <button
          type="button"
          className="text-xs font-medium underline underline-offset-2"
          onClick={(e) => {
            e.stopPropagation()
            open()
          }}
        >
          {intl.formatMessage({
            id: 'admin.status.incidents.openReport',
            defaultMessage: 'Report',
          })}
        </button>
      </span>
    </li>
  )
}

function NotPostedRow({ downtime: d, now }: { downtime: StatusHistoryDowntime; now: number }) {
  const intl = useIntl()
  const formatDate = useLocalDateFormatter()
  const navigate = useNavigate()
  const ongoing = d.endedAt === null
  const lasted = durationLabel(
    intl,
    (d.endedAt ? Date.parse(d.endedAt) : now) - Date.parse(d.startedAt)
  )
  const open = (incidentId: string = d.id) =>
    void navigate({ to: '/admin/status/incidents/$incidentId', params: { incidentId } })
  const detail = dotLine([
    d.publicName && writtenName(d.publicName),
    // Part of a group's shared incident.
    d.group?.name ? writtenName(d.group.name) : null,
    lasted,
    outcomeLabel(intl, notPostedOutcome(d), d.dismissedByName),
    d.snoozedUntil ? snoozedByLine(intl, formatDate, d.snoozedByName, d.snoozedUntil) : null,
  ])

  return (
    <li data-history-row="not-posted" className={ROW} onClick={() => open()}>
      <span aria-hidden="true" className="size-2 rounded-full bg-muted-foreground/50" />
      <div className="min-w-0">
        <h3 className="truncate font-medium">{notPostedTitle(intl, d.monitorName, ongoing)}</h3>
        <p className="truncate text-xs text-muted-foreground">{detail}</p>
      </div>
      <span className="hidden text-xs text-muted-foreground md:block">{notPostedLabel(intl)}</span>
      <span className="hidden text-xs text-muted-foreground md:block">
        {formatDate(new Date(d.startedAt), DAY_TIME)}
      </span>
      <span className="text-end">
        <PastIncidentAction downtime={d} onPosted={open} />
      </span>
    </li>
  )
}

function FoldRow({ hidden, onShow }: { hidden: StatusHistoryItem[]; onShow: () => void }) {
  const intl = useIntl()
  const names = [
    ...new Set(hidden.flatMap((h) => (h.type === 'downtime' ? [h.downtime.monitorName] : []))),
  ]
  return (
    <li className="flex items-center gap-4 px-4 py-2.5 text-xs text-muted-foreground">
      <span className="min-w-0 flex-1 truncate">
        {intl.formatMessage(
          {
            id: 'admin.status.incidents.moreNotPosted',
            defaultMessage: '{count} more not posted: {names}',
          },
          { count: hidden.length, names: intl.formatList(names) }
        )}
      </span>
      <button
        type="button"
        className="font-medium text-foreground underline underline-offset-2"
        onClick={onShow}
      >
        {intl.formatMessage({ id: 'admin.status.incidents.show', defaultMessage: 'Show' })}
      </button>
    </li>
  )
}
