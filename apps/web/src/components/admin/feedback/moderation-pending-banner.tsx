import { FormattedMessage } from 'react-intl'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { ShieldCheckIcon } from '@heroicons/react/24/solid'
import { ArrowRightIcon } from '@heroicons/react/24/outline'
import { adminQueries } from '@/lib/client/queries/admin'
import { usePermission } from '@/lib/client/hooks/use-permission'
import { PERMISSIONS } from '@/lib/shared/permissions'

export function ModerationPendingBanner() {
  // The count is served only to a viewer who may review (post.approve).
  const { data } = useQuery({
    ...adminQueries.moderationStatus(),
    enabled: usePermission(PERMISSIONS.POST_APPROVE),
  })
  const pendingCount = data?.pendingCount ?? 0
  if (pendingCount <= 0) return null

  return (
    <div className="max-w-5xl w-full px-3 pt-3">
      <div className="flex items-center gap-3 rounded-lg border border-border/60 bg-card px-4 py-2.5 text-sm">
        <ShieldCheckIcon className="h-4 w-4 text-primary shrink-0" />
        <span className="text-foreground">
          <FormattedMessage
            id="admin.feedback.moderationBanner.pending"
            defaultMessage={
              '{count, plural, one {# item is} other {# items are}} pending moderation'
            }
            values={{ count: pendingCount }}
          />
        </span>
        <Link
          to="/admin/feedback/moderation"
          className="ms-auto inline-flex items-center gap-1 text-primary hover:underline font-medium"
        >
          <FormattedMessage id="admin.feedback.moderationBanner.review" defaultMessage="Review" />
          <ArrowRightIcon className="rtl:-scale-x-100 h-3.5 w-3.5" />
        </Link>
      </div>
    </div>
  )
}
