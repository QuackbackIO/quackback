'use client'

import { useIntl, FormattedMessage } from 'react-intl'
import {
  Suspense,
  memo,
  useLayoutEffect,
  useRef,
  useState,
  useCallback,
  useMemo,
  useSyncExternalStore,
} from 'react'
import { useKeyboardSubmit } from '@/lib/client/hooks/use-keyboard-submit'
import { CustomerContextPanel } from '@/components/admin/feedback/customer-context-panel'
import { ModalFooter } from '@/components/shared/modal-footer'
import { useSuspenseQuery, useQuery, useQueryClient, useMutation } from '@tanstack/react-query'
import type { JSONContent } from '@tiptap/react'
import { ChevronLeftIcon, ChevronRightIcon } from '@heroicons/react/24/solid'
import { toast } from 'sonner'
import { ScrollArea } from '@/components/ui/scroll-area'
import { ModalHeader } from '@/components/shared/modal-header'
import { Button } from '@/components/ui/button'
import { RichTextEditor, type EditorDocument } from '@/components/ui/rich-text-editor'
import { usePostMediaUpload, usePortalMediaUpload } from '@/lib/client/hooks/use-image-upload'
import { adminQueries } from '@/lib/client/queries/admin'
import { postOwnerQueries } from '@/lib/client/queries/post-owner'
import { mergeSuggestionQueries } from '@/lib/client/queries/signals'
import { usePermission } from '@/lib/client/hooks/use-permission'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { inboxKeys } from '@/lib/client/hooks/use-inbox-query'
import {
  MetadataSidebar,
  MetadataSidebarSkeleton,
  ManagePostActions,
} from '@/components/public/post-detail/metadata-sidebar'
import {
  CommentsSection,
  CommentsSectionSkeleton,
} from '@/components/public/post-detail/comments-section'
import {
  MergeActions,
  MergeInfoBanner,
  MergeOthersDialog,
} from '@/components/admin/feedback/merge-section'
import { AiSummaryCard } from '@/components/admin/feedback/ai-summary-card'
import { SimilarPostsCard } from '@/components/admin/feedback/similar-posts-card'
import { PostActivityTimeline } from '@/components/admin/feedback/detail/post-activity-timeline'
import { useNavigationContext } from '@/components/admin/feedback/detail/use-navigation-context'
import { PostSubscribers } from '@/components/admin/feedback/post-subscribers'
import {
  ChangeStatusDialog,
  preloadChangeStatusDialog,
} from '@/components/admin/feedback/change-status-dialog'
import {
  useUpdatePost,
  useUpdatePostTags,
  usePinComment,
  useUnpinComment,
  useToggleCommentsLock,
  useDeletePost,
  useRestorePost,
  useChangePostBoard,
  useUpdatePostOwner,
} from '@/lib/client/mutations'
import {
  DeletePostDialog,
  type CascadeChoice,
} from '@/components/public/post-detail/delete-post-dialog'
import { PostLinkedItems } from './post-linked-items'
import { usePostExternalLinks } from '@/lib/client/hooks/use-post-external-links-query'
import { usePostDetailKeyboard } from '@/lib/client/hooks/use-post-detail-keyboard'
import { retryPostIntegrationSyncFn, setPostEtaFn } from '@/lib/server/functions/posts'
import {
  type PostId,
  type PostStatusId,
  type PostTagId,
  type PostCommentId,
  type BoardId,
  type PrincipalId,
} from '@quackback/ids'
import { useDeleteComment, useRestoreComment } from '@/lib/client/mutations/portal-comments'
import { useLoadMoreAdminComments } from '@/lib/client/mutations/load-more-comments'
import { InlineModerationActions } from '@/components/shared/inline-moderation-actions'
import { useApprovePost, useRejectPost } from '@/lib/client/mutations/moderation'
import type { PostDetails, CurrentUser } from '@/lib/shared/types'
import {
  toPortalComments,
  getInitialContentJson,
} from '@/components/admin/feedback/detail/post-utils'
import { toastError } from '@/lib/client/error-notice'
import {
  AttachFilesButton,
  AttachFilesField,
  LazyAgentOwnerAttachmentsField,
  useAttachFiles,
} from '@/components/ui/lazy-rich-text-editor'
import { attachmentRefusalCodeOf } from '@/lib/shared/files/attachment-refusal'

