/**
 * The files a post or comment composer attaches: the conversation composer's
 * tray and upload hook, for a post or a comment. Loaded only once someone
 * picks a file, or opens an edit of something that already has files (see
 * `attach-files-control.tsx`), so a page that only shows a composer loads
 * none of it.
 *
 * Each ready file is reported up by id; a file still uploading holds the
 * composer's submit, and a failed one stays on its tile and is never sent.
 */
import { useEffect, useRef, useState } from 'react'
import { useIntl } from 'react-intl'
import { ComposerAttachmentTray } from '@/components/shared/composer-attachment-tray'
import {
  useConversationComposerAttachments,
  type ComposerUploadFn,
} from '@/lib/client/hooks/use-conversation-composer-attachments'
import { useAgentFileUpload, usePortalFileUpload } from '@/lib/client/hooks/use-file-upload'
import type { ConversationAttachment } from '@/lib/shared/conversation/types'
import { MAX_OWNER_ATTACHMENTS } from '@/lib/shared/files/file-types'
import type { AttachmentRefusalCode } from '@/lib/shared/files/attachment-refusal'

/** Files picked in the composer, handed over once each; `seq` tells two picks apart. */
export interface PickedFiles {
  files: File[]
  seq: number
}

/** What the composer submits, and whether it may yet. */
export interface OwnerAttachmentsState {
  attachments: Array<{ fileId: string }>
  uploading: boolean
  /** A file failed to upload: retry or remove it before submitting. */
  hasErrors: boolean
  /** The set differs from the one the edit opened with. */
  changed: boolean
}

export interface OwnerAttachmentsFieldProps {
  /** The files an edit opens with. */
  initial?: ConversationAttachment[] | null
  picked: PickedFiles | null
  onChange: (state: OwnerAttachmentsState, stagedSeq?: number) => void
  /** The server's refusal of the last submit, worded under the files. */
  refusal?: AttachmentRefusalCode | null
  /** Drop every picked file (offered when the tray itself cannot load). */
  onDiscard?: () => void
  className?: string
}

const idsOf = (attachments: ReadonlyArray<{ fileId?: string }> | null | undefined) =>
  (attachments ?? []).flatMap((a) => (a.fileId ? [a.fileId] : []))

function RefusalLine({ code }: { code: AttachmentRefusalCode }) {
  const intl = useIntl()
  const text =
    code === 'FILE_EXPIRED'
      ? intl.formatMessage({
          id: 'files.composer.expired',
          defaultMessage: 'A file is no longer available. Attach it again.',
        })
      : code === 'ATTACHMENTS_SIGN_IN'
        ? intl.formatMessage({
            id: 'files.composer.signIn',
            defaultMessage: 'Sign in to attach files.',
          })
        : code === 'TOO_MANY_ATTACHMENTS'
          ? intl.formatMessage(
              { id: 'files.tray.capReached', defaultMessage: 'You can attach up to {max} files' },
              { max: MAX_OWNER_ATTACHMENTS }
            )
          : intl.formatMessage({
              id: 'files.composer.invalid',
              defaultMessage: "A file can't be attached. Remove it and try again.",
            })
  return (
    <p role="alert" className="pt-1.5 text-xs text-destructive">
      {text}
    </p>
  )
}

export function OwnerAttachmentsTray({
  upload,
  initial,
  picked,
  onChange,
  refusal,
  className,
}: OwnerAttachmentsFieldProps & { upload: ComposerUploadFn }) {
  const intl = useIntl()
  const { items, attachments, addFiles, remove, retry, restore, uploading, hasErrors } =
    useConversationComposerAttachments(upload)

  // Until restore takes effect, the empty tray is not a request to remove
  // the existing files. Report the original set for that first render.
  const initialRef = useRef(initial)
  const [openingFiles, setOpeningFiles] = useState(initial?.length ? initial : null)
  useEffect(() => {
    if (!openingFiles) return
    restore(openingFiles)
    setOpeningFiles(null)
  }, [openingFiles, restore])

  // Each pick is added once, in order.
  const lastSeq = useRef(0)
  const [stagedSeq, setStagedSeq] = useState(0)
  useEffect(() => {
    if (!picked || picked.seq === lastSeq.current) return
    lastSeq.current = picked.seq
    void addFiles(picked.files)
    // Report this pick with the render that includes its upload state.
    // The current effect still sees the previous files.
    setStagedSeq(picked.seq)
  }, [picked, addFiles])

  const ids = idsOf(openingFiles ?? attachments).join(',')
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  useEffect(() => {
    const fileIds = ids ? ids.split(',') : []
    onChangeRef.current(
      {
        attachments: fileIds.map((fileId) => ({ fileId })),
        uploading,
        hasErrors,
        changed: ids !== idsOf(initialRef.current).join(','),
      },
      stagedSeq
    )
  }, [ids, uploading, hasErrors, stagedSeq])

  return (
    <div className={className}>
      <ComposerAttachmentTray items={items} onRemove={remove} onRetry={retry} />
      {refusal ? (
        <RefusalLine code={refusal} />
      ) : hasErrors ? (
        <p role="alert" className="pt-1.5 text-xs text-destructive">
          {intl.formatMessage({
            id: 'files.composer.fixFailed',
            defaultMessage: "Retry or remove the files that didn't upload.",
          })}
        </p>
      ) : null}
    </div>
  )
}

/** A teammate in the admin app: uploads as the team. */
export function AgentOwnerAttachmentsField(props: OwnerAttachmentsFieldProps) {
  const { upload } = useAgentFileUpload()
  return <OwnerAttachmentsTray upload={upload} {...props} />
}

/** A signed-in person on the portal (a teammate there too). */
export function PortalOwnerAttachmentsField(props: OwnerAttachmentsFieldProps) {
  const { upload } = usePortalFileUpload()
  return <OwnerAttachmentsTray upload={upload} {...props} />
}

// The tray and upload hook share one chunk with the conversation composers'
// editor presets. This chunk reaches that whole chunk, presets included, so
// the bundler keeps it in one piece: reaching only part of it would split the
// presets into a chunk of their own, one more request on every page with a
// conversation composer.
export {
  CONVERSATION_EDITOR_FEATURES,
  CONVERSATION_NOTE_FEATURES,
  VISITOR_CONVERSATION_FEATURES,
} from '@/components/conversation/conversation-editor-features'
