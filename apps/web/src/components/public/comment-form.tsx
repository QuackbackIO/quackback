import { Suspense, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { useQueryClient, type UseMutationResult } from '@tanstack/react-query'
import { commentSchema } from '@/lib/shared/schemas/comments'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { StatusBadge } from '@/components/ui/status-badge'
import { CheckIcon, LockClosedIcon } from '@heroicons/react/24/solid'
import { signOut } from '@/lib/client/auth-client'
import { removeViewerScopedPortalQueries } from '@/lib/client/queries/portal'
import { useRouter } from '@tanstack/react-router'
import { useAuthBroadcast } from '@/lib/client/hooks/use-auth-broadcast'
import { cn } from '@/lib/shared/utils'
import {
  DeferredRichTextEditor,
  AttachFilesButton,
  AttachFilesField,
  LazyAgentOwnerAttachmentsField,
  LazyPortalOwnerAttachmentsField,
  useAttachFiles,
} from '@/components/ui/lazy-rich-text-editor'
import type { EditorDocument } from '@/components/ui/rich-text-editor'
import { COMMENT_EDITOR_FEATURES } from './comment-editor-features'
import type { TiptapContent } from '@/lib/shared/db-types'
import { createId, toUuid, type PostId, type PostCommentId } from '@quackback/ids'
import { useSessionContext } from '@/lib/client/hooks/use-root-context'
import { shownName } from '@/lib/shared/greeting-name'
import { errorText } from '@/lib/client/error-text'
import { lazyOptional } from '@/lib/client/lazy-with-preload'
import { attachmentRefusalCodeOf } from '@/lib/shared/files/attachment-refusal'

// "Notify N followers", loaded once a teammate picks a status.
const CommentFormNotify = lazyOptional(() => import('./comment-form-notify'), 'CommentFormNotify')

// The refusal a blocked person gets (person-blocked.ts), matched by its code.
// Kept local so this file loads no extra module.
const isBlockedRefusal = (err: unknown): boolean =>
  (err as { code?: unknown } | null)?.code === 'BLOCKED'

/** The schema's message for a comment it refuses, or null when it is valid. */
function contentProblem(content: string): string | null {
  const result = commentSchema.shape.content.safeParse(content)
  return result.success ? null : (result.error.issues[0]?.message ?? null)
}

/**
 * The editor's field, with the label, ids and message the shared form
 * components give a field. The form holds a single value, so it keeps it in
 * plain state rather than loading a form library onto every post page.
 */
function CommentField({
  label,
  error,
  controlClassName,
  messageClassName,
  onKeyDownCapture,
  children,
}: {
  label: string
  error: string | null
  controlClassName?: string
  messageClassName?: string
  onKeyDownCapture: (e: KeyboardEvent<HTMLDivElement>) => void
  children: ReactNode
}) {
  const id = useId()
  const formItemId = `${id}-form-item`
  const formDescriptionId = `${id}-form-item-description`
  const formMessageId = `${id}-form-item-message`
  return (
    <div data-slot="form-item" className="grid gap-2">
      <Label
        data-slot="form-label"
        data-error={!!error}
        className="data-[error=true]:text-destructive sr-only"
        htmlFor={formItemId}
      >
        {label}
      </Label>
      <div
        data-testid="comment-form-editor"
        className={controlClassName}
        onKeyDownCapture={onKeyDownCapture}
        data-slot="form-control"
        id={formItemId}
        aria-describedby={error ? `${formDescriptionId} ${formMessageId}` : formDescriptionId}
        aria-invalid={!!error}
      >
        {children}
      </div>
      {error && (
        <p
          data-slot="form-message"
          id={formMessageId}
          className={cn('text-destructive text-sm', messageClassName)}
        >
          {error}
        </p>
      )}
    </div>
  )
}

export type CreateCommentMutation = UseMutationResult<
  unknown,
  Error,
  {
    attemptId?: string
    content: string
    contentJson?: TiptapContent | null
    parentId?: string | null
    postId: string
    authorName?: string | null
    authorEmail?: string | null
    principalId?: string | null
    statusId?: string | null
    isPrivate?: boolean
    /** With a status change: false tells no follower. */
    notifySubscribers?: boolean
    /** Files to attach, by id. */
    attachments?: Array<{ fileId: string }>
  }
>

/**
 * Where a signed-in commenter's files upload: the admin app's team endpoint,
 * or the portal's. Absent: no attaching.
 */
export type AttachFrom = 'agent' | 'portal'

export const attachFieldFor = (from: AttachFrom) =>
  from === 'agent' ? LazyAgentOwnerAttachmentsField : LazyPortalOwnerAttachmentsField

interface CommentFormProps {
  postId: PostId
  parentId?: PostCommentId
  onSuccess?: () => void
  onCancel?: () => void
  user?: { name: string | null; email: string; principalId?: string }
  /** React Query mutation for creating comments with optimistic updates */
  createComment?: CreateCommentMutation
  /** Available statuses for status change selector (admin only) */
  statuses?: Array<{ id: string; name: string; color: string }>
  /** Current post status ID */
  currentStatusId?: string | null
  /** Whether the current user is a team member (enables status selector and private toggle) */
  isTeamMember?: boolean
  /** Default the private toggle to on (e.g. replying to a private comment) */
  defaultPrivate?: boolean
  /** When set, the comment editor exposes image insert (toolbar, slash, paste, drop). */
  onImageUpload?: (file: File) => Promise<string>
  /** When set, a signed-in commenter may attach files. */
  attachFrom?: AttachFrom
}

export function CommentForm({
  postId,
  parentId,
  onSuccess,
  onCancel,
  user,
  createComment,
  statuses,
  currentStatusId,
  isTeamMember,
  defaultPrivate,
  onImageUpload,
  attachFrom,
}: CommentFormProps) {
  const intl = useIntl()
  const router = useRouter()
  const queryClient = useQueryClient()
  const session = useSessionContext()
  const [error, setError] = useState<string | null>(null)
  const [selectedStatusId, setSelectedStatusIdState] = useState<string | null>(null)
  // "Notify N followers", ticked again whenever a status is picked.
  const [notify, setNotify] = useState(true)
  function setSelectedStatusId(next: string | null) {
    setSelectedStatusIdState(next)
    setNotify(true)
  }
  const [statusPopoverOpen, setStatusPopoverOpen] = useState(false)
  const [isPrivate, setIsPrivate] = useState(defaultPrivate ?? false)

  // Get user from session
  // Note: principalId is only available from the server-provided `user` prop, not from client session
  const effectiveUser = session?.user
    ? {
        name: shownName(session.user.name, session.user.email),
        email: session.user.email,
        principalId: user?.principalId,
      }
    : user

  // Listen for auth success to refetch session (no page reload)
  useAuthBroadcast({
    onSuccess: () => {
      router.invalidate()
    },
  })

  // The comment's markdown as of the last submit attempt, and the schema's
  // message for it.
  const [content, setContent] = useState('')
  const [contentError, setContentError] = useState<string | null>(null)

  // What the editor holds. Typing keeps it here rather than in state, so a
  // keystroke never re-renders the form around the editor, and serializes
  // nothing: the form takes the markdown when the comment is submitted. After
  // a submit attempt the form validates on change, so from then on each change
  // also reaches the field and its validation message follows the text.
  const editorDocumentRef = useRef<EditorDocument | null>(null)
  const attemptId = useRef<string | undefined>(undefined)
  const submittedRef = useRef(false)

  function recordEditorChange(document: EditorDocument) {
    editorDocumentRef.current = document
    if (submittedRef.current) {
      const markdown = document.markdown()
      setContent(markdown)
      setContentError(contentProblem(markdown))
    }
  }

  const attach = useAttachFiles()
  const [mediaPending, setMediaPending] = useState(false)

  function submit() {
    if (attach.holdSubmit || mediaPending) return
    submittedRef.current = true
    const markdown = editorDocumentRef.current?.markdown() ?? ''
    const problem = contentProblem(markdown)
    setContent(markdown)
    setContentError(problem)
    if (!problem) onSubmit(markdown)
  }

  function submitOnModEnter(e: KeyboardEvent<HTMLDivElement>) {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault()
      submit()
    }
  }

  const fieldLabel = intl.formatMessage({
    id: 'portal.commentForm.labelSrOnly',
    defaultMessage: 'Your comment',
  })

  // Bumping the key on submit force-remounts the editor with a fresh doc.
  // Resetting `content` to '' would clear via value-sync,
  // but TipTap's empty-doc model leaves a stale `<p></p>` node that traps
  // the cursor mid-edit; remount is the cleanest reset.
  const [editorResetKey, setEditorResetKey] = useState(0)

  const isSubmitting = createComment?.isPending ?? false
  const selectedStatus = statuses?.find((s) => s.id === selectedStatusId) ?? null
  const currentStatus = statuses?.find((s) => s.id === currentStatusId) ?? null
  const showStatusSelector = isTeamMember && !parentId && statuses && statuses.length > 0

  const isPrivateLocked = defaultPrivate === true

  function privateTooltipText(): string {
    if (isPrivateLocked)
      return intl.formatMessage({
        id: 'portal.commentForm.privateLockedTooltip',
        defaultMessage: 'Replies to private comments are always private',
      })
    if (isPrivate)
      return intl.formatMessage({
        id: 'portal.commentForm.privateOnTooltip',
        defaultMessage: 'Only visible to team members',
      })
    return intl.formatMessage({
      id: 'portal.commentForm.privateOffTooltip',
      defaultMessage: 'Make this comment private (team-only)',
    })
  }

  function onSubmit(markdown: string) {
    setError(null)

    if (!createComment) {
      setError(
        intl.formatMessage({
          id: 'portal.commentForm.errorPost',
          defaultMessage: 'Failed to post comment',
        })
      )
      return
    }

    createComment.mutate(
      {
        attemptId: (attemptId.current ??= toUuid(createId('post_comment'))),
        content: markdown.trim(),
        contentJson: (editorDocumentRef.current?.json() ?? null) as TiptapContent | null,
        parentId: parentId || null,
        postId,
        authorName: effectiveUser?.name || null,
        authorEmail: effectiveUser?.email || null,
        principalId: effectiveUser?.principalId || null,
        statusId: selectedStatusId,
        isPrivate: isPrivate,
        ...(selectedStatusId ? { notifySubscribers: notify } : {}),
        ...(attach.attachments?.length ? { attachments: attach.attachments } : {}),
      },
      {
        onSuccess: () => {
          attemptId.current = undefined
          attach.reset()
          setContent('')
          setContentError(null)
          editorDocumentRef.current = null
          submittedRef.current = false
          setEditorResetKey((k) => k + 1)
          setSelectedStatusId(null)
          onSuccess?.()
        },
        onError: (err) => {
          const refusal = attachmentRefusalCodeOf(err)
          attach.setRefusal(refusal)
          if (refusal) return
          setError(
            isBlockedRefusal(err)
              ? intl.formatMessage({
                  id: 'portal.blocked',
                  defaultMessage: "You can't post, vote or comment here.",
                })
              : errorText(
                  err,
                  intl.formatMessage({
                    id: 'portal.commentForm.errorPost',
                    defaultMessage: 'Failed to post comment',
                  })
                )
          )
        },
      }
    )
  }

  // If not authenticated and the form was rendered (allowCommenting=true from parent),
  // show the form for anonymous commenting. The anonymous session is created on submit.
  // Only show sign-in prompt if the parent explicitly didn't render a form (this code
  // path is reached only for edge cases — normally CommentThread handles the locked state).
  const isAnonymousCommenter = !effectiveUser || session?.user?.principalType === 'anonymous'
  // Only a signed-in commenter attaches files.
  const AttachField = attachFrom && !isAnonymousCommenter ? attachFieldFor(attachFrom) : null

  // Team member composer: unified card with toolbar
  if (showStatusSelector) {
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <div className="rounded-lg border border-border/50 bg-background overflow-hidden focus-within:border-border focus-within:ring-1 focus-within:ring-ring/20 transition-colors">
          {/* Textarea area */}
          <CommentField
            label={fieldLabel}
            error={contentError}
            controlClassName="px-3 py-2"
            messageClassName="px-3"
            onKeyDownCapture={submitOnModEnter}
          >
            <DeferredRichTextEditor
              editorKey={editorResetKey}
              value={content}
              className="typed-field"
              borderless
              toolbarPosition="bottom"
              minHeight="72px"
              disabled={isSubmitting}
              features={COMMENT_EDITOR_FEATURES}
              onImageUpload={onImageUpload}
              onVideoUpload={onImageUpload}
              onMediaPendingChange={setMediaPending}
              placeholder={intl.formatMessage({
                id: 'portal.commentForm.placeholder',
                defaultMessage: 'Write a comment...',
              })}
              onDocumentChange={recordEditorChange}
            />
          </CommentField>

          {AttachField && (
            <AttachFilesField control={attach} Field={AttachField} className="px-3 pb-2" />
          )}

          {error && <p className="text-sm text-destructive px-3 pb-1">{error}</p>}

          {/* Toolbar footer */}
          <div className="flex items-center gap-2 border-t border-border/30 bg-muted/20 px-3 py-2">
            {/* Left: Identity */}
            <p className="text-xs text-muted-foreground me-auto truncate">
              <span className="font-medium text-foreground">
                {effectiveUser?.name ||
                  effectiveUser?.email ||
                  intl.formatMessage({
                    id: 'portal.commentForm.authorFallback',
                    defaultMessage: 'Anonymous',
                  })}
              </span>
            </p>

            {/* Status selector */}
            <Popover open={statusPopoverOpen} onOpenChange={setStatusPopoverOpen}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs transition-colors',
                    'hover:bg-muted/80',
                    selectedStatus
                      ? 'bg-muted/60 border border-border/50'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  {selectedStatus ? (
                    <>
                      <StatusBadge name={selectedStatus.name} color={selectedStatus.color} />
                      <button
                        type="button"
                        className="ms-0.5 text-muted-foreground hover:text-foreground"
                        onClick={(e) => {
                          e.stopPropagation()
                          setSelectedStatusId(null)
                        }}
                      >
                        &times;
                      </button>
                    </>
                  ) : (
                    <>
                      <span
                        className="size-1.5 rounded-full shrink-0"
                        style={{ backgroundColor: currentStatus?.color ?? '#94a3b8' }}
                      />
                      <span dir="auto">
                        {currentStatus?.name ??
                          intl.formatMessage({
                            id: 'portal.commentForm.noStatus',
                            defaultMessage: 'No status',
                          })}
                      </span>
                    </>
                  )}
                </button>
              </PopoverTrigger>
              <PopoverContent className="w-44 p-1" align="end">
                <div className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
                  {intl.formatMessage({
                    id: 'portal.commentForm.updateStatus',
                    defaultMessage: 'Update status',
                  })}
                </div>
                {statuses.map((status) => {
                  const isCurrent = status.id === currentStatusId
                  const isSelected = status.id === selectedStatusId
                  return (
                    <button
                      key={status.id}
                      type="button"
                      onClick={() => {
                        setSelectedStatusId(isCurrent ? null : status.id)
                        setStatusPopoverOpen(false)
                      }}
                      className={cn(
                        'w-full flex items-center gap-2 px-2 py-1.5 rounded-sm text-xs transition-colors',
                        'hover:bg-muted/50',
                        isSelected && 'bg-muted/40'
                      )}
                    >
                      <span
                        className="size-2 rounded-full shrink-0"
                        style={{ backgroundColor: status.color }}
                      />
                      <span dir="auto" className="flex-1 text-start">
                        {status.name}
                      </span>
                      {isCurrent && !isSelected && (
                        <span className="text-muted-foreground text-xs">
                          <FormattedMessage
                            id="portal.commentForm.currentStatus"
                            defaultMessage="current"
                          />
                        </span>
                      )}
                      {isSelected && <CheckIcon className="size-3.5 text-primary-ink shrink-0" />}
                    </button>
                  )
                })}
                {selectedStatusId && (
                  <>
                    <div className="my-1 border-t border-border/30" />
                    <button
                      type="button"
                      className="w-full text-start px-2 py-1.5 text-xs rounded-sm hover:bg-muted/50 transition-colors text-muted-foreground"
                      onClick={() => {
                        setSelectedStatusId(null)
                        setStatusPopoverOpen(false)
                      }}
                    >
                      {intl.formatMessage({
                        id: 'portal.commentForm.clearStatusChange',
                        defaultMessage: 'Clear status change',
                      })}
                    </button>
                  </>
                )}
              </PopoverContent>
            </Popover>

            {/* Notify followers of the status change: one email, with the comment */}
            {selectedStatus && (
              <Suspense fallback={null}>
                <CommentFormNotify postId={postId} checked={notify} onCheckedChange={setNotify} />
              </Suspense>
            )}

            {/* Private toggle */}
            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={() => setIsPrivate(!isPrivate)}
                    disabled={isPrivateLocked}
                    className={cn(
                      'inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs transition-colors',
                      isPrivate
                        ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                        : 'text-muted-foreground hover:text-foreground hover:bg-muted/80',
                      isPrivateLocked && 'opacity-70 cursor-not-allowed'
                    )}
                  >
                    <LockClosedIcon className="h-3 w-3" />
                    {intl.formatMessage({
                      id: 'portal.commentForm.private',
                      defaultMessage: 'Private',
                    })}
                  </button>
                </TooltipTrigger>
                <TooltipContent>{privateTooltipText()}</TooltipContent>
              </Tooltip>
            </TooltipProvider>

            {AttachField && (
              <AttachFilesButton control={attach} disabled={isSubmitting} className="size-7" />
            )}

            {/* Submit */}
            {onCancel && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={onCancel}
                disabled={isSubmitting}
                className="h-7 text-xs"
              >
                {intl.formatMessage({
                  id: 'portal.commentForm.cancel',
                  defaultMessage: 'Cancel',
                })}
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              disabled={isSubmitting || attach.holdSubmit || mediaPending}
              className="h-7 text-xs"
              onClick={submit}
            >
              {isSubmitting
                ? intl.formatMessage({
                    id: 'portal.commentForm.submitting',
                    defaultMessage: 'Posting...',
                  })
                : selectedStatus
                  ? intl.formatMessage(
                      {
                        id: 'portal.commentForm.submitWithStatus',
                        defaultMessage: 'Comment & mark {statusName}',
                      },
                      { statusName: selectedStatus.name }
                    )
                  : intl.formatMessage({
                      id: 'portal.commentForm.submit',
                      defaultMessage: 'Comment',
                    })}
            </Button>
          </div>
        </div>
      </form>
    )
  }

  // Default composer for non-team-members / replies
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
      className="space-y-4"
    >
      <CommentField label={fieldLabel} error={contentError} onKeyDownCapture={submitOnModEnter}>
        <DeferredRichTextEditor
          editorKey={editorResetKey}
          value={content}
          className="typed-field"
          minHeight="80px"
          disabled={isSubmitting}
          features={COMMENT_EDITOR_FEATURES}
          onImageUpload={onImageUpload}
          onVideoUpload={onImageUpload}
          onMediaPendingChange={setMediaPending}
          placeholder={intl.formatMessage({
            id: 'portal.commentForm.placeholder',
            defaultMessage: 'Write a comment...',
          })}
          onDocumentChange={recordEditorChange}
        />
      </CommentField>

      {AttachField && <AttachFilesField control={attach} Field={AttachField} />}

      {error && <p className="text-sm text-destructive">{error}</p>}

      <div className="flex items-center justify-end gap-2">
        <p className="text-xs text-muted-foreground me-auto">
          {isAnonymousCommenter ? (
            intl.formatMessage({
              id: 'portal.commentForm.postingAnonymously',
              defaultMessage: 'Posting anonymously',
            })
          ) : (
            <>
              {intl.formatMessage(
                { id: 'portal.commentForm.postingAs', defaultMessage: 'Posting as {name}' },
                {
                  name: (
                    <span className="font-medium text-foreground">
                      {shownName(effectiveUser?.name, effectiveUser?.email)}
                    </span>
                  ),
                }
              )}
              {' ('}
              <button
                type="button"
                className="text-primary-ink hover:underline"
                onClick={() => {
                  signOut({
                    fetchOptions: {
                      onSuccess: () => {
                        removeViewerScopedPortalQueries(queryClient)
                        router.invalidate()
                      },
                    },
                  })
                }}
              >
                {intl.formatMessage({
                  id: 'portal.commentForm.signOut',
                  defaultMessage: 'sign out',
                })}
              </button>
              {')'}
            </>
          )}
        </p>
        {AttachField && <AttachFilesButton control={attach} disabled={isSubmitting} />}
        {onCancel && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onCancel}
            disabled={isSubmitting}
          >
            {intl.formatMessage({ id: 'portal.commentForm.cancel', defaultMessage: 'Cancel' })}
          </Button>
        )}
        {/* Private toggle for team members */}
        {isTeamMember && (
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant={isPrivate ? 'default' : 'ghost'}
                  size="sm"
                  onClick={() => setIsPrivate(!isPrivate)}
                  disabled={isPrivateLocked}
                  className={cn(
                    isPrivate
                      ? 'bg-amber-500 hover:bg-amber-600 text-white border-0 gap-1.5'
                      : 'text-muted-foreground gap-1.5',
                    isPrivateLocked && 'opacity-70 cursor-not-allowed'
                  )}
                >
                  <LockClosedIcon className="h-3.5 w-3.5" />
                  {intl.formatMessage({
                    id: 'portal.commentForm.private',
                    defaultMessage: 'Private',
                  })}
                </Button>
              </TooltipTrigger>
              <TooltipContent>{privateTooltipText()}</TooltipContent>
            </Tooltip>
          </TooltipProvider>
        )}
        <Button
          type="button"
          size="sm"
          disabled={isSubmitting || attach.holdSubmit || mediaPending}
          onClick={submit}
        >
          {isSubmitting
            ? intl.formatMessage({
                id: 'portal.commentForm.submitting',
                defaultMessage: 'Posting...',
              })
            : parentId
              ? intl.formatMessage({ id: 'portal.commentForm.reply', defaultMessage: 'Reply' })
              : intl.formatMessage({
                  id: 'portal.commentForm.submit',
                  defaultMessage: 'Comment',
                })}
        </Button>
      </div>
    </form>
  )
}
