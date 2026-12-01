/**
 * The comment form's "Notify N followers" box, shown once a teammate picks a
 * status: the comment and the new status reach followers as one email and one
 * notice, or, unticked, nobody is told. Loaded only when a status is picked,
 * so the post page carries none of it (nor the count's server function).
 */
import { useId } from 'react'
import { useIntl } from 'react-intl'
import { useQuery } from '@tanstack/react-query'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import type { PostId } from '@quackback/ids'

export function CommentFormNotify({
  postId,
  checked,
  onCheckedChange,
}: {
  postId: PostId
  checked: boolean
  onCheckedChange: (checked: boolean) => void
}) {
  const intl = useIntl()
  const id = useId()
  // How many people the status email would reach, read again on every pick.
  const followers = useQuery({
    queryKey: ['portal', 'status-email-followers', postId],
    queryFn: async () => {
      const { statusEmailFollowerSummaryFn } = await import('@/lib/server/functions/posts')
      return statusEmailFollowerSummaryFn({ data: { postIds: [postId] } })
    },
    staleTime: 0,
    retry: false,
  })
  const count = followers.data?.people ?? null
  if (count === 0) return null

  return (
    <div className="inline-flex items-center gap-1.5">
      <Checkbox
        id={id}
        checked={checked}
        onCheckedChange={(next) => onCheckedChange(next === true)}
        className="size-3.5 focus-visible:border-muted-foreground focus-visible:ring-muted-foreground/30"
      />
      <Label htmlFor={id} className="text-xs font-normal text-muted-foreground">
        {count === null
          ? intl.formatMessage({
              id: 'portal.commentForm.notifyFollowersUnknown',
              defaultMessage: 'Notify followers',
            })
          : intl.formatMessage(
              {
                id: 'portal.commentForm.notifyFollowers',
                defaultMessage: 'Notify {count, plural, one {# follower} other {# followers}}',
              },
              { count }
            )}
      </Label>
    </div>
  )
}
