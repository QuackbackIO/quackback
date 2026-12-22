import { createId, toUuid } from '@quackback/ids'
import { useCallback, useRef, useState } from 'react'
import { useIntl, FormattedMessage } from 'react-intl'
import { useWidgetAuth } from './widget-auth-provider'
import { RichTextEditor } from '@/components/ui/rich-text-editor'
import { COMMENT_EDITOR_FEATURES } from '@/components/public/comment-editor-features'
import type { TiptapContent } from '@/lib/shared/db-types'
import { shownName } from '@/lib/shared/greeting-name'
import { errorText } from '@/lib/client/error-text'
import { Written } from '@/components/shared/written'
import {
  AttachFilesButton,
  AttachFilesField,
  lazyTray,
  useAttachFiles,
} from '@/components/ui/lazy-rich-text-editor'
import { attachmentRefusalCodeOf } from '@/lib/shared/files/attachment-refusal'

// The tray loads once a file is picked.
const LazyWidgetOwnerAttachmentsField = lazyTray(
  () => import('./widget-owner-attachments-field'),
  'WidgetOwnerAttachmentsField'
)

interface WidgetUser {
  id: string
  name: string
  email: string
  avatarUrl: string | null
}

// The refusal a blocked person gets (person-blocked.ts), matched by its code.
// Kept local so this file loads no extra module.
const isBlockedRefusal = (err: unknown): boolean =>
  (err as { code?: unknown } | null)?.code === 'BLOCKED'
// A private portal's refusal of a visitor it does not let in
// (portal-access-refusal.ts), matched by its code.
const isPortalAccessRefusal = (err: unknown): boolean =>
  (err as { code?: unknown } | null)?.code === 'PORTAL_ACCESS_REQUIRED'

interface WidgetCommentFormProps {
  isIdentified: boolean
  user: WidgetUser | null
  onSubmit: (
    content: string,
    contentJson: TiptapContent | null,
    attachments: Array<{ fileId: string }> | undefined,
    attemptId: string
  ) => Promise<void>
  onImageUpload?: (file: File) => Promise<string>
}

/**
 * Comment composer. Anonymous visitors post with a lazily-minted anonymous
 * session — there is no inline email capture; verified identity comes only
 * from host-app SSO identify (see GH issue #300).
 */
export function WidgetCommentForm({
  isIdentified,
  user,
  onSubmit,
  onImageUpload,
}: WidgetCommentFormProps) {
  const intl = useIntl()
  const attemptId = useRef<string | undefined>(undefined)
  const { ensureSessionThen } = useWidgetAuth()
  const [commentText, setCommentText] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [mediaPending, setMediaPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const editorJsonRef = useRef<TiptapContent | null>(null)
  const [editorResetKey, setEditorResetKey] = useState(0)

  // Only an identified visitor attaches files, never an anonymous one.
  const attach = useAttachFiles()
  const canSubmit = commentText.trim().length > 0 && !attach.holdSubmit && !mediaPending

  const handleSubmit = useCallback(async () => {
    const content = commentText.trim()
    if (!content || isSubmitting || attach.holdSubmit || mediaPending) return

    setIsSubmitting(true)
    setError(null)
    attach.setRefusal(null)

    try {
      await ensureSessionThen(async () => {
        await onSubmit(
          content,
          editorJsonRef.current,
          isIdentified && attach.attachments?.length ? attach.attachments : undefined,
          (attemptId.current ??= toUuid(createId('post_comment')))
        )
        attemptId.current = undefined
        attach.reset()
        setCommentText('')
        editorJsonRef.current = null
        setEditorResetKey((k) => k + 1)
      })
    } catch (err) {
      const refusal = attachmentRefusalCodeOf(err)
      if (refusal) {
        attach.setRefusal(refusal)
        return
      }
      setError(
        isBlockedRefusal(err)
          ? intl.formatMessage({
              id: 'widget.blocked',
              defaultMessage: "You can't post, vote or comment here.",
            })
          : isPortalAccessRefusal(err)
            ? intl.formatMessage({
                id: 'widget.postDetail.commentNoAccess',
                defaultMessage: "You don't have access to comment on this board",
              })
            : errorText(
                err,
                intl.formatMessage({
                  id: 'widget.commentForm.errorPost',
                  defaultMessage: 'Could not post comment. Please try again.',
                })
              )
      )
    } finally {
      setIsSubmitting(false)
    }
  }, [
    commentText,
    isSubmitting,
    mediaPending,
    ensureSessionThen,
    onSubmit,
    intl,
    attach,
    isIdentified,
  ])

  return (
    <div className="mb-3">
      <div
        data-testid="widget-comment-form-editor"
        className="rounded-md border border-border/50 bg-muted/20 px-2.5 py-1.5"
        onKeyDownCapture={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault()
            void handleSubmit()
          }
        }}
      >
        <RichTextEditor
          key={editorResetKey}
          value={commentText}
          className="typed-field"
          borderless
          minHeight="52px"
          features={COMMENT_EDITOR_FEATURES}
          onImageUpload={onImageUpload}
          onVideoUpload={onImageUpload}
          onMediaPendingChange={setMediaPending}
          disabled={isSubmitting}
          placeholder={intl.formatMessage({
            id: 'widget.commentForm.placeholder',
            defaultMessage: 'Write a comment...',
          })}
          onDocumentChange={(document) => {
            editorJsonRef.current = document.json() as TiptapContent
            setCommentText(document.markdown())
          }}
        />
      </div>

      {isIdentified && (
        <AttachFilesField
          control={attach}
          Field={LazyWidgetOwnerAttachmentsField}
          className="mt-1.5"
        />
      )}

      <div className="flex items-center gap-2 mt-1.5">
        <p className="text-xs text-muted-foreground/50 flex-1">
          {isIdentified ? (
            <FormattedMessage
              id="widget.commentForm.postingAs"
              defaultMessage="Posting as {name}"
              values={{ name: <Written>{shownName(user?.name, user?.email)}</Written> }}
            />
          ) : (
            <FormattedMessage
              id="widget.commentForm.postingAnonymously"
              defaultMessage="Posting anonymously"
            />
          )}
        </p>
        {isIdentified && (
          <AttachFilesButton control={attach} disabled={isSubmitting} className="size-7" />
        )}
        <button
          type="button"
          onClick={handleSubmit}
          disabled={isSubmitting || !canSubmit}
          className="px-3 py-1.5 rounded-md bg-primary text-primary-foreground text-xs font-medium hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed transition-colors shrink-0"
        >
          {isSubmitting ? (
            '...'
          ) : (
            <FormattedMessage id="widget.commentForm.post" defaultMessage="Post" />
          )}
        </button>
      </div>

      {error && <p className="text-xs text-destructive mt-1">{error}</p>}
    </div>
  )
}
