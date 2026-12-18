/**
 * Team-member post actions for the portal post detail page.
 *
 * Wires the admin post mutations (status, ETA, tags, board, comments
 * lock, delete/restore, title/content edit) to the portal detail cache, one
 * capability per permission key. Gating here is render-only — every server
 * function independently enforces its own permission.
 *
 * Reversible metadata changes apply optimistically to the portal detail query
 * and surface a toast with an Undo action that issues the reverse mutation.
 * Destructive actions stay confirm-first behind their existing dialogs.
 */

import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useIntl } from 'react-intl'
import { toast } from 'sonner'
import type { BoardId, PostId, PostStatusId, PostTagId, PrincipalId } from '@quackback/ids'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { usePortalPermissions } from '@/lib/client/hooks/use-portal-permissions'
import { portalDetailQueries, type PublicPostDetailView } from '@/lib/client/queries/portal-detail'
import { portalQueries } from '@/lib/client/queries/portal'
import { postOwnerQueries } from '@/lib/client/queries/post-owner'
import { postVotersQueries } from '@/lib/client/queries/post-voters'
import {
  useChangePostStatusId,
  useChangePostBoard,
  useUpdatePostTags,
  useToggleCommentsLock,
  useDeletePost,
  useRestorePost,
  useUpdatePost,
} from './posts'
import type { EditPostInput } from './portal-post-actions'
import { setPostEtaFn, setPostOwnerFn } from '@/lib/server/functions/posts'
import type { OwnerRef } from '@/lib/server/functions/post-owner-context'
import type { PostTag } from '@/lib/shared/db-types'
import { attachmentRefusalCodeOf } from '@/lib/shared/files/attachment-refusal'
import { toastError } from '@/lib/client/error-notice'

/** How long the Undo action stays available on reversible-change toasts. */
const UNDO_TOAST_DURATION_MS = 5000

interface UsePortalTeamPostActionsOptions {
  postId: PostId
  post: PublicPostDetailView | undefined
  boardSlug: string
  /** Called after a team title/content edit is saved (e.g. to close the editor). */
  onEditSaved?: () => void
}

