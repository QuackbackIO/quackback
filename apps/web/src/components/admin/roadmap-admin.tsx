import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from '@tanstack/react-router'
import { useQueryClient, type InfiniteData } from '@tanstack/react-query'
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useSensor,
  useSensors,
  type DragStartEvent,
  type DragEndEvent,
} from '@dnd-kit/core'
import { MapIcon } from '@heroicons/react/24/solid'
import { toast } from 'sonner'
import { RoadmapSidebar } from './roadmap-sidebar'
import { RoadmapColumn } from './roadmap-column'
import { RoadmapCardOverlay } from './roadmap-card'
import { RoadmapFiltersBar } from './roadmap/roadmap-filters-bar'
import { PageHeader } from '@/components/shared/page-header'
import { EmptyState } from '@/components/shared/empty-state'
import { useRoadmaps } from '@/lib/client/hooks/use-roadmaps-query'
import { useRoadmapDateBuckets } from '@/lib/client/hooks/use-roadmaps-query'
import { useRoadmapSelection } from './use-roadmap-selection'
import { useRoadmapFilters } from './roadmap/use-roadmap-filters'
import {
  invalidateRoadmapForStatus,
  useChangePostStatusId,
  useSetPostEta,
} from '@/lib/client/mutations/posts'
import { cancelHeldStatusNoticeFn, pauseHeldStatusNoticeFn } from '@/lib/server/functions/posts'
import { useAdminStatuses } from '@/lib/client/hooks/use-admin-catalogues'
import {
  ChangeStatusDialog,
  type ChangeStatusDialogPost,
} from '@/components/admin/feedback/change-status-dialog'
import { dismissHeldStatusToast, showHeldStatusToast } from './held-status-toast'
import { useAdminSegments } from '@/lib/client/hooks/use-segments-queries'
import { useAdminBoards, useAdminTags } from '@/lib/client/hooks/use-admin-catalogues'
import { roadmapPostsKeys } from '@/lib/client/hooks/use-roadmap-posts-query'
import { Route } from '@/routes/admin/roadmap'
import type { RoadmapViewPost, RoadmapPostsListResult } from '@/lib/shared/types'
import { Link } from '@tanstack/react-router'
import { FormattedMessage, useIntl } from 'react-intl'
import { Button } from '@/components/ui/button'
import { NewButton } from '@/components/shared/new-button'
import type { PostStatusId, PostId, RoadmapId } from '@quackback/ids'

/** The words this page shows in English only (no admin catalogue yet). */
const messages = {
  moveFailed: 'Could not move the post. Try again.',
  undoFailed: 'Could not undo the move. Try again.',
  etaFailed: 'Could not update the ETA. Try again.',
} as const

/**
 * Renders into document.body once mounted. The board renders on the server
 * when its roadmaps arrive with the page, and there is no body to portal into
 * there; the drag overlay only matters once someone drags.
 */
function BodyPortal({ children }: { children: ReactNode }) {
  const [body, setBody] = useState<HTMLElement | null>(null)
  useEffect(() => setBody(document.body), [])
  return body ? createPortal(children, body) : null
}

