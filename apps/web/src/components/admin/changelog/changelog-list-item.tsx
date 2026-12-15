import { CHANGELOG_NOTIFICATION_LABELS, CHANGELOG_STATUS_LABELS } from './changelog-status-labels'
import { FormattedMessage, useIntl } from 'react-intl'
import { Button } from '@/components/ui/button'
import { StatusBadge } from '@/components/ui/status-badge'
import { TimeAgo } from '@/components/ui/time-ago'
import { LocalDate } from '@/components/ui/local-date'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  EllipsisHorizontalIcon,
  PencilIcon,
  TrashIcon,
  LinkIcon,
} from '@heroicons/react/24/outline'
import type { ChangelogId, PrincipalId, PostId } from '@quackback/ids'
import { stripMarkdownPreview } from '@/lib/shared/utils'
import { toIsoDateOnly } from '@/lib/shared/utils/date'

interface ChangelogListItemProps {
  id: ChangelogId
  title: string
  content: string
  status: 'draft' | 'scheduled' | 'published'
  notifyOnPublish?: boolean | null
  notificationClaimed?: boolean
  publishedAt: string | null
  displayDate?: string | null
  createdAt: string
  author: {
    id: PrincipalId
    name: string
    avatarUrl: string | null
  } | null
  linkedPosts: Array<{
    id: PostId
    title: string
    voteCount: number
  }>
  onEdit?: (id: ChangelogId) => void
  onDelete?: (id: ChangelogId) => void
}

const STATUS_COLORS = {
  draft: 'var(--muted-foreground)',
  scheduled: '#3b82f6', // blue-500 (no semantic blue token)
  published: 'var(--success)',
} as const

export function ChangelogListItem({
  id,
  title,
  content,
  status,
  notifyOnPublish,
  notificationClaimed,
  publishedAt,
  displayDate,
  createdAt,
  author,
  linkedPosts,
  onEdit,
  onDelete,
}: ChangelogListItemProps) {
  const intl = useIntl()
  const contentPreview = stripMarkdownPreview(content, 150)
  const portalDisplayDate =
    status === 'published' &&
    displayDate &&
    publishedAt &&
    // The published date is picked as a calendar day (noon UTC on it), so
    // the days compare in UTC: the same answer on the server and in every zone.
    toIsoDateOnly(new Date(displayDate)) !== toIsoDateOnly(new Date(publishedAt))
      ? displayDate
      : null

  return (
    <div
      className="group relative flex items-start gap-4 p-4 hover:bg-muted/20 transition-colors cursor-pointer"
      onClick={() => onEdit?.(id)}
    >
      {/* Content */}
      <div className="flex-1 min-w-0">
        {/* Status badge */}
        <div className="mb-1 flex flex-wrap items-center gap-2">
          <StatusBadge
            name={intl.formatMessage(
              status === 'published' && notificationClaimed && notifyOnPublish === false
                ? CHANGELOG_NOTIFICATION_LABELS.quiet
                : CHANGELOG_STATUS_LABELS[status]
            )}
            color={STATUS_COLORS[status]}
          />
          {status !== 'draft' && !notificationClaimed && notifyOnPublish === null && (
            <span className="text-xs text-amber-700 dark:text-amber-400">
              <FormattedMessage {...CHANGELOG_NOTIFICATION_LABELS.held} />
            </span>
          )}
        </div>

        {/* Title */}
        <h3 dir="auto" className="font-semibold text-base text-foreground line-clamp-1">
          {title}
        </h3>

        {/* Content preview */}
        <p dir="auto" className="text-sm text-muted-foreground/60 line-clamp-1 mt-1">
          {contentPreview}
        </p>

        {/* Meta row */}
        <div className="flex items-center text-muted-foreground gap-2 text-xs mt-2.5">
          {author && (
            <>
              <span dir="auto" className="text-foreground/80">
                {author.name}
              </span>
              <span className="text-muted-foreground/40">·</span>
            </>
          )}
          <span className="text-muted-foreground/70">
            {status === 'published' && publishedAt ? (
              <>
                <FormattedMessage
                  id="admin.changelog.listItem.publishedAgo"
                  defaultMessage="Published {time}"
                  values={{ time: <TimeAgo date={publishedAt} /> }}
                />
              </>
            ) : status === 'scheduled' && publishedAt ? (
              <FormattedMessage
                id="admin.changelog.listItem.scheduledFor"
                defaultMessage="Scheduled for {date}"
                values={{
                  date: (
                    <LocalDate
                      date={publishedAt}
                      options={{
                        month: 'short',
                        day: 'numeric',
                        hour: 'numeric',
                        minute: '2-digit',
                      }}
                    />
                  ),
                }}
              />
            ) : (
              <>
                <FormattedMessage
                  id="admin.changelog.listItem.createdAgo"
                  defaultMessage="Created {time}"
                  values={{ time: <TimeAgo date={createdAt} /> }}
                />
              </>
            )}
          </span>
          {portalDisplayDate && (
            <>
              <span className="text-muted-foreground/40">·</span>
              <span className="text-muted-foreground/70">
                <FormattedMessage
                  id="admin.changelog.listItem.showingAs"
                  defaultMessage="Showing as {date}"
                  values={{
                    date: (
                      <LocalDate
                        date={portalDisplayDate}
                        options={{
                          month: 'short',
                          day: 'numeric',
                          year: 'numeric',
                          timeZone: 'UTC',
                        }}
                      />
                    ),
                  }}
                />
              </span>
            </>
          )}
          {linkedPosts.length > 0 && (
            <span className="flex items-center gap-1 text-muted-foreground/50 ms-auto">
              <LinkIcon className="h-3.5 w-3.5" />
              {linkedPosts.length}
            </span>
          )}
        </div>
      </div>

      {/* Actions dropdown */}
      <div
        className="absolute end-2 top-1/2 -translate-y-1/2 opacity-0 group-hover:opacity-100 transition-opacity"
        onClick={(e) => e.stopPropagation()}
      >
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="h-7 w-7 hover:bg-muted/50">
              <EllipsisHorizontalIcon className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={() => onEdit?.(id)}>
              <PencilIcon className="me-2 h-4 w-4" />
              <FormattedMessage id="admin.changelog.listItem.edit" defaultMessage="Edit" />
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={() => onDelete?.(id)}
              className="text-destructive focus:text-destructive"
            >
              <TrashIcon className="me-2 h-4 w-4" />
              <FormattedMessage id="admin.changelog.listItem.delete" defaultMessage="Delete" />
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  )
}