interface PostModalContentProps {
  postId: PostId
  currentUser: CurrentUser
  onNavigateToPost: (postId: string) => void
  onClose: () => void
}

// Read the current breakpoint on the opening render. Deferring this until
// an effect would render the entire editor and comments a second time.
const sidebarQuery = '(min-width: 1024px)'
function subscribeToSidebar(refresh: () => void) {
  const media = window.matchMedia(sidebarQuery)
  media.addEventListener('change', refresh)
  return () => media.removeEventListener('change', refresh)
}

/**
 * Memoized, and every prop is stable while the post stays open, so the
 * content (two rich-text editors, the sidebar, the comment thread) renders
 * only for its own state, not for each navigation around it.
 */
export const PostModalContent = memo(function PostModalContent({
  postId,
  currentUser,
  onNavigateToPost,
  onClose,
}: PostModalContentProps) {
  const intl = useIntl()
  const queryClient = useQueryClient()

  // Queries
  const postQuery = useSuspenseQuery(adminQueries.postDetail(postId, { withPanels: true }))
  const { data: tags = [] } = useQuery(adminQueries.tags())
  const { data: statuses = [] } = useQuery(adminQueries.statuses())
  const { data: boards = [] } = useQuery(adminQueries.boards())

  // Owner (assignee) control — gated on post.set_owner. The roster is fetched
  // via the same post.set_owner-gated fn the portal uses; the current owner is
  // resolved from it against the post's ownerPrincipalId (already in payload).
  const canSetOwner = usePermission(PERMISSIONS.POST_SET_OWNER)
  const canViewSubscribers = usePermission(PERMISSIONS.POST_VIEW_PRIVATE)
  const canManageSubscribers = usePermission(PERMISSIONS.POST_VOTE_ON_BEHALF)
  const canSearchPeople = usePermission(PERMISSIONS.PEOPLE_VIEW)
  // The teammate's own follow bell: its status comes with the post (a panel).
  const { data: subscription } = useQuery(adminQueries.postSubscription(postId))
  const refreshSubscription = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: adminQueries.postSubscription(postId).queryKey })
    void queryClient.invalidateQueries({ queryKey: adminQueries.postSubscribers(postId).queryKey })
  }, [queryClient, postId])
  const canModerate = usePermission(PERMISSIONS.POST_APPROVE)
  const canManageIntegrations = usePermission(PERMISSIONS.INTEGRATION_MANAGE)
  const approvePost = useApprovePost(postId)
  const rejectPost = useRejectPost(postId)
  const { data: ownerCandidates } = useQuery({
    ...postOwnerQueries.candidates(),
    enabled: canSetOwner,
  })

  const post = postQuery.data as PostDetails
  // A read-only board takes no comments, team notes included.
  const boardReadOnly = !!(post as { boardReadOnly?: boolean }).boardReadOnly

  // "Show more comments" — appends the next keyset page into the same
  // ['inbox','detail',postId] cache the admin comment mutations patch.
  const {
    loadMore: loadMoreComments,
    isLoading: isLoadingMoreComments,
    hasMore: hasMoreComments,
  } = useLoadMoreAdminComments(postId, inboxKeys.detail(postId))

  // Image upload
  const { upload: uploadMedia } = usePostMediaUpload()
  const { upload: uploadCommentMedia } = usePortalMediaUpload()

  // Form state - always in edit mode
  const [title, setTitle] = useState(post.title)
  const [contentJson, setContentJson] = useState<JSONContent | null>(getInitialContentJson(post))
  const [contentMarkdown, setContentMarkdown] = useState(post.content ?? '')
  // The post's files, edited with the words: loaded for a post that has files,
  // or once one is picked.
  const attach = useAttachFiles(post.attachments)
  const [mediaPending, setMediaPending] = useState(false)

  // UI state
  const [isUpdating, setIsUpdating] = useState(false)
  const [statusChange, setStatusChange] = useState<{
    open: boolean
    statusId: PostStatusId | null
  }>({ open: false, statusId: null })
  const [showMergeDialog, setShowMergeDialog] = useState(false)
  const [showMergeOthersDialog, setShowMergeOthersDialog] = useState(false)
  const [showDeleteDialog, setShowDeleteDialog] = useState(false)
  const [activeTab, setActiveTab] = useState<'comments' | 'activity'>('comments')

  // Reset the form when the post changes (prev/next navigation, or a refetch
  // bringing a new title or body). Adjusted during render rather than in an
  // effect, which rendered the whole modal a second time on every open.
  const [formSource, setFormSource] = useState({
    id: post.id,
    title: post.title,
    contentJson: post.contentJson,
  })
  if (
    formSource.id !== post.id ||
    formSource.title !== post.title ||
    formSource.contentJson !== post.contentJson
  ) {
    if (formSource.id !== post.id) attach.reset()
    setFormSource({ id: post.id, title: post.title, contentJson: post.contentJson })
    setTitle(post.title)
    setContentJson(getInitialContentJson(post))
    setShowMergeDialog(false)
    setShowMergeOthersDialog(false)
  }

  // Duplicate badge indicator — derived from merge suggestions (deduped by React Query with SimilarPostsCard)
  const { data: mergeSuggestionsData } = useQuery(mergeSuggestionQueries.forPost(postId))
  const hasDuplicateSignals = (mergeSuggestionsData?.length ?? 0) > 0

  // Navigation context
  const navigationContext = useNavigationContext(post.id)

  // Mutations
  // The form resets from the detail query. Rolling back an optimistic edit
  // there would replace a draft the author still needs to retry.
  // Closing and reopening the modal drops the local mutation observer,
  // but an earlier save can still replace the details for this post.
  const saveKey = useMemo(() => ['inbox', 'save-post', post.id] as const, [post.id])
  const updatePost = useUpdatePost({ optimisticDetail: false, mutationKey: saveKey })
  const subscribeToMutations = useCallback(
    (onChange: () => void) => queryClient.getMutationCache().subscribe(onChange),
    [queryClient]
  )
  const saving = useSyncExternalStore(
    subscribeToMutations,
    () => queryClient.isMutating({ mutationKey: saveKey }) > 0,
    () => false
  )
  const updateTags = useUpdatePostTags()
  const pinComment = usePinComment({ postId: post.id as PostId })
  const unpinComment = useUnpinComment({ postId: post.id as PostId })
  const deleteCommentMutation = useDeleteComment({
    postId: post.id as PostId,
    onError: (error) =>
      toastError(
        error,
        intl.formatMessage({
          id: 'admin.feedback.postModal.failedToDeleteComment',
          defaultMessage: 'Failed to delete comment',
        })
      ),
  })
  const restoreCommentMutation = useRestoreComment({
    postId: post.id as PostId,
    onError: (error) =>
      toastError(
        error,
        intl.formatMessage({
          id: 'admin.feedback.postModal.failedToRestoreComment',
          defaultMessage: 'Failed to restore comment',
        })
      ),
  })
  const toggleCommentsLock = useToggleCommentsLock()
  const deletePost = useDeletePost()
  const restorePostMutation = useRestorePost()
  const changePostBoard = useChangePostBoard()
  const updateOwner = useUpdatePostOwner()

  const retryIntegrations = useMutation({
    mutationFn: () => retryPostIntegrationSyncFn({ data: { id: post.id } }),
    onSuccess: (result) => {
      toast.success(
        result.needsAttention
          ? intl.formatMessage({
              id: 'admin.feedback.postModal.someSyncsNeedReview',
              defaultMessage: 'Some syncs need review. Open Sync history in integration settings.',
            })
          : result.queued
            ? intl.formatMessage({
                id: 'admin.feedback.postModal.syncQueued',
                defaultMessage: 'Integration sync queued',
              })
            : intl.formatMessage({
                id: 'admin.feedback.postModal.noSyncWork',
                defaultMessage: 'No new sync work to queue',
              })
      )
    },
    onError: (error) =>
      toastError(
        error,
        intl.formatMessage({
          id: 'admin.feedback.postModal.failedToRetryIntegrations',
          defaultMessage: 'Failed to retry integrations',
        })
      ),
  })

  // Reuse the panel query for the sidebar and the cascade delete dialog.
  const wide = useSyncExternalStore(
    subscribeToSidebar,
    () => window.matchMedia(sidebarQuery).matches,
    () => false
  )
  // Keep an open dialog mounted through orientation changes.
  const [dialogPlacement, setDialogPlacement] = useState<boolean | null>(null)
  const hasSidebar = dialogPlacement ?? wide
  const canViewLinks = usePermission(PERMISSIONS.POST_VIEW_PRIVATE)
  const externalLinksQuery = usePostExternalLinks(
    post.id as PostId,
    canViewLinks || showDeleteDialog || canManageIntegrations
  )
  const linkedItems =
    canViewLinks && externalLinksQuery.data ? (
      <PostLinkedItems
        postId={postId}
        title={post.title}
        links={externalLinksQuery.data}
        onDialogChange={(open) => setDialogPlacement(open ? hasSidebar : null)}
      />
    ) : null

  // Keyboard navigation
  usePostDetailKeyboard({
    // Off while the Change status dialog is open: its Escape must not close the
    // post, and j/k must not move to another post under it.
    enabled: !statusChange.open && dialogPlacement === null,
    onNextPost: () => {
      if (navigationContext.nextId) {
        onNavigateToPost(navigationContext.nextId)
      }
    },
    onPrevPost: () => {
      if (navigationContext.prevId) {
        onNavigateToPost(navigationContext.prevId)
      }
    },
    onClose,
  })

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

  const handleBoardChange = async (boardId: BoardId) => {
    setIsUpdating(true)
    try {
      await changePostBoard.mutateAsync({ postId: post.id as PostId, boardId })
      toast.success(
        intl.formatMessage({
          id: 'admin.feedback.postModal.boardUpdated',
          defaultMessage: 'Board updated',
        })
      )
    } catch (err) {
      toastError(
        err,
        intl.formatMessage({
          id: 'admin.feedback.postModal.failedToUpdateBoard',
          defaultMessage: 'Failed to update board',
        })
      )
    } finally {
      setIsUpdating(false)
    }
  }

  const handleOwnerChange = async (ownerId: PrincipalId | null) => {
    try {
      // The mutation applies the change optimistically and invalidates the
      // inbox detail/list caches, matching the other sidebar callbacks here.
      await updateOwner.mutateAsync({ postId: post.id as PostId, ownerId })
      toast.success(
        ownerId
          ? intl.formatMessage({
              id: 'admin.feedback.postModal.ownerAssigned',
              defaultMessage: 'Owner assigned',
            })
          : intl.formatMessage({
              id: 'admin.feedback.postModal.ownerUnassigned',
              defaultMessage: 'Owner unassigned',
            })
      )
    } catch (err) {
      toastError(
        err,
        intl.formatMessage({
          id: 'admin.feedback.postModal.failedToUpdateOwner',
          defaultMessage: 'Failed to update owner',
        })
      )
    }
  }

  const handleEtaChange = async (eta: string | null) => {
    setIsUpdating(true)
    try {
      await setPostEtaFn({ data: { id: post.id, eta } })
      queryClient.invalidateQueries({ queryKey: inboxKeys.detail(post.id as PostId) })
      toast.success(
        eta
          ? intl.formatMessage({
              id: 'admin.feedback.postModal.etaUpdated',
              defaultMessage: 'ETA updated',
            })
          : intl.formatMessage({
              id: 'admin.feedback.postModal.etaCleared',
              defaultMessage: 'ETA cleared',
            })
      )
    } catch (err) {
      toastError(
        err,
        intl.formatMessage({
          id: 'admin.feedback.postModal.failedToUpdateEta',
          defaultMessage: 'Failed to update ETA',
        })
      )
    } finally {
      setIsUpdating(false)
    }
  }

  const handleContentChange = useCallback((document: EditorDocument) => {
    setContentJson(document.json())
    setContentMarkdown(document.markdown())
  }, [])

  // A save can finish after Next, closing, or reopening the same post. The
  // URL modal's close callback always acts on the currently visible post.
  const editSession = useRef(0)
  useLayoutEffect(() => {
    return () => {
      editSession.current++
    }
  }, [post.id])

  const handleSubmit = async () => {
    if (!title.trim()) {
      toast.error(
        intl.formatMessage({
          id: 'admin.feedback.postModal.titleIsRequired',
          defaultMessage: 'Title is required',
        })
      )
      return
    }

    if (queryClient.isMutating({ mutationKey: saveKey }) || attach.holdSubmit || mediaPending)
      return
    const session = editSession.current
    try {
      await updatePost.mutateAsync({
        postId: post.id as PostId,
        title: title.trim(),
        content: contentMarkdown,
        contentJson: contentJson ?? null,
        attachments: attach.attachments,
      })
      toast.success(
        intl.formatMessage({
          id: 'admin.feedback.postModal.postUpdated',
          defaultMessage: 'Post updated',
        })
      )
      if (session === editSession.current) onClose()
    } catch (err) {
      const refusal = attachmentRefusalCodeOf(err)
      if (refusal && session === editSession.current) {
        attach.setRefusal(refusal)
        return
      }
      toastError(
        err,
        intl.formatMessage({
          id: 'admin.feedback.postModal.failedToUpdatePost',
          defaultMessage: 'Failed to update post',
        })
      )
    }
  }

  // Check if there are changes
  const hasChanges =
    title !== post.title ||
    contentMarkdown !== (post.content ?? '') ||
    (attach.state?.changed ?? false)

  const handleKeyDown = useKeyboardSubmit(hasChanges ? handleSubmit : () => {})

  const currentStatus = statuses.find((s) => s.id === post.statusId)
  const currentOwner =
    (post.ownerPrincipalId &&
      (ownerCandidates ?? []).find((m) => m.principalId === post.ownerPrincipalId)) ||
    null
  const manageActions = {
    onRetryIntegrations:
      canManageIntegrations &&
      !post.deletedAt &&
      post.moderationState === 'published' &&
      externalLinksQuery.data !== undefined
        ? () => retryIntegrations.mutate()
        : undefined,
    isRetryIntegrationsPending: retryIntegrations.isPending,
    onMergeOthers: () => setShowMergeOthersDialog(true),
    onMergeInto: () => setShowMergeDialog(true),
    onToggleLock: () =>
      toggleCommentsLock.mutate({
        postId: post.id as PostId,
        locked: !post.isCommentsLocked,
      }),
    isCommentsLocked: !!post.isCommentsLocked,
    isLockPending: toggleCommentsLock.isPending,
    onDelete: () => setShowDeleteDialog(true),
    onRestore: async () => {
      try {
        await restorePostMutation.mutateAsync(post.id as PostId)
        toast.success(
          intl.formatMessage({
            id: 'admin.feedback.postModal.postRestored',
            defaultMessage: 'Post restored',
          })
        )
        onClose()
      } catch (err) {
        toastError(
          err,
          intl.formatMessage({
            id: 'admin.feedback.postModal.failedToRestorePost',
            defaultMessage: 'Failed to restore post',
          })
        )
      }
    },
    isDeleted: !!post.deletedAt,
    isRestorePending: restorePostMutation.isPending,
    isMerged: !!post.mergeInfo,
    hasDuplicateSignals,
  }

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <ModalHeader
        section={intl.formatMessage({
          id: 'admin.feedback.postModal.section',
          defaultMessage: 'Feedback',
        })}
        title={post.title}
        onClose={onClose}
        viewUrl={`/b/${post.board.slug}/posts/${post.id}`}
      >
        <ManagePostActions actions={manageActions} showLabel={false} className="lg:hidden" />
        {navigationContext.total > 0 && (
          <div className="hidden sm:flex items-center gap-0.5 me-2 px-2 py-1 rounded-lg bg-muted/30">
            <span className="text-xs tabular-nums text-muted-foreground font-medium px-1">
              {navigationContext.position} / {navigationContext.total}
            </span>
            <div className="flex items-center ms-1 border-s border-border/40 ps-1">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() =>
                  navigationContext.prevId && onNavigateToPost(navigationContext.prevId)
                }
                disabled={!navigationContext.prevId}
                className="h-6 w-6 hover:bg-muted/60 disabled:opacity-30 transition-all duration-150"
              >
                <ChevronLeftIcon className="rtl:-scale-x-100 h-3.5 w-3.5" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() =>
                  navigationContext.nextId && onNavigateToPost(navigationContext.nextId)
                }
                disabled={!navigationContext.nextId}
                className="h-6 w-6 hover:bg-muted/60 disabled:opacity-30 transition-all duration-150"
              >
                <ChevronRightIcon className="rtl:-scale-x-100 h-3.5 w-3.5" />
              </Button>
            </div>
          </div>
        )}
      </ModalHeader>

      {/* Main content area - scrollable */}
      <ScrollArea className="flex-1 min-h-0">
        {/* Merge info banner (if this post has been merged into another) */}
        {post.mergeInfo && (
          <MergeInfoBanner mergeInfo={post.mergeInfo} onNavigateToPost={onNavigateToPost} />
        )}

        {/* 2-column layout - extends full height */}
        <div className="flex">
          {/* Left: Content, AI, Comments */}
          <div className="flex-1 min-w-0">
            {/* Editor area */}
            <div className="p-6" onKeyDown={handleKeyDown}>
              {/* A rejected post keeps moderationState 'pending' (reject is a
                  soft delete), so the banner must also check deletedAt. */}
              {post.moderationState === 'pending' && !post.deletedAt && (
                <InlineModerationActions
                  pending
                  noun="post"
                  className="mb-4"
                  busy={approvePost.isPending || rejectPost.isPending}
                  onApprove={canModerate ? () => approvePost.mutate(postId) : undefined}
                  onReject={
                    canModerate
                      ? () => rejectPost.mutate({ postId }, { onSuccess: () => onClose() })
                      : undefined
                  }
                />
              )}
              {/* Title input */}
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={intl.formatMessage({
                  id: 'admin.feedback.postModal.whatsTheFeedbackAbout',
                  defaultMessage: "What's the feedback about?",
                })}
                maxLength={200}
                autoFocus
                disabled={saving}
                className="w-full bg-transparent border-0 outline-none text-2xl font-semibold text-foreground placeholder:text-muted-foreground/60 placeholder:font-normal caret-primary mb-4"
              />

              {/* Rich text editor */}
              <RichTextEditor
                parentHandlesModEnter
                value={contentJson || ''}
                onDocumentChange={handleContentChange}
                placeholder={intl.formatMessage({
                  id: 'admin.feedback.postModal.addMoreDetailsType',
                  defaultMessage: 'Add more details… Type / for commands',
                })}
                minHeight="200px"
                disabled={saving}
                borderless
                toolbarPosition="bottom"
                features={{
                  headings: true,
                  codeBlocks: true,
                  taskLists: true,
                  blockquotes: true,
                  dividers: true,
                  images: true,
                  videos: true,
                  tables: true,
                  embeds: true,
                  quackbackEmbeds: true,
                  bubbleMenu: true,
                  slashMenu: true,
                }}
                onImageUpload={uploadMedia}
                onVideoUpload={uploadMedia}
                onMediaPendingChange={setMediaPending}
              />

              <AttachFilesField
                control={attach}
                Field={LazyAgentOwnerAttachmentsField}
                initial={post.attachments}
                className="mt-2"
              />
              <AttachFilesButton control={attach} disabled={saving} className="mt-1" />

              {!hasSidebar && linkedItems}
              {/* AI section — summary + similar posts */}
              <div className="mt-8 space-y-3">
                {post.summaryJson && (
                  <AiSummaryCard
                    summaryJson={post.summaryJson}
                    summaryUpdatedAt={post.summaryUpdatedAt ?? null}
                  />
                )}
                <SimilarPostsCard postId={postId} onNavigateToPost={onNavigateToPost} />
              </div>
            </div>

            {/* Merge actions section */}
            <MergeActions
              postId={postId}
              postTitle={post.title}
              canonicalPostId={post.canonicalPostId as PostId | undefined}
              mergedPosts={post.mergedPosts}
              showDialog={showMergeDialog}
              onShowDialogChange={setShowMergeDialog}
            />

            {/* Merge others dialog */}
            <MergeOthersDialog
              postId={postId}
              postTitle={post.title}
              open={showMergeOthersDialog}
              onOpenChange={setShowMergeOthersDialog}
            />

            {/* Comments / Activity tabs */}
            <div>
              <div className="flex gap-4 px-6 mb-3">
                {(['comments', 'activity'] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setActiveTab(tab)}
                    className={`pb-2 text-sm font-medium transition-colors ${
                      activeTab === tab
                        ? 'border-b-2 border-foreground text-foreground'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {tab === 'comments'
                      ? intl.formatMessage({
                          id: 'admin.feedback.postModal.tabComments',
                          defaultMessage: 'Comments',
                        })
                      : intl.formatMessage({
                          id: 'admin.feedback.postModal.tabActivity',
                          defaultMessage: 'Activity',
                        })}
                  </button>
                ))}
              </div>

              {activeTab === 'comments' ? (
                <Suspense fallback={<CommentsSectionSkeleton />}>
                  <CommentsSection
                    postId={postId}
                    comments={toPortalComments(post)}
                    pinnedCommentId={post.pinnedCommentId}
                    canPinComments
                    onPinComment={(commentId) => pinComment.mutate(commentId)}
                    onUnpinComment={() => unpinComment.mutate()}
                    isPinPending={pinComment.isPending || unpinComment.isPending}
                    adminUser={{ name: currentUser.name, email: currentUser.email }}
                    boardReadOnly={boardReadOnly}
                    statuses={statuses}
                    currentStatusId={post.statusId}
                    isTeamMember
                    onDeleteComment={(commentId: PostCommentId) =>
                      deleteCommentMutation.mutate(commentId)
                    }
                    deletingCommentId={
                      deleteCommentMutation.isPending
                        ? (deleteCommentMutation.variables as PostCommentId)
                        : null
                    }
                    onRestoreComment={(commentId: PostCommentId) =>
                      restoreCommentMutation.mutate(commentId)
                    }
                    onImageUpload={uploadCommentMedia}
                    canModerate={canModerate}
                    restoringCommentId={
                      restoreCommentMutation.isPending
                        ? (restoreCommentMutation.variables as PostCommentId)
                        : null
                    }
                    hasMoreComments={hasMoreComments}
                    onLoadMoreComments={loadMoreComments}
                    isLoadingMoreComments={isLoadingMoreComments}
                    remainingCommentCount={
                      post.commentsTotalRootCount != null
                        ? Math.max(0, post.commentsTotalRootCount - post.comments.length)
                        : undefined
                    }
                  />
                </Suspense>
              ) : (
                <PostActivityTimeline postId={postId} />
              )}
            </div>
          </div>

          {/* Right: Metadata sidebar */}
          <Suspense fallback={<MetadataSidebarSkeleton variant="card" />}>
            <MetadataSidebar
              postId={postId}
              voteCount={post.voteCount}
              status={currentStatus}
              board={post.board}
              authorName={post.authorName}
              authorAvatarUrl={(post.principalId && post.avatarUrls?.[post.principalId]) || null}
              authorPrincipalId={post.principalId}
              createdAt={new Date(post.createdAt)}
              eta={post.eta ?? null}
              tags={post.tags}
              canEdit
              showVoters
              allStatuses={statuses}
              allTags={tags}
              allBoards={boards}
              onStatusChange={handleStatusChange}
              onStatusPickerOpen={preloadChangeStatusDialog}
              onEtaChange={handleEtaChange}
              onTagsChange={handleTagsChange}
              onBoardChange={handleBoardChange}
              owner={currentOwner}
              ownerCandidates={canSetOwner ? ownerCandidates : undefined}
              onOwnerChange={canSetOwner ? handleOwnerChange : undefined}
              isUpdating={isUpdating}
              hideSubscribe
              teamSubscribe={{
                status: subscription,
                onChange: refreshSubscription,
                subscribers: canViewSubscribers ? (
                  <PostSubscribers
                    postId={postId}
                    canManage={canManageSubscribers}
                    canSearchPeople={canSearchPeople}
                  />
                ) : undefined,
              }}
              variant="card"
              manageActions={manageActions}
              afterCard={hasSidebar ? linkedItems : null}
            />
          </Suspense>

          {/* Customer context from connected CRM integrations (WO-9), on demand. */}
          <CustomerContextPanel email={post.authorEmail} />
        </div>
      </ScrollArea>

      {/* Footer */}
      <ModalFooter
        onCancel={onClose}
        submitLabel={
          saving
            ? intl.formatMessage({
                id: 'admin.feedback.postModal.saving',
                defaultMessage: 'Saving…',
              })
            : intl.formatMessage({
                id: 'admin.feedback.postModal.saveChanges',
                defaultMessage: 'Save changes',
              })
        }
        isPending={saving}
        submitType="button"
        onSubmit={handleSubmit}
        submitDisabled={!hasChanges || attach.holdSubmit || mediaPending}
      />

      {/* Delete confirmation dialog */}
      <DeletePostDialog
        open={showDeleteDialog}
        onOpenChange={setShowDeleteDialog}
        postTitle={post.title}
        isPending={deletePost.isPending}
        externalLinks={externalLinksQuery.data?.links}
        isLoadingLinks={externalLinksQuery.isLoading}
        isErrorLinks={externalLinksQuery.isError}
        description={
          <FormattedMessage
            id="admin.feedback.postModal.deleteDescription"
            defaultMessage={
              'This will delete “{title}” from the portal. You can restore it within 30 days, after which it will be permanently deleted.'
            }
            values={{ title: post.title }}
          />
        }
        onConfirm={async (cascadeChoices: CascadeChoice[]) => {
          try {
            const result = await deletePost.mutateAsync({
              postId: post.id as PostId,
              cascadeChoices,
            })
            toast.success(
              intl.formatMessage({
                id: 'admin.feedback.postModal.postDeleted',
                defaultMessage: 'Post deleted',
              })
            )
            // Show warnings for failed cascade operations
            if (result.cascadeResults) {
              if (result.cascadeResults.some((r) => r.success))
                toast.message(
                  intl.formatMessage({
                    id: 'admin.feedback.postModal.archiveRequestsSaved',
                    defaultMessage: 'Archive requests saved',
                  }),
                  {
                    description: intl.formatMessage({
                      id: 'admin.feedback.postModal.archiveRequestsHint',
                      defaultMessage: 'Review and finish them in each integration’s Sync history.',
                    }),
                  }
                )
              for (const r of result.cascadeResults) {
                if (!r.success) {
                  toast.warning(
                    intl.formatMessage(
                      {
                        id: 'admin.feedback.postModal.closeIssueFailed',
                        defaultMessage: 'Failed to close {integration} issue: {error}',
                      },
                      {
                        integration: r.integrationType,
                        error: r.error,
                      }
                    )
                  )
                }
              }
            }
            setShowDeleteDialog(false)
            onClose()
          } catch (err) {
            toastError(
              err,
              intl.formatMessage({
                id: 'admin.feedback.postModal.failedToDeletePost',
                defaultMessage: 'Failed to delete post',
              })
            )
          }
        }}
      />

      {statusChange.statusId && (
        <ChangeStatusDialog
          open={statusChange.open}
          onOpenChange={(open) => setStatusChange((s) => ({ ...s, open }))}
          post={{ id: post.id as PostId, title: post.title, statusId: post.statusId }}
          statusId={statusChange.statusId}
          statuses={statuses}
        />
      )}
    </div>
  )
})
