/**
 * The Incidents page's Past incidents: posted incidents that are over and
 * Not posted ones in one table, newest first, grouped into the last 7 days
 * and earlier, with All, Posted and Not posted filters (Not posted carries
 * how many were not posted in the last 7 days) and a date range. The page's
 * search box sits on this row and filters it too. A row opens its incident;
 * a Not posted row says how it ended (recovered on its own, dismissed by
 * someone, snoozed by someone) and offers Post as past incident, or Undo
 * dismissal once dismissed. Beyond three, Not posted rows in a section fold
 * into one row.
 */
import { useEffect, useMemo, useState, type ReactNode, type Ref } from 'react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { useIntl } from 'react-intl'
import { Spinner } from '@/components/shared/spinner'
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
import { cn } from '@/lib/shared/utils'
import {
  statusDowntimeQueries,
  type StatusHistoryDowntime,
  type StatusHistoryItem,
  type StatusHistoryParams,
  type StatusIncidentAdmin,
} from '@/lib/client/queries/status'
import { Written } from '@/components/shared/written'
import { LifecycleText } from '../status-incident-fields'
import { IMPACT_COLORS, impactLabel, type StatusIncidentLifecycle } from '../status-admin-colors'
import { durationLabel } from '../monitors/monitor-labels'
import { StatusTable, StatusTableRow, StatusTableSection } from '../status-table'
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

/** Title and meta, the state and the start (from `md`), then the row's action, if any. */
const PAST_GRID =
  'grid-cols-[2.25rem_minmax(0,1fr)_auto] md:grid-cols-[2.25rem_minmax(0,1fr)_6.5rem_7.5rem_9rem]'

type Filter = StatusHistoryParams['filter']
type Range = 'all' | '7' | '30' | '90'

