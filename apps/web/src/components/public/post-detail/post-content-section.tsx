'use client'

import { Suspense, lazy, useCallback, useEffect, useState } from 'react'
import { useIntl, FormattedMessage } from 'react-intl'
import { useKeyboardSubmit } from '@/lib/client/hooks/use-keyboard-submit'
import type { JSONContent } from '@tiptap/react'
import { PostContent } from '@/components/public/post-content'
import { Button } from '@/components/ui/button'
import type { EditorDocument, EditorFeatures } from '@/components/ui/rich-text-editor'
import { Skeleton } from '@/components/ui/skeleton'

// The full rich-text editor drags in a heavy chunk (ProseMirror + lowlight
// syntax grammars) that the portal post-detail READ view never needs — the
// author composer only mounts when `isEditing` flips true. Deferring it via
// React.lazy keeps that chunk out of the post-detail route's initial closure.
const LazyRichTextEditor = lazy(() =>
  import('@/components/ui/rich-text-editor').then((m) => ({ default: m.RichTextEditor }))
)

/** Placeholder matching the editor's minHeight so the composer layout stays
 *  stable while the editor chunk streams in. */
function EditorPlaceholder(): React.ReactElement {
  return <Skeleton className="w-full rounded-md" style={{ minHeight: '150px' }} />
}
import { StatusBadge } from '@/components/ui/status-badge'
import type { EditPostInput } from '@/lib/client/mutations'
import type { PublicPostDetailView } from '@/lib/client/queries/portal-detail'
import { SimilarPostsSection } from './similar-posts-section'
import { PostActionsMenu } from './post-actions-menu'
import type { PostId } from '@quackback/ids'
import { InlineModerationActions } from '@/components/shared/inline-moderation-actions'
import {
  AttachFilesButton,
  AttachFilesField,
  LazyPortalOwnerAttachmentsField,
  useAttachFiles,
} from '@/components/ui/lazy-rich-text-editor'
import { attachmentRefusalCodeOf } from '@/lib/shared/files/attachment-refusal'

// Loaded only for a post that has files: the cards and their viewer are not
// part of a post page without any.
const SessionPostAttachments = lazy(() =>
  import('@/components/shared/files/post-attachments').then((m) => ({
    default: m.SessionPostAttachments,
  }))
)

export function PostContentSectionSkeleton(): React.ReactElement {
  return (
    <div className="flex-1 p-6">
      {/* Status badge */}
      <Skeleton className="h-5 w-20 mb-3 rounded-full" />
      {/* Title */}
      <Skeleton className="h-7 w-3/4 mb-4" />
      {/* Content lines */}
      <div className="space-y-2">
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-5/6" />
        <Skeleton className="h-4 w-4/5" />
      </div>
    </div>
  )
}

/** Convert plain text to TipTap JSON format for posts without contentJson */
function getInitialContentJson(post: {
  contentJson: unknown
  content: string
}): JSONContent | null {
  if (post.contentJson) {
    return post.contentJson as JSONContent
  }
  if (post.content) {
    return {
      type: 'doc',
      content: post.content.split('\n').map((line) => ({
        type: 'paragraph',
        content: line ? [{ type: 'text', text: line }] : [],
      })),
    }
  }
  return null
}

interface PostContentSectionProps {
  post: PublicPostDetailView
  currentStatus?: { name: string; color: string | null }
  authorAvatarUrl?: string | null
  // Post actions (optional - only shown to post author)
  canEdit?: boolean
  canDelete?: boolean
  editReason?: string | null
  deleteReason?: string | null
  onDelete?: () => void
  // Inline editing
  isEditing?: boolean
  onEditStart?: () => void
  onEditSave?: (data: EditPostInput) => void
  onEditCancel?: () => void
  onImageUpload?: (file: File) => Promise<string>
  /** When set, the edit attaches files: a signed-in person on the portal. */
  canAttachFiles?: boolean
  /** The last save's error; a refused file is worded under the files. */
  editError?: unknown
  isSaving?: boolean
  /** Editor features for inline editing (defaults to simple user-friendly options) */
  editorFeatures?: EditorFeatures
  canModerate?: boolean
  /** A held post is shown to its author: tell them it waits for review. */
  pendingForAuthor?: boolean
  moderationBusy?: boolean
  onApprove?: () => void
  onReject?: () => void
  /**
   * The post's words as the reader sees them, in their language when the
   * workspace translates feedback posts (TranslatedPostContentSection).
   * Without it the section shows the author's words.
   */
  reading?: PostReading
}