export function usePortalTeamPostActions({
  postId,
  post,
  boardSlug,
  onEditSaved,
}: UsePortalTeamPostActionsOptions) {
  const intl = useIntl()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { can } = usePortalPermissions()

  const canSetStatus = can(PERMISSIONS.POST_SET_STATUS)
  const canSetEta = can(PERMISSIONS.POST_SET_ETA)
  const canSetTags = can(PERMISSIONS.POST_SET_TAGS)
  const canSetBoard = can(PERMISSIONS.POST_SET_BOARD)
  const canSetOwner = can(PERMISSIONS.POST_SET_OWNER)
  const canMerge = can(PERMISSIONS.POST_MERGE)
  const canTeamEdit = can(PERMISSIONS.POST_EDIT)
  const canTeamDelete = can(PERMISSIONS.POST_DELETE)
  // Vote-management tools (voters stack + modal + proxy-vote flow). The list,
  // proxy-vote, remove-vote, and subscription mutations all gate on
  // post.vote_on_behalf. The add-voter member search and create-user branch
  // gate on the broader people.view / people.manage; those affordances are
  // hidden unless the actor ALSO holds them (rather than widening any gate).
  const canVoteOnBehalf = can(PERMISSIONS.POST_VOTE_ON_BEHALF)
  const canSearchPeople = can(PERMISSIONS.PEOPLE_VIEW)
  const canCreatePeople = can(PERMISSIONS.PEOPLE_MANAGE)

  // Option lists for the editors, fetched only when the matching key is held.
  // The portal list endpoints are portal-access-gated, so they are safe for
  // any permission combination (unlike the admin queries, whose view
  // permissions a narrowly-scoped role may not hold).
  const { data: allTags } = useQuery({ ...portalQueries.tags(), enabled: canSetTags })
  const { data: allBoards } = useQuery({ ...portalQueries.boards(), enabled: canSetBoard })

  // Owner (assignee) context. The public post payload carries no owner, so the
  // current owner and the assignable roster are fetched here, each gated on
  // post.set_owner and enabled only when the actor holds it.
  const { data: ownerCandidates } = useQuery({
    ...postOwnerQueries.candidates(),
    enabled: canSetOwner,
  })
  const { data: owner } = useQuery({
    ...postOwnerQueries.forPost(postId),
    enabled: canSetOwner,
  })

  const changeStatus = useChangePostStatusId()
  const changeBoard = useChangePostBoard()
  const updateTags = useUpdatePostTags()
  const toggleCommentsLock = useToggleCommentsLock()
  const deletePost = useDeletePost()
  const restorePost = useRestorePost()
  const updatePost = useUpdatePost()

  const [isMetaUpdating, setIsMetaUpdating] = useState(false)

  const detailKey = portalDetailQueries.postDetail(postId).queryKey

  /** Refresh the portal surfaces that render this post. */
  const invalidatePortal = () => {
    queryClient.invalidateQueries({ queryKey: detailKey })
    queryClient.invalidateQueries({ queryKey: ['portal', 'data'] })
    queryClient.invalidateQueries({ queryKey: ['portal', 'posts'] })
    queryClient.invalidateQueries({ queryKey: ['portal', 'roadmapPosts'] })
  }

  // Voters read from a portal-specific key (not the admin `inbox` cache the
  // vote-management mutations invalidate), so after one lands we refresh that
  // key here and the portal surfaces (the vote count changes on add/remove).
  const votersKey = postVotersQueries.forPost(postId).queryKey
  const invalidateVoters = () => {
    queryClient.invalidateQueries({ queryKey: votersKey })
    invalidatePortal()
  }

  const undoLabel = () =>
    intl.formatMessage({ id: 'portal.postDetail.team.undo', defaultMessage: 'Undo' })

  const genericErrorMessage = () =>
    intl.formatMessage({
      id: 'portal.postDetail.team.actionFailed',
      defaultMessage: 'Something went wrong',
    })

  /**
   * Optimistically apply a reversible change to the portal detail cache, run
   * the mutation, then offer Undo on the success toast. On failure the
   * previous cache value is restored.
   */
  const runReversible = async <T>(opts: {
    optimistic: (current: PublicPostDetailView) => PublicPostDetailView
    message: string
    perform: () => Promise<T>
    undo?: (result: T) => Promise<unknown>
    /** Show this toast instead of the plain one (a held status notice). */
    notify?: (result: T, undo: (() => void) | undefined) => void
  }) => {
    await queryClient.cancelQueries({ queryKey: detailKey })
    const previous = queryClient.getQueryData<PublicPostDetailView>(detailKey)
    if (previous) {
      queryClient.setQueryData<PublicPostDetailView>(detailKey, opts.optimistic(previous))
    }
    setIsMetaUpdating(true)
    try {
      const result = await opts.perform()
      invalidatePortal()
      const undo = opts.undo
      const runUndo = undo
        ? () => {
            void undo(result)
              .then(() => invalidatePortal())
              .catch(async (err: unknown) => {
                invalidatePortal()
                const { isMovedOn, movedOnMessage } = await import('../held-status-notice-toast')
                if (isMovedOn(err)) {
                  toast.error(movedOnMessage(intl))
                  return
                }
                toastError(
                  err,
                  intl.formatMessage({
                    id: 'portal.postDetail.team.undoFailed',
                    defaultMessage: "Couldn't undo the change",
                  })
                )
              })
          }
        : undefined
      if (opts.notify) {
        opts.notify(result, runUndo)
        return
      }
      toast(opts.message, {
        duration: UNDO_TOAST_DURATION_MS,
        action: runUndo ? { label: undoLabel(), onClick: runUndo } : undefined,
      })
    } catch (err) {
      if (previous) {
        queryClient.setQueryData(detailKey, previous)
      }
      toastError(err, genericErrorMessage())
    } finally {
      setIsMetaUpdating(false)
    }
  }

  // --- Reversible metadata editors (optimistic + undo) ---

  const onStatusChange = canSetStatus
    ? async (statusId: PostStatusId) => {
        const previousStatusId = post?.statusId ?? null
        const message = intl.formatMessage({
          id: 'portal.postDetail.team.statusUpdated',
          defaultMessage: 'Status updated',
        })
        await runReversible({
          optimistic: (p) => ({ ...p, statusId }),
          message,
          // Followers are told when the hold runs out, so Undo (a held move
          // back) and Don't notify can still keep them from being told at all.
          perform: () => changeStatus.mutateAsync({ postId, statusId, holdNotice: true }),
          // A post with no prior status has nothing to revert to. The server
          // refuses the undo if the post has moved on since.
          undo: previousStatusId
            ? (result) =>
                changeStatus.mutateAsync({
                  postId,
                  statusId: previousStatusId,
                  holdNotice: true,
                  undo: { expectedStatusId: statusId, token: result.heldNotice?.token ?? null },
                })
            : undefined,
          // Loaded with the toast, so the post page carries none of it.
          notify: (result, undo) =>
            void import('../held-status-notice-toast').then(({ showHeldStatusNoticeToast }) =>
              showHeldStatusNoticeToast(intl, {
                postId,
                message,
                heldNotice: result.heldNotice,
                undoLabel: undoLabel(),
                onUndo: undo,
              })
            ),
        })
      }
    : undefined

  const onEtaChange = canSetEta
    ? async (eta: string | null) => {
        const previousEta = post?.eta ? new Date(post.eta).toISOString() : null
        await runReversible({
          optimistic: (p) => ({ ...p, eta }),
          message: eta
            ? intl.formatMessage({
                id: 'portal.postDetail.team.etaUpdated',
                defaultMessage: 'ETA updated',
              })
            : intl.formatMessage({
                id: 'portal.postDetail.team.etaCleared',
                defaultMessage: 'ETA cleared',
              }),
          perform: () => setPostEtaFn({ data: { id: postId, eta } }),
          undo: () => setPostEtaFn({ data: { id: postId, eta: previousEta } }),
        })
      }
    : undefined

  const onTagsChange = canSetTags
    ? async (tagIds: PostTagId[]) => {
        const tags = (allTags ?? []) as PostTag[]
        const previousTagIds = (post?.tags ?? []).map((t) => t.id as PostTagId)
        const tagIdSet = new Set<string>(tagIds)
        await runReversible({
          optimistic: (p) => ({
            ...p,
            tags: tags
              .filter((t) => tagIdSet.has(t.id))
              .map((t) => ({ id: t.id, name: t.name, color: t.color })),
          }),
          message: intl.formatMessage({
            id: 'portal.postDetail.team.tagsUpdated',
            defaultMessage: 'Tags updated',
          }),
          perform: () => updateTags.mutateAsync({ postId, tagIds, allTags: tags }),
          undo: () => updateTags.mutateAsync({ postId, tagIds: previousTagIds, allTags: tags }),
        })
      }
    : undefined

  const onBoardChange = canSetBoard
    ? async (boardId: BoardId) => {
        const previousBoard = post?.board
        const nextBoard = (allBoards ?? []).find((b) => b.id === boardId)
        if (!previousBoard || !nextBoard || nextBoard.id === previousBoard.id) return
        await runReversible({
          optimistic: (p) => ({
            ...p,
            board: { id: nextBoard.id, name: nextBoard.name, slug: nextBoard.slug },
          }),
          message: intl.formatMessage({
            id: 'portal.postDetail.team.boardUpdated',
            defaultMessage: 'Board updated',
          }),
          perform: async () => {
            await changeBoard.mutateAsync({ postId, boardId })
            // The detail URL embeds the board slug; move to the new one so a
            // refresh doesn't 404.
            await navigate({
              to: '/b/$slug/posts/$postId',
              params: { slug: nextBoard.slug, postId },
              replace: true,
            })
          },
          undo: async () => {
            await changeBoard.mutateAsync({ postId, boardId: previousBoard.id as BoardId })
            // Restore the cached board before navigating so the detail loader's
            // slug guard passes ahead of the refetch.
            const detail = queryClient.getQueryData<PublicPostDetailView>(detailKey)
            if (detail) {
              queryClient.setQueryData<PublicPostDetailView>(detailKey, {
                ...detail,
                board: previousBoard,
              })
            }
            await navigate({
              to: '/b/$slug/posts/$postId',
              params: { slug: previousBoard.slug, postId },
              replace: true,
            })
          },
        })
      }
    : undefined

  // Owner assignment targets its own query cache (not the portal detail view),
  // so it applies optimistically there with the same 5s-undo toast shape.
  const ownerKey = postOwnerQueries.forPost(postId).queryKey
  const onOwnerChange = canSetOwner
    ? async (ownerId: PrincipalId | null) => {
        await queryClient.cancelQueries({ queryKey: ownerKey })
        const previous = queryClient.getQueryData<OwnerRef | null>(ownerKey) ?? null
        const previousOwnerId = (previous?.principalId ?? null) as PrincipalId | null
        const next = ownerId
          ? ((ownerCandidates ?? []).find((m) => m.principalId === ownerId) ?? null)
          : null
        queryClient.setQueryData<OwnerRef | null>(ownerKey, next)
        setIsMetaUpdating(true)
        try {
          await setPostOwnerFn({ data: { id: postId, ownerId } })
          queryClient.invalidateQueries({ queryKey: ownerKey })
          invalidatePortal()
          toast(
            ownerId
              ? intl.formatMessage({
                  id: 'portal.postDetail.team.ownerAssigned',
                  defaultMessage: 'Owner assigned',
                })
              : intl.formatMessage({
                  id: 'portal.postDetail.team.ownerUnassigned',
                  defaultMessage: 'Owner unassigned',
                }),
            {
              duration: UNDO_TOAST_DURATION_MS,
              action: {
                label: intl.formatMessage({
                  id: 'portal.postDetail.team.undo',
                  defaultMessage: 'Undo',
                }),
                onClick: () => {
                  void setPostOwnerFn({ data: { id: postId, ownerId: previousOwnerId } })
                    .then(() => {
                      queryClient.invalidateQueries({ queryKey: ownerKey })
                      invalidatePortal()
                    })
                    .catch((err: unknown) => {
                      toastError(
                        err,
                        intl.formatMessage({
                          id: 'portal.postDetail.team.undoFailed',
                          defaultMessage: "Couldn't undo the change",
                        })
                      )
                    })
                },
              },
            }
          )
        } catch (err) {
          queryClient.setQueryData<OwnerRef | null>(ownerKey, previous)
          toastError(err, genericErrorMessage())
        } finally {
          setIsMetaUpdating(false)
        }
      }
    : undefined

  // --- Manage actions (lock, delete/restore) ---

  const onToggleLock = canTeamEdit
    ? () => {
        toggleCommentsLock.mutate(
          { postId, locked: !post?.isCommentsLocked },
          {
            onSuccess: () => invalidatePortal(),
            onError: (err) => toastError(err, genericErrorMessage()),
          }
        )
      }
    : undefined

  const deletePostAsTeam = canTeamDelete
    ? async () => {
        try {
          await deletePost.mutateAsync({ postId })
          // Drop the detail cache so a back-navigation doesn't render the
          // deleted post, then leave for the board feed.
          queryClient.removeQueries({ queryKey: detailKey })
          queryClient.invalidateQueries({ queryKey: ['portal', 'data'] })
          queryClient.invalidateQueries({ queryKey: ['portal', 'posts'] })
          queryClient.invalidateQueries({ queryKey: ['portal', 'roadmapPosts'] })
          toast.success(
            intl.formatMessage({
              id: 'portal.postDetail.team.postDeleted',
              defaultMessage: 'Post deleted',
            })
          )
          await navigate({ to: '/', search: { board: boardSlug } })
        } catch (err) {
          toastError(err, genericErrorMessage())
        }
      }
    : undefined

  const restorePostAsTeam = canTeamDelete
    ? async () => {
        try {
          await restorePost.mutateAsync(postId)
          invalidatePortal()
          toast.success(
            intl.formatMessage({
              id: 'portal.postDetail.team.postRestored',
              defaultMessage: 'Post restored',
            })
          )
        } catch (err) {
          toastError(err, genericErrorMessage())
        }
      }
    : undefined

  // --- Title/content editing (permission-enforced admin path) ---

  const saveEditAsTeam = canTeamEdit
    ? async (input: EditPostInput) => {
        try {
          await updatePost.mutateAsync({
            postId,
            title: input.title,
            content: input.content,
            contentJson: input.contentJson ?? null,
            attachments: input.attachments,
          })
          invalidatePortal()
          toast.success(
            intl.formatMessage({
              id: 'portal.postDetail.team.postUpdated',
              defaultMessage: 'Post updated',
            })
          )
          onEditSaved?.()
        } catch (err) {
          // A refused file is worded under the files (teamEditError).
          if (attachmentRefusalCodeOf(err)) return
          toastError(err, genericErrorMessage())
        }
      }
    : undefined

  return {
    // Permission flags (render-only gating; the server re-checks every call)
    canSetStatus,
    canSetEta,
    canSetTags,
    canSetBoard,
    canSetOwner,
    canMerge,
    canTeamEdit,
    canTeamDelete,
    canVoteOnBehalf,
    canSearchPeople,
    canCreatePeople,
    // Vote-management wiring for the sidebar's voters tools
    votersQuery: canVoteOnBehalf ? postVotersQueries.forPost(postId) : undefined,
    invalidateVoters,
    // Option lists
    allTags,
    allBoards,
    ownerCandidates,
    owner: owner ?? null,
    // Metadata editors
    onStatusChange,
    onEtaChange,
    onTagsChange,
    onBoardChange,
    onOwnerChange,
    isMetaUpdating,
    // Manage actions
    onToggleLock,
    isLockPending: toggleCommentsLock.isPending,
    deletePostAsTeam,
    isTeamDeleting: deletePost.isPending,
    restorePostAsTeam,
    isTeamRestoring: restorePost.isPending,
    // Title/content edit
    saveEditAsTeam,
    isTeamSavingEdit: updatePost.isPending,
    /** The last team save's error, for the edit to word a refused file. */
    teamEditError: updatePost.error,
    // Cache refresh (e.g. after the merge dialogs close)
    invalidatePortal,
  }
}
