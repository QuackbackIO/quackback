import { FormattedMessage, useIntl, type MessageDescriptor } from 'react-intl'
import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowTopRightOnSquareIcon } from '@heroicons/react/24/outline'
import { XMarkIcon } from '@heroicons/react/16/solid'
import { BellIcon, BellSlashIcon } from '@heroicons/react/24/solid'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Avatar } from '@/components/ui/avatar'
import { TimeAgo } from '@/components/ui/time-ago'
import { Skeleton } from '@/components/ui/skeleton'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from '@/components/ui/dropdown-menu'
import {
  SOURCE_TYPE_LABELS,
  SourceTypeIcon,
  sourceTypeLabel,
} from '@/components/admin/feedback/source-type-icon'
import { adminQueries } from '@/lib/client/queries/admin'
import type { VotersQuerySource } from '@/components/admin/feedback/voters-avatar-stack'
import { fetchPostVotersFn } from '@/lib/server/functions/posts'
import { useUpdateVoterSubscription } from '@/lib/client/mutations/admin-subscriptions'
import { useRemoveVote } from '@/lib/client/mutations/posts'
import type { PostId, PrincipalId } from '@quackback/ids'
import type { SubscriptionLevel } from '@/lib/shared/types'

interface VotersModalProps {
  postId: PostId
  voteCount: number
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Additional post IDs whose voters should be merged (e.g. for merge preview) */
  additionalPostIds?: PostId[]
  /** Hide subscription controls (e.g. for readonly previews) */
  readonly?: boolean
  /**
   * Where the voters list is read from. Defaults to the admin (post.view_private)
   * query; the portal passes its post.vote_on_behalf-gated source.
   */
  votersQuery?: VotersQuerySource
  /**
   * Extra invalidation to run after a remove-vote or subscription change lands,
   * so a source other than the admin cache (which the mutations already
   * refresh) can refetch — e.g. the portal voters query + portal detail.
   */
  onVotersInvalidate?: () => void
}

const SUBSCRIPTION_LABELS: Record<SubscriptionLevel, MessageDescriptor> = {
  all: { id: 'admin.feedback.voters.subscription.all', defaultMessage: 'All activity' },
  status_only: {
    id: 'admin.feedback.voters.subscription.statusOnly',
    defaultMessage: 'Status only',
  },
  none: { id: 'admin.feedback.voters.subscription.none', defaultMessage: 'Not subscribed' },
}

