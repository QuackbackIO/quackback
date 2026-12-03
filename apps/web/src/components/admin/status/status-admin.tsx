import { useQuery } from '@tanstack/react-query'
import {
  CalendarIcon,
  DocumentTextIcon,
  EnvelopeIcon,
  ExclamationTriangleIcon,
  SignalIcon,
  ViewfinderCircleIcon,
} from '@heroicons/react/24/solid'
import { Outlet, useLocation, useNavigate } from '@tanstack/react-router'
import { useIntl } from 'react-intl'
import { AdminFilterLayout } from '@/components/admin/admin-filter-layout'
import { FilterSection } from '@/components/shared/filter-section'
import { MENU_ICON, MENU_ROW } from '@/components/ui/menu'
import { cn } from '@/lib/shared/utils'
import { Route } from '@/routes/admin/status'
import { listStatusIncidentsAdminFn } from '@/lib/server/functions/status'
import {
  statusComponentQueries,
  statusDowntimeQueries,
  statusKeys,
  statusSubscriberQueries,
} from '@/lib/client/queries/status'
import { MaintenanceListView } from './maintenance/maintenance-list-view'
import { IncidentsHistoryView } from './incidents/incidents-history-view'
import { IncidentsOpenView } from './incidents/incidents-open-view'
import { StatusIncidentModal } from './status-incident-editor'
import { StatusOverviewView } from './status-overview-view'
import { StatusTemplatesView } from './status-templates-view'
import { StatusSubscribersView } from './status-subscribers-view'
import {
  StatusNoAccess,
  canOpenStatusView,
  defaultStatusView,
  useStatusAccess,
  type StatusAccess,
  type StatusAdminView,
} from './status-access'

export type { StatusAdminView } from './status-access'

function useIncidentCount(
  kind: 'incident' | 'maintenance',
  state: 'active' | 'all',
  enabled: boolean
) {
  const { data } = useQuery({
    queryKey: [...statusKeys.incidentList({ kind, state }), 'count'],
    queryFn: () => listStatusIncidentsAdminFn({ data: { kind, state, limit: 50 } }),
    staleTime: 15 * 1000,
    enabled,
  })
  if (!data) return undefined
  return data.hasMore ? `${data.items.length}+` : data.items.length
}

function CountBadge({ count, gold }: { count: number | string | undefined; gold?: boolean }) {
  if (count === undefined) return null
  if (gold) {
    return (
      <span
        data-attention-badge=""
        className="ms-auto inline-flex min-w-5 shrink-0 items-center justify-center rounded-full bg-primary px-1.5 text-[11px] font-medium tabular-nums text-primary-foreground"
      >
        {count}
      </span>
    )
  }
  return (
    <span className="ms-auto shrink-0 text-[11px] tabular-nums text-muted-foreground">{count}</span>
  )
}

function SideItem({
  active,
  onClick,
  icon: Icon,
  children,
  count,
  gold,
}: {
  active: boolean
  onClick: () => void
  icon: React.ElementType
  children: React.ReactNode
  count?: number | string
  /** The one gold count in the menu: incidents that need attention. */
  gold?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      data-active={active || undefined}
      className={cn(
        MENU_ROW,
        'w-full',
        active
          ? 'bg-muted text-foreground font-medium'
          : 'text-muted-foreground hover:text-foreground hover:bg-muted/50'
      )}
    >
      <Icon className={MENU_ICON} />
      <span className="min-w-0 flex-1 truncate text-start">{children}</span>
      <CountBadge count={count} gold={gold} />
    </button>
  )
}

/** The view the menu marks: Monitors on its pages, else the `view` search param. */
function useActiveView(fallback: StatusAdminView): StatusAdminView {
  const search = Route.useSearch()
  const pathname = useLocation({ select: (l) => l.pathname })
  if (pathname.startsWith('/admin/status/monitors')) return 'monitors'
  if (pathname.startsWith('/admin/status/incidents')) return 'open'
  if (pathname.startsWith('/admin/status/maintenance')) return 'maintenance'
  const view = search.view ?? fallback
  return view === 'components' ? 'monitors' : view
}

/**
 * The menu: Overview, Monitors, Incidents, Maintenance, Subscribers, and
 * Templates (the incident composer has no link to it). Only views this role
 * can open, and counts only where the role can read what they count.
 */
