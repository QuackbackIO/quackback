/**
 * The Incidents Open tab: Not posted incidents that need a decision first,
 * each with its deadline and Post, Snooze and Not an outage; then posted
 * incidents still open on the status page; then one line on how many were
 * not posted in the last 7 days.
 */
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { useIntl } from 'react-intl'
import { ClockIcon } from '@heroicons/react/24/outline'
import { useLocalDateFormatter } from '@/components/ui/local-date'
import { TimeAgo } from '@/components/ui/time-ago'
import { statusDowntimeQueries, type StatusNotPostedIncident } from '@/lib/client/queries/status'
import { componentStatusLabel } from '../status-admin-colors'
import { StatusIncidentList } from '../status-incident-list'
import { TIME, deadlineLine, notPostedLabel, notPostedTitle } from './incident-labels'
import { useNow } from './incident-model'
import { NotPostedActions } from './not-posted-actions'
import { groupMonitorsLine } from './group-monitors'
import { dotLine, writtenName } from '../written-parts'
import { rootCauseText } from '../root-cause-text'

export function IncidentsOpenView() {
  const intl = useIntl()
  const notPosted = useQuery(statusDowntimeQueries.notPosted())
  const items = notPosted.data?.items ?? []
  const recent = notPosted.data?.notPostedLast7d ?? 0
  const deciding = items.length > 0

  return (
    <StatusIncidentList
      kind="incident"
      state="active"
      emptyMessage={intl.formatMessage({
        id: 'admin.status.incidents.emptyOpen',
        defaultMessage: 'No open incidents',
      })}
      lead={deciding ? <NeedsDecision items={items} /> : null}
      sectionTitle={
        deciding
          ? intl.formatMessage({
              id: 'admin.status.incidents.ongoing',
              defaultMessage: 'Ongoing on the status page',
            })
          : undefined
      }
      quietEmpty={deciding}
      footer={recent > 0 ? <RecentNotPosted count={recent} /> : null}
    />
  )
}

function NeedsDecision({ items }: { items: StatusNotPostedIncident[] }) {
  const intl = useIntl()
  return (
    <section data-needs-decision="" className="px-3 pt-3">
      <h2 className="px-3 pb-2 text-xs font-medium text-muted-foreground">
        {intl.formatMessage(
          {
            id: 'admin.status.incidents.needsDecision',
            defaultMessage: 'Needs a decision · {count}',
          },
          { count: items.length }
        )}
      </h2>
      <ul className="divide-y divide-border/50 rounded-lg border border-warning/40 bg-card">
        {items.map((item) => (
          <NotPostedRow key={item.id} item={item} />
        ))}
      </ul>
    </section>
  )
}

function NotPostedRow({ item }: { item: StatusNotPostedIncident }) {
  const intl = useIntl()
  const formatDate = useLocalDateFormatter()
  const navigate = useNavigate()
  const now = useNow()
  const deadline = deadlineLine(intl, formatDate, item, now)
  const others = groupMonitorsLine(intl, item.group, item.id)
  const open = () =>
    void navigate({
      to: '/admin/status/incidents/$incidentId',
      params: { incidentId: item.id },
    })

  return (
    <li
      data-not-posted-row=""
      className="flex flex-wrap items-start gap-x-4 gap-y-2 px-4 py-3 hover:bg-muted/20 cursor-pointer"
      onClick={open}
    >
      <span aria-hidden="true" className="mt-1.5 size-2 shrink-0 rounded-full bg-destructive" />
      <div className="min-w-0 flex-1">
        <h3 className="text-sm font-semibold">{notPostedTitle(intl, item.monitorName, true)}</h3>
        <p className="mt-0.5 truncate text-xs text-muted-foreground">
          {dotLine([
            item.publicName && writtenName(item.publicName),
            intl.formatMessage(
              { id: 'admin.status.incidents.ifPosted', defaultMessage: '{impact} if posted' },
              { impact: componentStatusLabel(intl, item.downStatus) }
            ),
            item.rootCause && rootCauseText(intl, item.rootCause),
          ])}
        </p>
        {others && (
          <p data-group-line="" className="mt-0.5 text-xs text-muted-foreground">
            {others}
          </p>
        )}
      </div>
      <div className="w-56 shrink-0 text-xs">
        <span className="rounded border border-border px-1.5 py-0.5 text-muted-foreground">
          {notPostedLabel(intl)}
        </span>
        {deadline && <p className="mt-1 text-warning">{deadline}</p>}
      </div>
      <div className="w-20 shrink-0 text-xs">
        <p>{formatDate(new Date(item.startedAt), TIME)}</p>
        <TimeAgo date={item.startedAt} className="text-muted-foreground" />
      </div>
      <div className="basis-full ps-6" onClick={(e) => e.stopPropagation()}>
        <NotPostedActions incident={item} />
      </div>
    </li>
  )
}

function RecentNotPosted({ count }: { count: number }) {
  const intl = useIntl()
  return (
    <p className="flex items-center gap-1.5 px-6 pb-6 pt-1 text-xs text-muted-foreground">
      <ClockIcon className="size-3.5" aria-hidden="true" />
      {intl.formatMessage(
        {
          id: 'admin.status.incidents.recentNotPosted',
          defaultMessage: '{count} not posted in the last 7 days, all recovered or dismissed.',
        },
        { count }
      )}
      <Link
        to="/admin/status"
        search={{ view: 'all' }}
        className="font-medium text-foreground underline underline-offset-2"
      >
        {intl.formatMessage({
          id: 'admin.status.incidents.seeHistory',
          defaultMessage: 'See History',
        })}
      </Link>
    </p>
  )
}
