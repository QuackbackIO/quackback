import { useState } from 'react'
import { useIntl } from 'react-intl'
import { ChevronRightIcon, InformationCircleIcon } from '@heroicons/react/24/outline'
import { cn } from '@/lib/shared/utils'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  COMPONENT_STATUS_STYLE,
  COMPONENT_STATUS_LABEL,
  worstComponentStatus,
} from './status-colors'
import {
  SMALL_SCREEN_DAYS,
  StatusUptimeBar,
  StatusUptimeRangeLabels,
  type StatusUptimeDay,
} from './status-uptime-bar'
import { StatusResponseTime, type StatusResponseTimePoint } from './status-response-time'
import type { StatusComponentId, StatusComponentGroupId } from '@quackback/ids'
import type { StatusComponentStatus } from '@/lib/server/domains/status'

export interface StatusComponentData {
  id: StatusComponentId
  /** The Name on status page. */
  name: string
  description: string | null
  status: StatusComponentStatus
  showUptime: boolean
}

export interface StatusComponentGroupData {
  id: StatusComponentGroupId
  name: string
  collapsed: boolean
  components: StatusComponentData[]
}

/** A component's uptime: its days, and its uptime over the last 30 and 90 days. */
export interface StatusComponentUptime {
  days: StatusUptimeDay[]
  uptime: { d30: number | null; d90: number | null }
}

interface StatusComponentsListProps {
  groups: StatusComponentGroupData[]
  ungroupedComponents: StatusComponentData[]
  /** Uptime per component id. Components with `showUptime: false` or no entry
   *  render without the uptime bar. */
  uptimeByComponentId: Map<string, StatusComponentUptime>
  /** Response time per component id, for those whose chart is turned on. */
  responseTimeByComponentId?: Map<string, StatusResponseTimePoint[]>
  className?: string
}

/** "98.92%" beside the name: the range the bar shows, 30 days on a phone and
 *  90 wider, switched by CSS like the bar itself. */
