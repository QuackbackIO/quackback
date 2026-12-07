import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { FormattedMessage, useIntl, type IntlShape } from 'react-intl'
import type {
  AdminEntity,
  OverviewAttentionItem,
  OverviewLink,
  OverviewMomentumItem,
  OverviewPublishItem,
  OverviewReason,
} from '@/lib/shared/admin-overview'
import { cn } from '@/lib/shared/utils'
import { EntityIcon } from '@/components/admin/entity-icon'
import { StatusBadge } from '@/components/ui/status-badge'
import { Avatar } from '@/components/ui/avatar'
import { TimeAgo } from '@/components/ui/time-ago'
import { useFormatNumber } from '@/components/ui/format-number'

/**
 * Home's rows: what needs attention, what is gaining votes and what waits to
 * be published. The server sends each row's facts as data; the words are
 * the teammate's language. Titles, names, boards and status names are what
 * the workspace and its visitors wrote, and read in their own direction.
 */

const REASONS = {
  urgent: { id: 'admin.overview.rows.reasonUrgent', defaultMessage: 'Urgent' },
  high: { id: 'admin.overview.rows.reasonHigh', defaultMessage: 'High' },
  unassigned: { id: 'admin.overview.rows.reasonUnassigned', defaultMessage: 'Unassigned' },
  waiting: { id: 'admin.overview.rows.reasonWaiting', defaultMessage: 'Waiting on reply' },
} as const

const PUBLISH_STATUS = {
  draft: { id: 'admin.overview.rows.draft', defaultMessage: 'Draft' },
  scheduled: { id: 'admin.overview.rows.scheduled', defaultMessage: 'Scheduled' },
} as const

export function OverviewNavLink({
  link,
  className,
  children,
  onClick,
}: {
  link: OverviewLink
  className?: string
  children: ReactNode
  onClick?: () => void
}) {
  return (
    <Link
      to={link.to}
      search={link.search}
      params={link.params}
      onClick={onClick}
      className={cn('text-inherit no-underline', className)}
    >
      {children}
    </Link>
  )
}

function OverviewEntityRow({
  link,
  entity,
  title,
  written = false,
  badge,
  badgeColor,
  meta,
  trailing,
}: {
  link: OverviewLink
  entity: AdminEntity
  title: ReactNode
  /**
   * The title is text someone wrote: its line reads in the text's own
   * direction, so a long English title is cut at its end on an Arabic page.
   */
  written?: boolean
  badge?: string
  badgeColor?: string | null
  meta?: ReactNode
  trailing?: ReactNode
}) {
  return (
    <OverviewNavLink
      link={link}
      className="flex w-full min-w-0 items-center gap-3 px-3 py-3 text-start transition-colors hover:bg-muted/40 sm:px-4"
    >
      <EntityIcon entity={entity} className="mt-0.5 self-start" />
      <span className="min-w-0 flex-1">
        <span
          className="block break-words text-sm font-medium line-clamp-2 sm:line-clamp-1"
          dir={written ? 'auto' : undefined}
        >
          {title}
        </span>
        {badge || meta ? (
          <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            {badge ? (
              <StatusBadge name={badge} color={badgeColor} className="shrink-0 text-xs" />
            ) : null}
            {badge && meta ? <span aria-hidden="true">·</span> : null}
            {meta ? <span className="min-w-0 truncate">{meta}</span> : null}
          </span>
        ) : null}
      </span>
      {trailing ? <span className="flex shrink-0 items-center gap-2">{trailing}</span> : null}
    </OverviewNavLink>
  )
}

/** Text someone wrote, in its own direction. */
function Written({ children }: { children: ReactNode }) {
  return <span dir="auto">{children}</span>
}

/** The badge's words; a post's status is named as the workspace wrote it. */
function reasonLabel(intl: IntlShape, reason: OverviewReason): string {
  switch (reason.kind) {
    case 'priority':
      return intl.formatMessage(REASONS[reason.priority])
    case 'unassigned':
      return intl.formatMessage(REASONS.unassigned)
    case 'waiting':
      return intl.formatMessage(REASONS.waiting)
    case 'status':
      return reason.name
  }
}

function AttentionMeta({ meta }: { meta: OverviewAttentionItem['meta'] }) {
  if (meta.kind === 'feedback') {
    return (
      <>
        <Written>{meta.boardName}</Written> · <TimeAgo date={meta.at} short />
      </>
    )
  }
  const visitor = meta.visitorName ? (
    <Written>{meta.visitorName}</Written>
  ) : (
    <FormattedMessage id="admin.overview.rows.customer" defaultMessage="Customer" />
  )
  if (!meta.waitingSince) return visitor
  return (
    <>
      {visitor} ·{' '}
      <FormattedMessage
        id="admin.overview.rows.waitingFor"
        defaultMessage="waiting {age}"
        values={{ age: <TimeAgo date={meta.waitingSince} short /> }}
      />
    </>
  )
}

export function AttentionRow({ item }: { item: OverviewAttentionItem }) {
  const intl = useIntl()
  return (
    <OverviewEntityRow
      link={item.link}
      entity={item.entity}
      written={Boolean(item.title)}
      title={
        item.title ?? (
          <FormattedMessage
            id="admin.overview.rows.untitledConversation"
            defaultMessage="Conversation"
          />
        )
      }
      badge={reasonLabel(intl, item.reason)}
      badgeColor={item.reasonColor}
      meta={<AttentionMeta meta={item.meta} />}
      trailing={
        item.ownerName ? (
          <Avatar name={item.ownerName} className="hidden size-6 text-[11px] sm:flex" />
        ) : null
      }
    />
  )
}

export function MomentumRow({ item }: { item: OverviewMomentumItem }) {
  const formatNumber = useFormatNumber()
  return (
    <OverviewEntityRow
      link={item.link}
      entity={item.entity}
      written
      title={item.title}
      trailing={
        <span className="text-xs font-medium tabular-nums text-muted-foreground">
          {formatNumber(item.votesLast7d, { signDisplay: 'always' })}
        </span>
      }
    />
  )
}

export function DeskRow({ item }: { item: OverviewPublishItem }) {
  const intl = useIntl()
  return (
    <OverviewEntityRow
      link={item.link}
      entity={item.entity}
      written
      title={item.title}
      badge={intl.formatMessage(PUBLISH_STATUS[item.status])}
      meta={
        item.scheduledAt ? (
          <TimeAgo date={item.scheduledAt} />
        ) : item.authorName ? (
          <Written>{item.authorName}</Written>
        ) : null
      }
    />
  )
}