export function RoadmapAdmin() {
  const navigate = useNavigate({ from: Route.fullPath })
  const search = Route.useSearch()

  // Filter state (URL-driven)
  const { filters, setFilters, clearFilters, toggleBoard, toggleTag, toggleSegment } =
    useRoadmapFilters()

  // Reference data for filter UI (pre-fetched in route loader)
  const { data: boards = [] } = useAdminBoards()
  const { data: tags = [] } = useAdminTags()
  const { data: segments } = useAdminSegments()
  const { data: roadmaps } = useRoadmaps()
  const { selectedRoadmapId, setSelectedRoadmap } = useRoadmapSelection(roadmaps)
  const changeStatus = useChangePostStatusId()
  const setEta = useSetPostEta()
  const queryClient = useQueryClient()
  const { data: statuses = [] } = useAdminStatuses()
  // "Add comment" on a drag's toast: the Change status dialog for that move.
  const [addComment, setAddComment] = useState<{
    open: boolean
    post: ChangeStatusDialogPost
    statusId: PostStatusId
    /** The held notice the dialog's comment replaces; its clock stops while open. */
    token: string | null
    confirmed: boolean
  } | null>(null)

  function closeAddComment(open: boolean) {
    if (!open && addComment?.open && !addComment.confirmed && addComment.token) {
      // Closed without a comment: followers are told now, without one.
      void pauseHeldStatusNoticeFn({
        data: { id: addComment.post.id, token: addComment.token, paused: false },
      }).catch(() => undefined)
    }
    setAddComment((s) => (s ? { ...s, open } : s))
  }

  const handleCardClick = (postId: string) => {
    navigate({ search: { ...search, post: postId } })
  }

  const selectedRoadmap = roadmaps?.find((r) => r.id === selectedRoadmapId)
  const { data: dateBuckets = [] } = useRoadmapDateBuckets(
    (selectedRoadmapId ?? 'roadmap_00000000000000000000000000') as RoadmapId,
    { enabled: selectedRoadmap?.type === 'date' }
  )

  // Track dragged post for overlay
  const [activePost, setActivePost] = useState<RoadmapViewPost | null>(null)

  // Distance threshold: drag only starts after moving 8px (like Trello)
  // This allows click to work normally if pointer doesn't move much
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 8,
      },
    })
  )

  function handleDragStart(event: DragStartEvent) {
    const { active } = event
    if (active.data.current?.type === 'Task') {
      setActivePost(active.data.current.post)
    }
  }

  function handleDragEnd(event: DragEndEvent) {
    setActivePost(null)

    const { active, over } = event
    if (!over || over.data.current?.type !== 'Column') return

    const draggedPost = active.data.current?.post as RoadmapViewPost | undefined
    const targetStatusId = over.data.current.statusId as PostStatusId | undefined
    const targetBucketId = over.data.current.bucketId as string | undefined

    // Optimistically move the dragged card between the two roadmap columns so it
    // stays where it was dropped instead of snapping back to its source column
    // while the mutation is in flight. The mutation's own narrow roadmap
    // invalidation reconciles against server truth on settle; on error we restore
    // the two column caches from the snapshot taken here (paired with the
    // mutation's own detail/inbox rollback).
    if (
      selectedRoadmap?.type === 'column' &&
      targetStatusId &&
      draggedPost &&
      draggedPost.statusId !== targetStatusId
    ) {
      const postId = active.id as PostId
      const roadmapId = selectedRoadmapId as RoadmapId
      const sourceKey = roadmapPostsKeys.byRoadmap(
        roadmapId,
        draggedPost.statusId ?? undefined,
        undefined,
        filters
      )
      const targetKey = roadmapPostsKeys.byRoadmap(roadmapId, targetStatusId, undefined, filters)
      const previousSource =
        queryClient.getQueryData<InfiniteData<RoadmapPostsListResult>>(sourceKey)
      const previousTarget =
        queryClient.getQueryData<InfiniteData<RoadmapPostsListResult>>(targetKey)

      // Remove from the source column.
      queryClient.setQueryData<InfiniteData<RoadmapPostsListResult>>(sourceKey, (old) =>
        old
          ? {
              ...old,
              pages: old.pages.map((page) => ({
                ...page,
                items: page.items.filter((p) => p.id !== postId),
                total: Math.max(0, page.total - (page.items.some((p) => p.id === postId) ? 1 : 0)),
              })),
            }
          : old
      )
      // Insert at the head of the target column (if that column is cached).
      queryClient.setQueryData<InfiniteData<RoadmapPostsListResult>>(targetKey, (old) => {
        if (!old || old.pages.length === 0) return old
        const movedPost: RoadmapViewPost = { ...draggedPost, statusId: targetStatusId }
        return {
          ...old,
          pages: old.pages.map((page, index) =>
            index === 0
              ? { ...page, items: [movedPost, ...page.items], total: page.total + 1 }
              : page
          ),
        }
      })

      const restoreColumns = () => {
        if (previousSource) queryClient.setQueryData(sourceKey, previousSource)
        if (previousTarget) queryClient.setQueryData(targetKey, previousTarget)
      }
      const fromStatusId = draggedPost.statusId
      // The move is saved now; its followers are told when the hold runs out,
      // unless the toast's Add comment, Don't notify or Undo comes first.
      changeStatus.mutate(
        { postId, statusId: targetStatusId, holdNotice: true },
        {
          onSuccess: (result) => {
            const held = result.heldNotice
            showHeldStatusToast({
              postId,
              statusName: statuses.find((s) => s.id === targetStatusId)?.name ?? result.newStatus,
              followers: held?.followers ?? 0,
              onAddComment: () => {
                // Stop the hold's clock while the comment is written.
                if (held) {
                  void pauseHeldStatusNoticeFn({
                    data: { id: postId, token: held.token, paused: true },
                  }).catch(() => undefined)
                }
                setAddComment({
                  open: true,
                  post: { id: postId, title: draggedPost.title, statusId: fromStatusId },
                  statusId: targetStatusId,
                  token: held?.token ?? null,
                  confirmed: false,
                })
              },
              onDontNotify: async () =>
                held
                  ? (await cancelHeldStatusNoticeFn({ data: { id: postId, token: held.token } }))
                      .cancelled
                  : true,
              onUndo: fromStatusId
                ? (quiet) => {
                    restoreColumns()
                    // A held move back: it takes the hold over, so followers
                    // hear nothing of a move they were never told of (and of
                    // the revert only if the first notice already went out).
                    // After Don't notify it is quiet.
                    changeStatus.mutate(
                      {
                        postId,
                        statusId: fromStatusId,
                        ...(quiet ? { notifySubscribers: false } : { holdNotice: true }),
                      },
                      {
                        onSettled: () => invalidateRoadmapForStatus(queryClient, targetStatusId),
                        onError: () => toast.error(messages.undoFailed),
                      }
                    )
                  }
                : undefined,
            })
          },
          onError: () => {
            // Restore the two column caches we hand-moved above.
            restoreColumns()
            toast.error(messages.moveFailed)
          },
        }
      )
    } else if (selectedRoadmap?.type === 'date' && targetBucketId) {
      const bucket = dateBuckets.find((item) => item.id === targetBucketId)
      const currentEta = draggedPost?.eta ? new Date(draggedPost.eta).toISOString() : null
      if (bucket && (bucket.targetMonth ?? null) !== currentEta) {
        setEta.mutate(
          { postId: active.id as PostId, eta: bucket.targetMonth },
          { onError: () => toast.error(messages.etaFailed) }
        )
      }
    }
  }

  const intl = useIntl()
  const [createOpen, setCreateOpen] = useState(false)
  // Ideas reach the roadmap from Feedback, by their status or ETA.
  const moveIdeaAction = (
    <Button asChild size="sm" variant="outline">
      <Link to="/admin/feedback">
        <FormattedMessage
          id="admin.empty.roadmap.action"
          defaultMessage="Move a post onto the roadmap"
        />
      </Link>
    </Button>
  )

  return (
    <div className="flex h-full bg-background">
      <RoadmapSidebar
        selectedRoadmapId={selectedRoadmapId}
        onSelectRoadmap={setSelectedRoadmap}
        createOpen={createOpen}
        onCreateOpenChange={setCreateOpen}
      />

      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {selectedRoadmap ? (
          <>
            <div className="border-b border-border/50">
              <div className="px-4 pt-3.5 sm:px-6">
                <PageHeader
                  title={selectedRoadmap.name}
                  description={selectedRoadmap.description ?? undefined}
                />
              </div>
              <div className="px-1 sm:px-3">
                <RoadmapFiltersBar
                  filters={filters}
                  onFiltersChange={setFilters}
                  onClearAll={clearFilters}
                  boards={boards}
                  tags={tags}
                  segments={segments}
                  onToggleBoard={toggleBoard}
                  onToggleTag={toggleTag}
                  onToggleSegment={toggleSegment}
                />
              </div>
            </div>

            <DndContext
              sensors={sensors}
              onDragStart={handleDragStart}
              onDragEnd={handleDragEnd}
              autoScroll={false}
            >
              <div className="flex-1 overflow-auto p-4 sm:p-6">
                <div className="flex items-stretch gap-4 sm:gap-5">
                  {selectedRoadmap.type === 'column' &&
                    selectedRoadmap.columns.map((column, index) => (
                      <RoadmapColumn
                        key={column.id}
                        emptyAction={index === 0 ? moveIdeaAction : undefined}
                        roadmapId={selectedRoadmapId as RoadmapId}
                        columnId={column.id}
                        statusId={column.statusId}
                        title={column.name}
                        icon={column.icon}
                        color={column.color}
                        filters={filters}
                        onCardClick={handleCardClick}
                      />
                    ))}
                  {selectedRoadmap.type === 'date' &&
                    dateBuckets.map((bucket, index) => (
                      <RoadmapColumn
                        key={bucket.id}
                        emptyAction={index === 0 ? moveIdeaAction : undefined}
                        roadmapId={selectedRoadmapId as RoadmapId}
                        columnId={bucket.id}
                        bucketId={bucket.id}
                        title={bucket.label}
                        subtitle={
                          bucket.targetMonth
                            ? `Sets ETA to ${new Intl.DateTimeFormat('en-US', {
                                month: 'short',
                                year: 'numeric',
                                timeZone: 'UTC',
                              }).format(new Date(bucket.targetMonth))}`
                            : 'Clears ETA'
                        }
                        color={bucket.noEta ? '#6b7280' : '#3b82f6'}
                        filters={filters}
                        onCardClick={handleCardClick}
                      />
                    ))}
                </div>
              </div>

              <BodyPortal>
                <DragOverlay dropAnimation={null}>
                  {activePost && <RoadmapCardOverlay post={activePost} />}
                </DragOverlay>
              </BodyPortal>
            </DndContext>
          </>
        ) : (
          <div className="flex-1 flex items-center justify-center">
            {roadmaps?.length === 0 ? (
              <EmptyState
                icon={MapIcon}
                title={intl.formatMessage({
                  id: 'admin.empty.roadmap.none',
                  defaultMessage: 'No roadmaps yet',
                })}
                action={
                  <NewButton noun="roadmap" onClick={() => setCreateOpen(true)}>
                    <FormattedMessage
                      id="admin.empty.roadmap.create"
                      defaultMessage="Create a roadmap"
                    />
                  </NewButton>
                }
              />
            ) : (
              <EmptyState icon={MapIcon} title="No roadmap selected" />
            )}
          </div>
        )}
      </div>

      {addComment && (
        <ChangeStatusDialog
          open={addComment.open}
          onOpenChange={closeAddComment}
          posts={[addComment.post]}
          statusId={addComment.statusId}
          statuses={statuses}
          onDone={() => {
            setAddComment((s) => (s ? { ...s, confirmed: true } : s))
            dismissHeldStatusToast(addComment.post.id)
          }}
        />
      )}
    </div>
  )
}
