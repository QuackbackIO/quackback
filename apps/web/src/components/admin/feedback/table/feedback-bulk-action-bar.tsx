/**
 * The floating bulk-action bar for the feedback inbox: appears while a
 * multi-selection is active and applies one action — set status — to the whole
 * target set. It owns no server logic: the table view wires the status menu to
 * the bulk mutation (which fans the change out per post) and toasts the
 * summary. Mirrors the conversation inbox's bulk-action bar shape so both
 * inboxes read as one product.
 */
import { FormattedMessage, useIntl } from 'react-intl'
import { XMarkIcon, ChevronUpIcon } from '@heroicons/react/24/solid'
import { useIsMutating } from '@tanstack/react-query'
import { BULK_POST_STATUS_MUTATION_KEY } from '@/lib/client/mutations/posts'
import { STATUS_CHANGE_MAX_POSTS, STATUS_CHANGE_TOO_MANY } from '@/lib/shared/status-change-limit'
import type { PostStatusEntity } from '@/lib/shared/db-types'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

export interface FeedbackBulkActionBarProps {
  /** Number of posts the action targets. */
  count: number
  /** Available statuses for the value menu. */
  statuses: PostStatusEntity[]
  /** Extra reason to hold the status control (a bulk change in flight always does). */
  pending?: boolean
  /** Clear the selection (dismisses the bar). */
  onClear: () => void
  /** Apply a status to the whole selection. */
  onChangeStatus: (statusId: string) => void
  /** Hover or focus on the status control (start loading what it opens). */
  onStatusIntent?: () => void
}

const triggerClass =
  'inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[13px] font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-50'

export function FeedbackBulkActionBar({
  count,
  statuses,
  pending = false,
  onClear,
  onChangeStatus,
  onStatusIntent,
}: FeedbackBulkActionBarProps) {
  const intl = useIntl()
  // A batch in flight keeps the status control off, so a second cannot start.
  const running = useIsMutating({ mutationKey: BULK_POST_STATUS_MUTATION_KEY }) > 0
  // One change covers at most STATUS_CHANGE_MAX_POSTS posts.
  const tooMany = count > STATUS_CHANGE_MAX_POSTS
  const busy = pending || running || tooMany
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-4 z-40 flex justify-center px-4">
      <div
        role="toolbar"
        aria-label={intl.formatMessage({
          id: 'admin.feedback.bulkActions.bulkActions',
          defaultMessage: 'Bulk actions',
        })}
        className="pointer-events-auto flex items-center gap-0.5 rounded-full border border-border bg-background/95 px-2 py-1.5 shadow-lg backdrop-blur"
      >
        <button
          type="button"
          onClick={onClear}
          aria-label={intl.formatMessage({
            id: 'admin.feedback.bulkActions.clearSelection',
            defaultMessage: 'Clear selection',
          })}
          className="flex size-7 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <XMarkIcon className="size-4" />
        </button>
        <span className="px-1.5 text-xs font-semibold whitespace-nowrap">
          <FormattedMessage
            id="admin.feedback.bulkActions.selected"
            defaultMessage={'{count} selected'}
            values={{ count }}
          />
        </span>
        {tooMany && (
          <span className="px-1.5 text-xs whitespace-nowrap text-muted-foreground">
            {STATUS_CHANGE_TOO_MANY}
          </span>
        )}
        <span className="mx-1 h-5 w-px bg-border" />

        {/* Set status on every selected post */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              disabled={busy}
              className={triggerClass}
              onPointerEnter={onStatusIntent}
              onFocus={onStatusIntent}
            >
              <FormattedMessage id="admin.feedback.bulkActions.status" defaultMessage="Status" />
              <ChevronUpIcon className="size-3" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="center" side="top" className="max-h-72 overflow-y-auto">
            <DropdownMenuLabel className="text-muted-foreground">
              <FormattedMessage
                id="admin.feedback.bulkActions.setStatus"
                defaultMessage="Set status"
              />
            </DropdownMenuLabel>
            {statuses.map((s) => (
              <DropdownMenuItem
                key={s.id}
                onClick={() => onChangeStatus(s.id)}
                className="flex items-center gap-2"
              >
                <span
                  className="inline-block size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: s.color }}
                />
                <span className="truncate">{s.name}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  )
}