export function VotersModal({
  postId,
  voteCount,
  open,
  onOpenChange,
  additionalPostIds = [],
  readonly = false,
  votersQuery,
  onVotersInvalidate,
}: VotersModalProps) {
  const intl = useIntl()
  const { data: primaryVoters, isLoading: primaryLoading } = useQuery({
    ...(votersQuery ?? adminQueries.postVoters(postId)),
    enabled: open,
  })

  const { data: additionalVoters, isLoading: additionalLoading } = useQuery({
    queryKey: ['inbox', 'voters', 'merged', ...additionalPostIds],
    queryFn: async () => {
      const results = await Promise.all(
        additionalPostIds.map((id) => fetchPostVotersFn({ data: { id } }))
      )
      return results.flat()
    },
    enabled: open && additionalPostIds.length > 0,
  })

  const isLoading = primaryLoading || additionalLoading

  // Merge and deduplicate voters by principalId
  const voters = useMemo(() => {
    if (!primaryVoters) return undefined
    if (additionalPostIds.length === 0) return primaryVoters
    const all = [...primaryVoters, ...(additionalVoters ?? [])]
    const seen = new Set<string>()
    return all.filter((v) => {
      if (seen.has(v.principalId)) return false
      seen.add(v.principalId)
      return true
    })
  }, [primaryVoters, additionalVoters, additionalPostIds.length])

  const updateSubscription = useUpdateVoterSubscription(postId)
  const removeVote = useRemoveVote(postId)

  const summary = useMemo(() => {
    if (!voters) return null
    const total = voters.length
    const statusCount = voters.filter(
      (v) => v.subscriptionLevel === 'all' || v.subscriptionLevel === 'status_only'
    ).length
    const commentCount = voters.filter((v) => v.subscriptionLevel === 'all').length
    return { total, statusCount, commentCount }
  }, [voters])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            <FormattedMessage
              id="admin.feedback.voters.title"
              defaultMessage={'Voters ({count})'}
              values={{ count: voteCount }}
            />
          </DialogTitle>
        </DialogHeader>
        <div className="max-h-[400px] overflow-y-auto -mx-6 px-6">
          {isLoading ? (
            <div className="space-y-4">
              {Array.from({ length: 3 }).map((_, i) => (
                <div key={i} className="flex items-center gap-3">
                  <Skeleton className="h-8 w-8 rounded-full" />
                  <div className="space-y-1.5">
                    <Skeleton className="h-4 w-32" />
                    <Skeleton className="h-3 w-24" />
                  </div>
                </div>
              ))}
            </div>
          ) : voters && voters.length > 0 ? (
            <div className="space-y-3">
              {voters.map((voter) => {
                const isAnonymous = voter.isAnonymous || (!voter.email && !voter.displayName)
                return (
                  <div key={voter.principalId} className="group flex items-center gap-3">
                    <Avatar
                      src={voter.avatarUrl}
                      name={voter.displayName}
                      className="h-8 w-8 text-xs"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-foreground truncate">
                        {voter.displayName ||
                          voter.email ||
                          intl.formatMessage({
                            id: 'admin.feedback.voters.anonymous',
                            defaultMessage: 'Anonymous',
                          })}
                      </p>
                      <VoterSourceLine voter={voter} />
                    </div>
                    {readonly ? null : (
                      <div className="flex items-center gap-1.5">
                        {additionalPostIds.length === 0 && (
                          <button
                            className="hidden group-hover:flex items-center justify-center h-5 w-5 rounded text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors"
                            onClick={() =>
                              removeVote.mutate(voter.principalId as PrincipalId, {
                                onSuccess: () => onVotersInvalidate?.(),
                              })
                            }
                            disabled={
                              removeVote.isPending && removeVote.variables === voter.principalId
                            }
                            aria-label={intl.formatMessage({
                              id: 'admin.feedback.voters.removeVote',
                              defaultMessage: 'Remove vote',
                            })}
                          >
                            <XMarkIcon className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {isAnonymous ? (
                          <span className="text-xs text-muted-foreground">-</span>
                        ) : (
                          <SubscriptionBadge
                            level={voter.subscriptionLevel}
                            onChangeLevel={(level) =>
                              updateSubscription.mutate(
                                {
                                  principalId: voter.principalId as PrincipalId,
                                  level,
                                },
                                { onSuccess: () => onVotersInvalidate?.() }
                              )
                            }
                          />
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground text-center py-4">
              <FormattedMessage
                id="admin.feedback.voters.noVotersYet"
                defaultMessage="No voters yet"
              />
            </p>
          )}
        </div>
        {summary && summary.total > 0 && (
          <div className="border-t pt-3 -mx-6 px-6 text-xs text-muted-foreground">
            <FormattedMessage
              id="admin.feedback.voters.summary"
              defaultMessage={
                '{notified} of {total} voters notified on status change · {comments} on comments'
              }
              values={{
                notified: summary.statusCount,
                total: summary.total,
                comments: summary.commentCount,
              }}
            />
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

function SubscriptionBadge({
  level,
  onChangeLevel,
}: {
  level: SubscriptionLevel
  onChangeLevel: (level: SubscriptionLevel) => void
}) {
  const intl = useIntl()
  const config = {
    all: {
      icon: BellIcon,
      className: 'text-success bg-success/10 dark:bg-success/15',
    },
    status_only: {
      icon: BellIcon,
      className: 'text-foreground bg-muted',
    },
    none: {
      icon: BellSlashIcon,
      className: 'text-muted-foreground bg-muted',
    },
  }[level]

  const Icon = config.icon

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium shrink-0 cursor-pointer transition-opacity hover:opacity-80 ${config.className}`}
        >
          <Icon className="h-3 w-3" />
          <span>{intl.formatMessage(SUBSCRIPTION_LABELS[level])}</span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup
          value={level}
          onValueChange={(v) => onChangeLevel(v as SubscriptionLevel)}
        >
          {(
            Object.entries(SUBSCRIPTION_LABELS) as Array<[SubscriptionLevel, MessageDescriptor]>
          ).map(([value, label]) => (
            <DropdownMenuRadioItem key={value} value={value}>
              {intl.formatMessage(label)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function VoterSourceLine({
  voter,
}: {
  voter: {
    sourceType: string | null
    sourceExternalUrl: string | null
    addedByName: string | null
    createdAt: string
  }
}) {
  const intl = useIntl()
  const time = <TimeAgo date={voter.createdAt} />
  const separator = <span aria-hidden> · </span>

  // Proxy votes: "{time} · Added by {admin}"
  if (voter.sourceType === 'proxy') {
    const label = voter.addedByName
      ? intl.formatMessage(
          { id: 'admin.feedback.voters.addedBy', defaultMessage: 'Added by {name}' },
          { name: voter.addedByName }
        )
      : intl.formatMessage({
          id: 'admin.feedback.voters.addedManually',
          defaultMessage: 'Added manually',
        })
    return (
      <p className="text-xs text-muted-foreground">
        {time}
        {separator}
        {label}
      </p>
    )
  }

  // Integration votes with link: "{time} · via Slack ↗"
  if (voter.sourceType && voter.sourceExternalUrl) {
    const platformName = SOURCE_TYPE_LABELS[voter.sourceType]
      ? sourceTypeLabel(voter.sourceType, intl)
      : capitalize(voter.sourceType)
    return (
      <p className="text-xs text-muted-foreground">
        {time}
        {separator}
        <a
          href={voter.sourceExternalUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 hover:text-foreground transition-colors"
        >
          <SourceTypeIcon sourceType={voter.sourceType} size="xs" />
          <span>
            <FormattedMessage
              id="admin.feedback.voters.via"
              defaultMessage={'via {source}'}
              values={{ source: platformName }}
            />
          </span>
          <ArrowTopRightOnSquareIcon className="h-3 w-3" />
        </a>
      </p>
    )
  }

  // Integration votes without link: "{time} · via Zendesk"
  if (voter.sourceType) {
    const platformName = SOURCE_TYPE_LABELS[voter.sourceType]
      ? sourceTypeLabel(voter.sourceType, intl)
      : capitalize(voter.sourceType)
    return (
      <p className="inline-flex items-center gap-1 text-xs text-muted-foreground">
        {time}
        {separator}
        <SourceTypeIcon sourceType={voter.sourceType} size="xs" />
        <span>
          <FormattedMessage
            id="admin.feedback.voters.via"
            defaultMessage={'via {source}'}
            values={{ source: platformName }}
          />
        </span>
      </p>
    )
  }

  // Direct votes: just "{time}"
  return <TimeAgo date={voter.createdAt} className="text-xs text-muted-foreground" />
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1)
}