function UptimePct({ uptime, days }: { uptime: StatusComponentUptime['uptime']; days: number }) {
  const intl = useIntl()
  const format = (pct: number | null) =>
    pct === null
      ? null
      : intl.formatMessage(
          { id: 'portal.status.uptime.rowPct', defaultMessage: '{pct}%' },
          {
            pct: intl.formatNumber(pct, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
          }
        )
  const wide = format(days > SMALL_SCREEN_DAYS ? uptime.d90 : uptime.d30)
  const small = format(uptime.d30)
  if (wide === null && small === null) return null
  return (
    <span className="shrink-0 text-xs font-normal text-muted-foreground tabular-nums">
      {days > SMALL_SCREEN_DAYS ? (
        <>
          <span className="sm:hidden">{small}</span>
          <span className="hidden sm:inline">{wide}</span>
        </>
      ) : (
        small
      )}
    </span>
  )
}

function StatusLabel({ status }: { status: StatusComponentStatus }) {
  const intl = useIntl()
  return (
    <span className={cn('shrink-0 text-[13px] font-medium', COMPONENT_STATUS_STYLE[status].text)}>
      {intl.formatMessage(COMPONENT_STATUS_LABEL[status])}
    </span>
  )
}

function ComponentRow({
  component,
  uptime,
  responseTime,
  indent,
}: {
  component: StatusComponentData
  uptime: StatusComponentUptime | undefined
  responseTime: StatusResponseTimePoint[] | undefined
  indent?: boolean
}) {
  const showBar = component.showUptime && uptime && uptime.days.length > 0

  return (
    <div
      className={cn('flex flex-col gap-2.5 px-4 py-3.5 sm:px-5', indent && 'sm:ps-9')}
      data-status-service={component.id}
    >
      <div className="flex items-center justify-between gap-3">
        <span className="flex min-w-0 items-center gap-2 text-sm font-medium">
          <span className="truncate">{component.name}</span>
          {component.description && (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  className="shrink-0 text-muted-foreground/50 hover:text-muted-foreground"
                >
                  <InformationCircleIcon className="h-3.5 w-3.5" />
                  <span className="sr-only">{component.description}</span>
                </button>
              </TooltipTrigger>
              <TooltipContent>
                <span>{component.description}</span>
              </TooltipContent>
            </Tooltip>
          )}
          {showBar && <UptimePct uptime={uptime.uptime} days={uptime.days.length} />}
        </span>
        <StatusLabel status={component.status} />
      </div>
      {showBar && <StatusUptimeBar days={uptime.days} componentName={component.name} />}
      {responseTime && <StatusResponseTime points={responseTime} />}
    </div>
  )
}

function ComponentGroupSection({
  group,
  uptimeByComponentId,
  responseTimeByComponentId,
}: {
  group: StatusComponentGroupData
  uptimeByComponentId: Map<string, StatusComponentUptime>
  responseTimeByComponentId?: Map<string, StatusResponseTimePoint[]>
}) {
  const intl = useIntl()
  const worst = worstComponentStatus(group.components.map((c) => c.status))
  // A group with a problem opens, whatever its default, so the affected
  // service is in view.
  const [open, setOpen] = useState(!group.collapsed || worst !== 'operational')

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger asChild>
        <button
          type="button"
          className="flex w-full items-center gap-2 bg-muted/30 px-4 py-2.5 text-start hover:bg-muted/50 sm:px-5"
        >
          <ChevronRightIcon
            aria-hidden
            className={cn(
              'h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform duration-200 rtl:-scale-x-100',
              open && 'rotate-90 rtl:-rotate-90'
            )}
          />
          <span className="min-w-0 truncate text-sm font-semibold">{group.name}</span>
          <span className="shrink-0 text-xs text-muted-foreground">
            {intl.formatMessage(
              {
                id: 'portal.status.section.groupCount',
                defaultMessage: '{count, plural, one {# service} other {# services}}',
              },
              { count: group.components.length }
            )}
          </span>
          <span className="ms-auto">
            <StatusLabel status={worst} />
          </span>
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="divide-y divide-border/40 border-t border-border/40">
          {group.components.map((component) => (
            <ComponentRow
              key={component.id}
              component={component}
              uptime={uptimeByComponentId.get(component.id)}
              responseTime={responseTimeByComponentId?.get(component.id)}
              indent
            />
          ))}
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}

/** The single bordered "current status by service" card: ungrouped
 *  components first, then each group as a collapsible section whose header
 *  gives its service count and worst status, then the bars' date range. */
export function StatusComponentsList({
  groups,
  ungroupedComponents,
  uptimeByComponentId,
  responseTimeByComponentId,
  className,
}: StatusComponentsListProps) {
  const barDays = Math.max(
    0,
    ...[...ungroupedComponents, ...groups.flatMap((g) => g.components)]
      .filter((c) => c.showUptime)
      .map((c) => uptimeByComponentId.get(c.id)?.days.length ?? 0)
  )
  return (
    <div
      className={cn(
        'overflow-hidden rounded-lg border border-border/50 bg-card shadow-xs',
        className
      )}
    >
      <div className="divide-y divide-border/40">
        {ungroupedComponents.map((component) => (
          <ComponentRow
            key={component.id}
            component={component}
            uptime={uptimeByComponentId.get(component.id)}
            responseTime={responseTimeByComponentId?.get(component.id)}
          />
        ))}
        {groups.map((group) => (
          <ComponentGroupSection
            key={group.id}
            group={group}
            uptimeByComponentId={uptimeByComponentId}
            responseTimeByComponentId={responseTimeByComponentId}
          />
        ))}
      </div>
      {barDays > 0 && (
        <StatusUptimeRangeLabels
          days={barDays}
          className="border-t border-border/40 px-4 py-2.5 sm:px-5"
        />
      )}
    </div>
  )
}