export function IncidentsHistoryView({
  search,
  searchBox,
  headingRef,
  onSettled,
}: {
  /** The page's search, debounced. */
  search?: string
  /** The page's search box, shown on this section's filter row. */
  searchBox?: ReactNode
  /** The section heading, the page's scroll target for `?view=all`. */
  headingRef?: Ref<HTMLHeadingElement>
  /** Called once the first page has loaded, so the page can scroll to this section. */
  onSettled?: () => void
}) {
  const intl = useIntl()
  const now = useNow(60_000)
  const [filter, setFilter] = useState<Filter>('all')
  const [range, setRange] = useState<Range>('all')
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())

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

  // Incidents still open are in the card above, not here.
  const items = useMemo(
    () =>
      (data?.pages.flatMap((p) => p.items) ?? []).filter(
        (item) => item.type !== 'incident' || item.incident.resolvedAt !== null
      ),
    [data]
  )
  // A page of only open incidents shows nothing here: keep loading until a
  // row shows or there is no more, rather than flash the empty state.
  const waiting = isLoading || (items.length === 0 && (hasNextPage || isFetchingNextPage))
  useEffect(() => {
    if (items.length === 0 && hasNextPage && !isFetchingNextPage) void fetchNextPage()
  }, [items.length, hasNextPage, isFetchingNextPage, fetchNextPage])
  useEffect(() => {
    if (!waiting) onSettled?.()
  }, [waiting, onSettled])

  const sections = historySections(items, now, {
    fold: filter === 'all' && !search,
    expanded,
  })

  const recentCount = recent.data?.notPostedLast7d ?? 0
  const filters: Array<{ value: Filter; label: string; count?: number }> = [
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
    { value: 'not_posted', label: notPostedLabel(intl), count: recentCount || undefined },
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

  return (
    <section data-past-incidents="" className="space-y-3">
      <h2 ref={headingRef} id="past-incidents" className="scroll-mt-4 text-sm font-medium">
        {intl.formatMessage({
          id: 'admin.status.incidents.past',
          defaultMessage: 'Past incidents',
        })}
      </h2>
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-full sm:w-56">{searchBox}</div>
        <div className="inline-flex h-8 items-center rounded-md border border-border/50 p-0.5">
          {filters.map((f) => (
            <button
              key={f.value}
              type="button"
              aria-pressed={filter === f.value}
              onClick={() => setFilter(f.value)}
              className={cn(
                'inline-flex h-full items-center gap-1.5 rounded px-2.5 text-xs font-medium transition-colors',
                filter === f.value
                  ? 'bg-muted text-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {f.label}
              {f.count !== undefined && (
                <span className="tabular-nums text-muted-foreground">{f.count}</span>
              )}
            </button>
          ))}
        </div>
        <Select value={range} onValueChange={(v) => setRange(v as Range)}>
          <SelectTrigger
            size="sm"
            className="h-8 w-32"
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

      <StatusTable>
        {waiting ? (
          <div className="space-y-2 p-3">
            {Array.from({ length: 3 }).map((_, i) => (
              <Skeleton key={i} className="h-6 w-full" />
            ))}
          </div>
        ) : items.length === 0 ? (
          <p className="px-4 py-3 text-sm text-muted-foreground">
            {search
              ? intl.formatMessage({
                  id: 'admin.status.incidents.noMatch',
                  defaultMessage: 'No incidents match your search',
                })
              : intl.formatMessage({
                  id: 'admin.status.incidents.emptyHistory',
                  defaultMessage: 'No incidents yet.',
                })}
          </p>
        ) : (
          sections.map((section, i) => (
            <div key={section.key}>
              <StatusTableSection
                grid={PAST_GRID}
                className={i === 0 ? 'border-t-0' : undefined}
                label={
                  section.key === 'recent'
                    ? intl.formatMessage({
                        id: 'admin.status.incidents.section.recent',
                        defaultMessage: 'Last 7 days',
                      })
                    : intl.formatMessage({
                        id: 'admin.status.incidents.section.earlier',
                        defaultMessage: 'Earlier',
                      })
                }
              />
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
            </div>
          ))
        )}
        {hasNextPage && !waiting && (
          <div ref={loadMoreRef} className="flex justify-center p-2">
            {isFetchingNextPage && <Spinner />}
          </div>
        )}
      </StatusTable>
    </section>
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

function PostedRow({ incident, now }: { incident: StatusIncidentAdmin; now: number }) {
  const intl = useIntl()
  const formatDate = useLocalDateFormatter()
  const navigate = useNavigate()
  const end = incident.resolvedAt ? Date.parse(incident.resolvedAt) : now
  const lasted = durationLabel(intl, end - Date.parse(incident.startedAt))
  const meta = dotLine([
    incident.affectedComponents.length > 0 &&
      incident.affectedComponents.map((c, i) => (
        <span key={c.componentId}>
          {i > 0 && ', '}
          {writtenName(c.name)}
        </span>
      )),
    impactLabel(intl, incident.impact),
    intl.formatMessage(
      { id: 'admin.status.incidents.lasted', defaultMessage: 'lasted {duration}' },
      { duration: lasted }
    ),
  ])
  return (
    <StatusTableRow
      grid={PAST_GRID}
      data-history-row="posted"
      className="cursor-pointer"
      handle={
        <span
          aria-hidden="true"
          className="size-2 rounded-full"
          style={{ backgroundColor: IMPACT_COLORS[incident.impact] }}
        />
      }
      onClick={() =>
        void navigate({
          to: '/admin/status/incidents/$incidentId',
          params: { incidentId: incident.id },
        })
      }
    >
      {/* The title truncates last: the meta gives way first. */}
      <div className="flex min-w-0 items-baseline gap-2">
        <Written as="h3" className="max-w-full shrink-0 truncate text-sm font-medium">
          <Link
            to="/admin/status/incidents/$incidentId"
            params={{ incidentId: incident.id }}
            onClick={(e) => e.stopPropagation()}
            className="hover:underline"
          >
            {incident.title}
          </Link>
        </Written>
        <span className="min-w-0 truncate text-xs text-muted-foreground">{meta}</span>
      </div>
      <span className="hidden md:flex">
        <LifecycleText status={incident.status as StatusIncidentLifecycle} />
      </span>
      <span className="hidden truncate text-xs text-muted-foreground md:block">
        {formatDate(new Date(incident.startedAt), DAY_TIME)}
      </span>
    </StatusTableRow>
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
    <StatusTableRow
      grid={PAST_GRID}
      data-history-row="not-posted"
      className="cursor-pointer"
      handle={<span aria-hidden="true" className="size-2 rounded-full bg-muted-foreground/50" />}
      onClick={() => open()}
      menu={<PastIncidentAction downtime={d} onPosted={open} />}
    >
      <div className="flex min-w-0 items-baseline gap-2">
        <h3 className="max-w-full shrink-0 truncate text-sm font-medium">
          <Link
            to="/admin/status/incidents/$incidentId"
            params={{ incidentId: d.id }}
            onClick={(e) => e.stopPropagation()}
            className="hover:underline"
          >
            {notPostedTitle(intl, d.monitorName, ongoing)}
          </Link>
        </h3>
        <span className="min-w-0 truncate text-xs text-muted-foreground">{detail}</span>
      </div>
      <span className="hidden truncate text-xs text-muted-foreground md:block">
        {notPostedLabel(intl)}
      </span>
      <span className="hidden truncate text-xs text-muted-foreground md:block">
        {formatDate(new Date(d.startedAt), DAY_TIME)}
      </span>
    </StatusTableRow>
  )
}

function FoldRow({ hidden, onShow }: { hidden: StatusHistoryItem[]; onShow: () => void }) {
  const intl = useIntl()
  const names = [
    ...new Set(hidden.flatMap((h) => (h.type === 'downtime' ? [h.downtime.monitorName] : []))),
  ]
  return (
    <div className="flex items-center gap-4 border-t border-border/40 py-2.5 ps-14 pe-4 text-xs text-muted-foreground">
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
    </div>
  )
}