export interface PostReading {
  title: string
  contentJson: unknown
  /** `lang` and `dir` for translated words; nothing on the original. */
  langProps: { lang?: string; dir?: 'ltr' | 'rtl' }
  /** The line under the title (Translated from ..., Show original, Translate). */
  line: React.ReactNode
}

/** Default editor features for end users */
const DEFAULT_USER_EDITOR_FEATURES: EditorFeatures = {
  headings: true,
  images: true,
  videos: true,
  codeBlocks: true,
  bubbleMenu: true,
  slashMenu: true,
  taskLists: true,
  blockquotes: true,
  tables: false,
  dividers: true,
  embeds: false,
  quackbackEmbeds: true,
}

export function PostContentSection({
  post,
  currentStatus,
  authorAvatarUrl: _authorAvatarUrl,
  canEdit,
  canDelete,
  editReason,
  deleteReason,
  onDelete,
  isEditing = false,
  onEditStart,
  onEditSave,
  onEditCancel,
  onImageUpload,
  canAttachFiles = false,
  editError,
  isSaving = false,
  editorFeatures = DEFAULT_USER_EDITOR_FEATURES,
  canModerate = false,
  pendingForAuthor = false,
  moderationBusy = false,
  onApprove,
  onReject,
  reading,
}: PostContentSectionProps): React.ReactElement {
  const intl = useIntl()
  const [editTitle, setEditTitle] = useState(post.title)
  const [editContentJson, setEditContentJson] = useState<JSONContent | null>(
    getInitialContentJson(post)
  )
  const [editMarkdown, setEditMarkdown] = useState(post.content ?? '')
  // The post's files, edited with its words.
  const attach = useAttachFiles(post.attachments)
  const [mediaPending, setMediaPending] = useState(false)
  const { reset: resetAttach, setRefusal: setAttachRefusal } = attach

  useEffect(() => {
    if (isEditing) {
      setEditTitle(post.title)
      setEditContentJson(getInitialContentJson(post))
      setEditMarkdown(post.content ?? '')
      resetAttach()
    }
  }, [isEditing, post.title, post.contentJson])

  useEffect(() => {
    setAttachRefusal(attachmentRefusalCodeOf(editError))
  }, [editError, setAttachRefusal])

  const showActionsMenu = (canEdit || canDelete) && onEditStart && onDelete && !isEditing

  const handleContentChange = useCallback((document: EditorDocument) => {
    setEditContentJson(document.json())
    setEditMarkdown(document.markdown())
  }, [])

  function handleSave(): void {
    if (!editTitle.trim() || !onEditSave || attach.holdSubmit || mediaPending) return

    onEditSave({
      title: editTitle.trim(),
      content: editMarkdown,
      contentJson: editContentJson ?? undefined,
      ...(canAttachFiles && attach.state?.changed ? { attachments: attach.attachments } : {}),
    })
  }

  const handleKeyDown = useKeyboardSubmit(handleSave, onEditCancel)

  const isValid = editTitle.trim().length > 0
  const hasChanges =
    editTitle !== post.title ||
    editMarkdown !== (post.content ?? '') ||
    (canAttachFiles && !!attach.state?.changed)

  // When editing, use a different layout with footer
  if (isEditing) {
    return (
      <div className="flex-1 flex flex-col">
        <div className="flex-1 p-6 pb-4" onKeyDown={handleKeyDown}>
          {/* Header with status */}
          <div className="flex items-start justify-between gap-2 mb-3">
            {currentStatus ? (
              <StatusBadge name={currentStatus.name} color={currentStatus.color} />
            ) : (
              <div />
            )}
          </div>

          {/* Title input */}
          <input
            type="text"
            value={editTitle}
            onChange={(e) => setEditTitle(e.target.value)}
            placeholder={intl.formatMessage({
              id: 'portal.postDetail.edit.titlePlaceholder',
              defaultMessage: 'Title',
            })}
            maxLength={200}
            autoFocus
            disabled={isSaving}
            dir="auto"
            aria-label={intl.formatMessage({
              id: 'portal.postDetail.edit.titleLabel',
              defaultMessage: 'Post title',
            })}
            className="typed-field w-full bg-transparent border-0 outline-none text-xl sm:text-2xl font-semibold text-foreground placeholder:text-muted-foreground placeholder:font-normal caret-primary-ink mb-4"
          />

          {/* Rich text editor — lazy-loaded so its chunk never lands in the
              read-view bundle. Only mounts here inside the isEditing branch. */}
          <Suspense fallback={<EditorPlaceholder />}>
            <LazyRichTextEditor
              parentHandlesModEnter
              value={editContentJson || ''}
              onDocumentChange={handleContentChange}
              placeholder={intl.formatMessage({
                id: 'portal.postDetail.edit.detailsPlaceholder',
                defaultMessage: 'Add more details... Type / for commands',
              })}
              minHeight="150px"
              disabled={isSaving}
              borderless
              toolbarPosition="bottom"
              features={editorFeatures}
              onImageUpload={onImageUpload}
              onVideoUpload={onImageUpload}
              onMediaPendingChange={setMediaPending}
              className="typed-field"
            />
          </Suspense>
          {canAttachFiles && (
            <AttachFilesField
              control={attach}
              Field={LazyPortalOwnerAttachmentsField}
              initial={post.attachments}
              className="mt-4"
            />
          )}
        </div>

        {/* Footer with actions */}
        <div className="flex items-center justify-end gap-2 px-6 py-3 border-t bg-muted/30">
          {canAttachFiles && (
            <AttachFilesButton control={attach} disabled={isSaving} className="me-auto" />
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onEditCancel}
            disabled={isSaving}
          >
            <FormattedMessage id="portal.postDetail.edit.cancel" defaultMessage="Cancel" />
          </Button>
          <Button
            size="sm"
            onClick={handleSave}
            disabled={!isValid || !hasChanges || isSaving || attach.holdSubmit || mediaPending}
          >
            {isSaving ? (
              <FormattedMessage id="portal.postDetail.edit.saving" defaultMessage="Saving..." />
            ) : (
              <FormattedMessage id="portal.postDetail.edit.save" defaultMessage="Save" />
            )}
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div className="flex-1 p-6">
      <div className="flex items-start justify-between gap-2 mb-3">
        {currentStatus ? (
          <StatusBadge name={currentStatus.name} color={currentStatus.color} />
        ) : (
          <div />
        )}
        <div className="size-8 shrink-0">
          {showActionsMenu && (
            <PostActionsMenu
              canEdit={canEdit ?? false}
              canDelete={canDelete ?? false}
              editReason={editReason}
              deleteReason={deleteReason}
              onEdit={onEditStart}
              onDelete={onDelete}
            />
          )}
        </div>
      </div>

      <h1
        className="written text-xl sm:text-2xl font-semibold text-foreground mb-4"
        {...reading?.langProps}
      >
        {reading?.title ?? post.title}
      </h1>
      {reading?.line}

      {post.moderationState === 'pending' && (
        <InlineModerationActions
          pending
          noun="post"
          forAuthor={pendingForAuthor && !canModerate}
          className="mb-4"
          busy={moderationBusy}
          onApprove={canModerate ? onApprove : undefined}
          onReject={canModerate ? onReject : undefined}
        />
      )}

      <div {...reading?.langProps}>
        <PostContent
          content={post.content}
          contentJson={reading ? reading.contentJson : post.contentJson}
          className="written prose prose-sm prose-neutral dark:prose-invert max-w-none text-foreground"
        />
      </div>

      {post.attachments?.length ? (
        <Suspense fallback={null}>
          <SessionPostAttachments
            postId={post.id}
            attachments={post.attachments}
            className="mt-4"
          />
        </Suspense>
      ) : null}

      <SimilarPostsSection postTitle={post.title} currentPostId={post.id as PostId} />
    </div>
  )
}
