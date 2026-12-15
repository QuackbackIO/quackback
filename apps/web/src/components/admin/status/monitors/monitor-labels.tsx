/**
 * Words and the one coloured pill the Monitors screens share: a monitor's
 * state (Up, Down, Paused, Pending), its type, an interval and a duration.
 */
import { useIntl, type IntlShape } from 'react-intl'
import { EyeIcon, LockClosedIcon } from '@heroicons/react/20/solid'
import { cn } from '@/lib/shared/utils'
import { COMPONENT_STATUS_COLORS } from '../status-admin-colors'
import {
  durationParts,
  type MonitorState,
  type MonitorType,
  type MonitorVisibility,
} from './monitor-model'

export function MonitorAudience({ visibility }: { visibility: MonitorVisibility }) {
  const intl = useIntl()
  const hidden = visibility === 'hidden'
  const Icon = hidden ? LockClosedIcon : EyeIcon
  return (
    <span className="inline-flex items-center gap-1 text-xs font-normal text-muted-foreground">
      <Icon aria-hidden="true" className="size-3.5 shrink-0" />
      {hidden
        ? intl.formatMessage({
            id: 'admin.status.monitors.form.teamOnly',
            defaultMessage: 'Team only',
          })
        : visibility === 'segments'
          ? intl.formatMessage({
              id: 'admin.status.monitors.form.segments',
              defaultMessage: 'Segments',
            })
          : intl.formatMessage({
              id: 'admin.status.monitors.form.statusPage',
              defaultMessage: 'On the status page',
            })}
    </span>
  )
}

const STATE_COLOR: Record<MonitorState, string> = {
  up: COMPONENT_STATUS_COLORS.operational,
  down: COMPONENT_STATUS_COLORS.major_outage,
  paused: '#9ca3af',
  pending: '#9ca3af',
}

export function stateLabel(intl: IntlShape, state: MonitorState): string {
  switch (state) {
    case 'up':
      return intl.formatMessage({ id: 'admin.status.monitors.state.up', defaultMessage: 'Up' })
    case 'down':
      return intl.formatMessage({ id: 'admin.status.monitors.state.down', defaultMessage: 'Down' })
    case 'paused':
      return intl.formatMessage({
        id: 'admin.status.monitors.state.paused',
        defaultMessage: 'Paused',
      })
    case 'pending':
      return intl.formatMessage({
        id: 'admin.status.monitors.state.pending',
        defaultMessage: 'Pending',
      })
  }
}

export function typeLabel(intl: IntlShape, type: MonitorType): string {
  switch (type) {
    case 'http':
      return intl.formatMessage({
        id: 'admin.status.monitors.type.http',
        defaultMessage: 'HTTP(S)',
      })
    case 'keyword':
      return intl.formatMessage({
        id: 'admin.status.monitors.type.keyword',
        defaultMessage: 'Keyword',
      })
    case 'port':
      return intl.formatMessage({ id: 'admin.status.monitors.type.port', defaultMessage: 'Port' })
    case 'dns':
      return intl.formatMessage({ id: 'admin.status.monitors.type.dns', defaultMessage: 'DNS' })
    case 'heartbeat':
      return intl.formatMessage({
        id: 'admin.status.monitors.type.heartbeat',
        defaultMessage: 'Heartbeat',
      })
    case 'inbound':
      return intl.formatMessage({
        id: 'admin.status.monitors.type.inbound',
        defaultMessage: 'Webhook',
      })
    case 'manual':
      return intl.formatMessage({
        id: 'admin.status.monitors.type.manual',
        defaultMessage: 'Manual (no check)',
      })
  }
}

/** A duration in its largest whole unit: "40 s", "5 min", "3 h", "2 d". */
export function durationLabel(intl: IntlShape, ms: number): string {
  const { value, unit } = durationParts(ms)
  switch (unit) {
    case 'second':
      return intl.formatMessage(
        { id: 'admin.status.monitors.duration.seconds', defaultMessage: '{count} s' },
        { count: value }
      )
    case 'minute':
      return intl.formatMessage(
        { id: 'admin.status.monitors.duration.minutes', defaultMessage: '{count} min' },
        { count: value }
      )
    case 'hour':
      return intl.formatMessage(
        { id: 'admin.status.monitors.duration.hours', defaultMessage: '{count} h' },
        { count: value }
      )
    case 'day':
      return intl.formatMessage(
        { id: 'admin.status.monitors.duration.days', defaultMessage: '{count} d' },
        { count: value }
      )
  }
}

/** Configured intervals must be exact. Only elapsed times round down. */
export function exactDuration(intl: IntlShape, seconds: number): string {
  if (seconds % 60 || seconds < 60) {
    return intl.formatMessage(
      { id: 'admin.status.monitors.duration.seconds', defaultMessage: '{count} s' },
      { count: intl.formatNumber(seconds) }
    )
  }
  if (seconds % 3600) {
    return intl.formatMessage(
      { id: 'admin.status.monitors.duration.minutes', defaultMessage: '{count} min' },
      { count: intl.formatNumber(seconds / 60) }
    )
  }
  return durationLabel(intl, seconds * 1000)
}

/** The toast line when a call fails with no message written for people. */
export function failedLine(intl: IntlShape): string {
  return intl.formatMessage({
    id: 'admin.status.monitors.failed',
    defaultMessage: 'Something went wrong. Try again.',
  })
}

export function percentLabel(intl: IntlShape, share: number | null): string {
  if (share === null) return ''
  return intl.formatNumber(share, {
    style: 'percent',
    minimumFractionDigits: share === 1 ? 0 : 2,
    maximumFractionDigits: 2,
  })
}

export function latencyLabel(intl: IntlShape, ms: number | null): string {
  if (ms === null) return ''
  return intl.formatMessage(
    { id: 'admin.status.monitors.latency', defaultMessage: '{ms} ms' },
    { ms: intl.formatNumber(ms) }
  )
}

/** The state as a coloured dot and word, with how long it has lasted when known. */
export function MonitorStatePill({
  state,
  since,
  now = Date.now(),
  className,
}: {
  state: MonitorState
  since?: string | null
  now?: number
  className?: string
}) {
  const intl = useIntl()
  const lasted =
    since && state === 'down' ? durationLabel(intl, now - new Date(since).getTime()) : null
  return (
    <span
      data-monitor-state={state}
      className={cn('inline-flex items-center gap-1.5 text-xs font-medium', className)}
      style={{ color: state === 'up' || state === 'down' ? STATE_COLOR[state] : undefined }}
    >
      <span
        aria-hidden="true"
        className="size-1.5 shrink-0 rounded-full"
        style={{ backgroundColor: STATE_COLOR[state] }}
      />
      <span className={state === 'paused' || state === 'pending' ? 'text-muted-foreground' : ''}>
        {lasted ? `${stateLabel(intl, state)} ${lasted}` : stateLabel(intl, state)}
      </span>
    </span>
  )
}