function StatusFilterNav({ view, access }: { view: StatusAdminView; access: StatusAccess }) {
  const intl = useIntl()
  const navigate = useNavigate({ from: Route.fullPath })
  const attention = useQuery({ ...statusDowntimeQueries.badge(), enabled: access.canPublish })
  const maintenanceCount = useIncidentCount('maintenance', 'active', access.canPublish)
  const componentsQuery = useQuery({ ...statusComponentQueries.list(), enabled: access.canManage })
  const subscriberCounts = useQuery({
    ...statusSubscriberQueries.counts(),
    enabled: access.canManage,
  })

  const monitorCount = componentsQuery.data
    ? componentsQuery.data.groups.reduce((n, g) => n + g.components.length, 0) +
      componentsQuery.data.ungrouped.length
    : undefined

  function go(next: StatusAdminView) {
    if (next === 'monitors') void navigate({ to: '/admin/status/monitors' })
    else void navigate({ to: '/admin/status', search: { view: next } })
  }

  return (
    <div className="space-y-0 flex flex-col h-full">
      <FilterSection
        title={intl.formatMessage({
          id: 'admin.status.nav.section',
          defaultMessage: 'Status page',
        })}
      >
        <div className="space-y-1">
          {access.canPublish && (
            <SideItem active={view === 'overview'} onClick={() => go('overview')} icon={SignalIcon}>
              {intl.formatMessage({ id: 'admin.status.nav.overview', defaultMessage: 'Overview' })}
            </SideItem>
          )}
          {access.canManage && (
            <SideItem
              active={view === 'monitors'}
              icon={ViewfinderCircleIcon}
              onClick={() => go('monitors')}
              count={monitorCount}
            >
              {intl.formatMessage({ id: 'admin.status.nav.monitors', defaultMessage: 'Monitors' })}
            </SideItem>
          )}
          {access.canPublish && (
            <>
              <SideItem
                active={view === 'open' || view === 'all'}
                onClick={() => go('open')}
                icon={ExclamationTriangleIcon}
                count={attention.data || undefined}
                gold
              >
                {intl.formatMessage({
                  id: 'admin.status.nav.incidents',
                  defaultMessage: 'Incidents',
                })}
              </SideItem>
              <SideItem
                active={view === 'maintenance'}
                icon={CalendarIcon}
                onClick={() => go('maintenance')}
                count={maintenanceCount}
              >
                {intl.formatMessage({
                  id: 'admin.status.nav.maintenance',
                  defaultMessage: 'Maintenance',
                })}
              </SideItem>
            </>
          )}
          {access.canManage && (
            <SideItem
              active={view === 'subscribers'}
              icon={EnvelopeIcon}
              onClick={() => go('subscribers')}
              count={subscriberCounts.data?.total}
            >
              {intl.formatMessage({
                id: 'admin.status.nav.subscribers',
                defaultMessage: 'Subscribers',
              })}
            </SideItem>
          )}
          {access.canPublish && (
            <SideItem
              active={view === 'templates'}
              onClick={() => go('templates')}
              icon={DocumentTextIcon}
            >
              {intl.formatMessage({
                id: 'admin.status.nav.templates',
                defaultMessage: 'Templates',
              })}
            </SideItem>
          )}
        </div>
      </FilterSection>
    </div>
  )
}

/** Open and History over the incident list. */
function IncidentTabs({ view }: { view: 'open' | 'all' }) {
  const intl = useIntl()
  const navigate = useNavigate({ from: Route.fullPath })
  const tabs = [
    {
      view: 'open' as const,
      label: intl.formatMessage({ id: 'admin.status.incidents.tabOpen', defaultMessage: 'Open' }),
    },
    {
      view: 'all' as const,
      label: intl.formatMessage({
        id: 'admin.status.incidents.tabHistory',
        defaultMessage: 'History',
      }),
    },
  ]
  return (
    <div role="tablist" className="flex gap-4 px-6 pt-3 text-sm">
      {tabs.map((tab) => (
        <button
          key={tab.view}
          type="button"
          role="tab"
          aria-selected={view === tab.view}
          onClick={() => void navigate({ to: '/admin/status', search: { view: tab.view } })}
          className={cn(
            'border-b-2 pb-1.5 transition-colors',
            view === tab.view
              ? 'border-foreground font-medium text-foreground'
              : 'border-transparent text-muted-foreground hover:text-foreground'
          )}
        >
          {tab.label}
        </button>
      ))}
    </div>
  )
}

/** The views on `/admin/status` itself, picked by the `view` search param. */
export function StatusAdminViews() {
  const search = Route.useSearch()
  const access = useStatusAccess()
  const view = search.view ?? defaultStatusView(access)
  if (!view) return null
  if (!canOpenStatusView(view, access)) return <StatusNoAccess view={view} />
  return (
    <>
      {view === 'overview' && <StatusOverviewView />}
      {view === 'open' && (
        <div className="flex flex-col flex-1 min-h-0">
          <IncidentTabs view="open" />
          <IncidentsOpenView />
        </div>
      )}
      {view === 'maintenance' && <MaintenanceListView />}
      {view === 'all' && (
        <div className="flex flex-col flex-1 min-h-0">
          <IncidentTabs view="all" />
          <IncidentsHistoryView />
        </div>
      )}
      {view === 'templates' && <StatusTemplatesView />}
      {view === 'subscribers' && <StatusSubscribersView />}
    </>
  )
}

/** The Status admin shell: the menu beside the page the route opens. */
export function StatusAdmin() {
  const intl = useIntl()
  const search = Route.useSearch()
  const access = useStatusAccess()
  const fallback = defaultStatusView(access)
  const view = useActiveView(fallback ?? 'overview')

  // A role with neither status permission can read none of this.
  if (!fallback) {
    return (
      <div className="flex h-full">
        <StatusNoAccess />
      </div>
    )
  }

  return (
    <>
      <AdminFilterLayout
        headerTitle={intl.formatMessage({
          id: 'admin.status.admin.headerTitle',
          defaultMessage: 'Status',
        })}
        filters={<StatusFilterNav view={view} access={access} />}
      >
        <Outlet />
      </AdminFilterLayout>

      {/* The editor reads and writes incidents, which is publish's to do. */}
      {access.canPublish && <StatusIncidentModal incidentId={search.incident} />}
    </>
  )
}
