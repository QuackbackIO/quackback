'use client'

import { useIntl } from 'react-intl'
import { Suspense, useCallback, useState } from 'react'
import { useSuspenseQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { ModalHeader } from '@/components/shared/modal-header'
import { UrlModalShell } from '@/components/shared/url-modal-shell'
import { useUrlModal } from '@/lib/client/hooks/use-url-modal'
import { adminQueries } from '@/lib/client/queries/admin'
import { VoteButton } from '@/components/public/vote-button'
import { PostContentSection } from '@/components/public/post-detail/post-content-section'
import {
  MetadataSidebar,
  MetadataSidebarSkeleton,
} from '@/components/public/post-detail/metadata-sidebar'
import {
  CommentsSection,
  CommentsSectionSkeleton,
} from '@/components/public/post-detail/comments-section'
import { PinnedCommentSection } from '@/components/public/post-detail/official-response-section'
import {
  useUpdatePostTags,
  usePinComment,
  useUnpinComment,
  useSetPostEta,
} from '@/lib/client/mutations'
import { type PostId, type PostStatusId, type PostTagId } from '@quackback/ids'
import type { PostDetails, CurrentUser } from '@/lib/shared/types'
import type { PublicPostDetailView } from '@/lib/client/queries/portal-detail'
import { toPortalComments } from '@/components/admin/feedback/detail/post-utils'
import {
  ChangeStatusDialog,
  preloadChangeStatusDialog,
} from '@/components/admin/feedback/change-status-dialog'

interface RoadmapModalProps {
  postId: string | undefined
  currentUser: CurrentUser
}

interface RoadmapModalContentProps {
  postId: PostId
  currentUser: CurrentUser
  onClose: () => void
}

/** Convert admin PostDetails to portal-compatible view */
function toPortalPostView(post: PostDetails): PublicPostDetailView {
  return {
    id: post.id,
    title: post.title,
    content: post.content,
    contentJson: post.contentJson ?? { type: 'doc' },
    statusId: post.statusId,
    eta: post.eta ?? null,
    voteCount: post.voteCount,
    authorName: post.authorName,
    principalId: post.principalId as `principal_${string}` | null,
    authorAvatarUrl: (post.principalId && post.avatarUrls?.[post.principalId]) || null,
    createdAt: post.createdAt,
    board: post.board,
    tags: post.tags,
    comments: toPortalComments(post),
    pinnedComment: post.pinnedComment,
    pinnedCommentId: post.pinnedCommentId,
  }
}

function RoadmapModalContent({ postId, currentUser, onClose }: RoadmapModalContentProps) {
  const intl = useIntl()
  // Queries
  const postQuery = useSuspenseQuery(adminQueries.postDetail(postId))
  const { data: tags = [] } = useQuery(adminQueries.tags())
  const { data: statuses = [] } = useQuery(adminQueries.statuses())
  // The teammate's own follow bell.
  const queryClient = useQueryClient()
  const { data: subscription } = useQuery(adminQueries.postSubscription(postId))
  const refreshSubscription = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: adminQueries.postSubscription(postId).queryKey })
  }, [queryClient, postId])

  const post = postQuery.data as PostDetails
  // A read-only board takes no comments, team notes included.
  const boardReadOnly = !!(post as { boardReadOnly?: boolean }).boardReadOnly

  // UI state
  const [isUpdating, setIsUpdating] = useState(false)
  const [statusChange, setStatusChange] = useState<{
    open: boolean
    statusId: PostStatusId | null
  }>({ open: false, statusId: null })

  // Mutations
  const updateTags = useUpdatePostTags()
  const updateEta = useSetPostEta()
  const pinComment = usePinComment({ postId: post.id as PostId })
  const unpinComment = useUnpinComment({ postId: post.id as PostId })

  // Handlers
  // A status pick opens the Change status dialog; the dialog makes the change.
  // Picking the status the post already has changes nothing.
  const handleStatusChange = async (statusId: PostStatusId) => {
    if (statusId === post.statusId) return
    setStatusChange({ open: true, statusId })
  }

  const handleTagsChange = async (tagIds: PostTagId[]) => {
    setIsUpdating(true)
    try {
      await updateTags.mutateAsync({ postId: post.id as PostId, tagIds, allTags: tags })
    } finally {
      setIsUpdating(false)
    }
  }

  // Convert post to portal-compatible view
  const portalPost = toPortalPostView(post)
  const currentStatus = statuses.find((s) => s.id === post.statusId)

  return (
    <div className="flex flex-col h-full bg-background">
      {/* Header */}
      <ModalHeader
        section={intl.formatMessage({
          id: 'admin.roadmap.modal.section',
          defaultMessage: 'Roadmap',
        })}
        title={post.title}
        onClose={onClose}
        viewUrl={`/b/${post.board.slug}/posts/${post.id}`}
      />

      {/* Main content */}
      <div className="flex-1 overflow-y-auto">
        {/* Post content layout */}
        <div className="flex">
          {/* Vote sidebar */}
          <div className="flex flex-col items-center justify-start py-6 px-4 border-e !border-e-[rgba(0,0,0,0.05)] dark:!border-e-[rgba(255,255,255,0.06)] bg-muted/10">
            <VoteButton postId={postId} voteCount={post.voteCount} />
          </div>

          {/* Main content */}
          <PostContentSection
            post={portalPost}
            currentStatus={currentStatus}
            authorAvatarUrl={(post.principalId && post.avatarUrls?.[post.principalId]) || null}
          />

          {/* Metadata sidebar */}
          <Suspense fallback={<MetadataSidebarSkeleton />}>
            <MetadataSidebar
              postId={postId}
              voteCount={post.voteCount}
              status={currentStatus}
              board={post.board}
              authorName={post.authorName}
              authorAvatarUrl={(post.principalId && post.avatarUrls?.[post.principalId]) || null}
              authorPrincipalId={post.principalId}
              createdAt={new Date(post.createdAt)}
              tags={post.tags}
              eta={post.eta ?? null}
              canEdit
              allStatuses={statuses}
              allTags={tags}
              onStatusChange={handleStatusChange}
              onStatusPickerOpen={preloadChangeStatusDialog}
              onEtaChange={(eta) => updateEta.mutateAsync({ postId, eta }).then(() => undefined)}
              onTagsChange={handleTagsChange}
              isUpdating={isUpdating || updateEta.isPending}
              hideSubscribe
              teamSubscribe={{ status: subscription, onChange: refreshSubscription }}
              hideVote
            />
          </Suspense>
        </div>

        {/* Pinned comment section */}
        {post.pinnedComment && (
          <PinnedCommentSection
            comment={post.pinnedComment}
            workspaceName={intl.formatMessage({
              id: 'admin.roadmap.modal.team',
              defaultMessage: 'Team',
            })}
            comments={portalPost.comments}
          />
        )}

        {/* Comments section */}
        <div className="bg-muted/20 border-t border-border/30">
          <Suspense fallback={<CommentsSectionSkeleton />}>
            <CommentsSection
              postId={postId}
              comments={portalPost.comments}
              pinnedCommentId={post.pinnedCommentId}
              canPinComments
              onPinComment={(commentId) => pinComment.mutate(commentId)}
              onUnpinComment={() => unpinComment.mutate()}
              isPinPending={pinComment.isPending || unpinComment.isPending}
              adminUser={{ name: currentUser.name, email: currentUser.email }}
              boardReadOnly={boardReadOnly}
            />
          </Suspense>
        </div>
      </div>

      {statusChange.statusId && (
        <ChangeStatusDialog
          open={statusChange.open}
          onOpenChange={(open) => setStatusChange((s) => ({ ...s, open }))}
          posts={[{ id: post.id as PostId, title: post.title, statusId: post.statusId }]}
          statusId={statusChange.statusId}
          statuses={statuses}
        />
      )}
    </div>
  )
}

export function RoadmapModal({ postId: urlPostId, currentUser }: RoadmapModalProps) {
  const intl = useIntl()
  const { open, validatedId, close } = useUrlModal<PostId>({
    urlId: urlPostId,
    idPrefix: 'post',
    searchParam: 'post',
  })

  return (
    <UrlModalShell
      open={open}
      onOpenChange={(o) => !o && close()}
      srTitle={intl.formatMessage({
        id: 'admin.roadmap.modal.viewPost',
        defaultMessage: 'View post',
      })}
      hasValidId={!!validatedId}
    >
      {validatedId && (
        <RoadmapModalContent postId={validatedId} currentUser={currentUser} onClose={close} />
      )}
    </UrlModalShell>
  )
}
