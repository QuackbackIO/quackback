/**
 * Possible-duplicates warning on a portal person's profile.
 *
 * Flags other principals that share an address or carry a near-identical
 * display name, and gives the admin the merge entry point: a lead match can
 * be folded into the profile being viewed (merge direction is strictly
 * lead → user, enforced server-side); an identified-user match can only be
 * inspected — user→user merge does not exist. The component renders nothing
 * when there are no matches, so profiles without duplicates look unchanged.
 */
import { useIntl, FormattedMessage, type MessageDescriptor } from 'react-intl'
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ArrowPathIcon, ExclamationTriangleIcon } from '@heroicons/react/24/solid'
import { toast } from 'sonner'
import { Avatar } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { listDuplicateUsersFn, type DuplicatePrincipalMatch } from '@/lib/server/functions/admin'
import { useMergeLeadIntoUser } from '@/lib/client/mutations'
import type { PrincipalId } from '@quackback/ids'
import { toastError } from '@/lib/client/error-notice'

interface DuplicateUsersWarningProps {
  /** The profile being viewed (the merge target for lead matches). */
  principalId: PrincipalId
  currentName: string | null
  /** people.manage gate — without it the warning is read-only. */
  canManage: boolean
}

const REASON_LABEL: Record<DuplicatePrincipalMatch['reasons'][number], MessageDescriptor> = {
  email: { id: 'admin.people.duplicates.sameEmail', defaultMessage: 'Same email' },
  name: { id: 'admin.people.duplicates.similarName', defaultMessage: 'Similar name' },
}

export function DuplicateUsersWarning({
  principalId,
  currentName,
  canManage,
}: DuplicateUsersWarningProps) {
  const intl = useIntl()
  const queryClient = useQueryClient()
  const [mergeTarget, setMergeTarget] = useState<DuplicatePrincipalMatch | null>(null)
  const mergeLead = useMergeLeadIntoUser()

  const duplicates = useQuery({
    queryKey: ['admin', 'user-duplicates', principalId],
    queryFn: () => listDuplicateUsersFn({ data: { principalId } }),
  })

  const matches = duplicates.data ?? []
  if (matches.length === 0) return null

  const confirmMerge = () => {
    if (!mergeTarget) return
    mergeLead.mutate(
      { principalId: mergeTarget.principalId, targetPrincipalId: principalId },
      {
        onSuccess: () => {
          toast.success(
            currentName
              ? intl.formatMessage(
                  {
                    id: 'admin.people.duplicates.mergedNamed',
                    defaultMessage: 'Merged {lead} into {user}',
                  },
                  { lead: mergeTarget.name, user: currentName }
                )
              : intl.formatMessage(
                  {
                    id: 'admin.people.duplicates.merged',
                    defaultMessage: 'Merged {lead} into this user',
                  },
                  { lead: mergeTarget.name }
                )
          )
          setMergeTarget(null)
          void queryClient.invalidateQueries({ queryKey: ['admin', 'user-duplicates'] })
        },
        onError: (error) => {
          toastError(
            error,
            intl.formatMessage({
              id: 'admin.people.duplicates.mergeFailed',
              defaultMessage: 'Failed to merge',
            })
          )
        },
      }
    )
  }

  return (
    <div className="rounded-lg border border-warning/40 bg-warning/10 p-3">
      <div className="flex items-center gap-2">
        <ExclamationTriangleIcon className="h-4 w-4 shrink-0 text-warning" />
        <h3 className="text-sm font-medium text-warning">
          <FormattedMessage
            id="admin.people.duplicates.title"
            defaultMessage={'{count, plural, one {Possible duplicate} other {Possible duplicates}}'}
            values={{ count: matches.length }}
          />
        </h3>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        <FormattedMessage
          id="admin.people.duplicates.description"
          defaultMessage={
            '{count, plural, one {Another profile may be the same person.} other {# other profiles may be the same person.}}'
          }
          values={{ count: matches.length }}
        />
      </p>
      <div className="mt-2.5 space-y-1.5">
        {matches.map((match) => (
          <div
            key={match.principalId}
            className="flex items-center gap-2.5 rounded-md border border-border/50 bg-background/60 px-2.5 py-2"
          >
            <Avatar src={match.avatarUrl} name={match.name} className="h-7 w-7" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm text-foreground" dir="auto">
                {match.name}
              </span>
              <span className="block truncate text-xs text-muted-foreground" dir="auto">
                {match.email ??
                  intl.formatMessage({
                    id: 'admin.people.duplicates.noEmail',
                    defaultMessage: 'No email',
                  })}
              </span>
            </span>
            <span className="flex shrink-0 items-center gap-1">
              {match.isLead && (
                <Badge size="sm" variant="secondary">
                  <FormattedMessage id="admin.people.duplicates.lead" defaultMessage="Lead" />
                </Badge>
              )}
              {match.reasons.map((reason) => (
                <Badge
                  key={reason}
                  size="sm"
                  variant="outline"
                  className="border-warning/40 text-warning"
                >
                  {intl.formatMessage(REASON_LABEL[reason])}
                </Badge>
              ))}
            </span>
            {match.isLead && canManage ? (
              <Button
                size="sm"
                variant="outline"
                className="shrink-0"
                onClick={() => setMergeTarget(match)}
              >
                <FormattedMessage
                  id="admin.people.duplicates.mergeEllipsis"
                  defaultMessage="Merge…"
                />
              </Button>
            ) : (
              <Button size="sm" variant="ghost" className="shrink-0" asChild>
                <Link to="/admin/users" search={{ selected: match.principalId }}>
                  <FormattedMessage id="admin.people.duplicates.view" defaultMessage="View" />
                </Link>
              </Button>
            )}
          </div>
        ))}
      </div>
      <ConfirmDialog
        open={mergeTarget !== null}
        onOpenChange={(open) => {
          if (!open) setMergeTarget(null)
        }}
        title={
          currentName
            ? intl.formatMessage(
                {
                  id: 'admin.people.duplicates.confirmNamed',
                  defaultMessage: 'Merge {lead} into {user}?',
                },
                { lead: mergeTarget?.name ?? '', user: currentName }
              )
            : intl.formatMessage(
                {
                  id: 'admin.people.duplicates.confirm',
                  defaultMessage: 'Merge {lead} into this user?',
                },
                { lead: mergeTarget?.name ?? '' }
              )
        }
        description={intl.formatMessage({
          id: 'admin.people.duplicates.confirmDescription',
          defaultMessage:
            "The lead's conversations, posts, comments and votes move to this user, and the lead disappears from the directory. This cannot be undone.",
        })}
        confirmLabel={intl.formatMessage({
          id: 'admin.people.duplicates.merge',
          defaultMessage: 'Merge',
        })}
        isPending={mergeLead.isPending}
        onConfirm={confirmMerge}
      />
      {mergeLead.isPending && (
        <ArrowPathIcon className="mt-2 h-3.5 w-3.5 animate-spin text-muted-foreground" />
      )}
    </div>
  )
}
