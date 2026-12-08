/**
 * The part of a post or comment composer's file picker that is always there:
 * a paperclip button and a hidden file input. Everything else (the tray, the
 * upload, progress and errors) is `owner-attachments-field.tsx`, loaded once
 * a file is picked or an edit opens on something that already has files.
 *
 * The icon is drawn here rather than imported: each heroicon is its own
 * chunk, and none of the pages with these composers loads this one.
 */
import {
  Suspense,
  useCallback,
  useRef,
  useState,
  type ChangeEvent,
  type ComponentType,
} from 'react'
import { useIntl } from 'react-intl'
import { cn } from '@/lib/shared/utils'
import { lazyOptional } from '@/lib/client/lazy-with-preload'
import type { AttachmentRefusalCode } from '@/lib/shared/files/attachment-refusal'
import type { ConversationAttachment } from '@/lib/shared/conversation/types'
import type {
  OwnerAttachmentsFieldProps,
  OwnerAttachmentsState,
  PickedFiles,
} from './owner-attachments-field'

const loadField = () => import('./owner-attachments-field')
export const LazyAgentOwnerAttachmentsField = lazyOptional(loadField, 'AgentOwnerAttachmentsField')
export const LazyPortalOwnerAttachmentsField = lazyOptional(
  loadField,
  'PortalOwnerAttachmentsField'
)

/**
 * A composer's files: what was picked, what the field reports, and the
 * server's refusal of the last submit. `reset` empties it after a submit.
 */
export function useAttachFiles(initial?: ConversationAttachment[] | null) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [picked, setPicked] = useState<PickedFiles | null>(null)
  const [state, setState] = useState<OwnerAttachmentsState | null>(null)
  const [refusal, setRefusal] = useState<AttachmentRefusalCode | null>(null)
  const [generation, setGeneration] = useState(0)

  const open = useCallback(() => inputRef.current?.click(), [])
  const onInputChange = useCallback((e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : []
    e.target.value = ''
    if (files.length === 0) return
    setRefusal(null)
    setPicked((prev) => ({ files, seq: (prev?.seq ?? 0) + 1 }))
  }, [])
  const reset = useCallback(() => {
    setPicked(null)
    setState(null)
    setRefusal(null)
    setGeneration((g) => g + 1)
  }, [])

  return {
    inputRef,
    open,
    onInputChange,
    picked,
    state,
    setState,
    refusal,
    setRefusal,
    reset,
    /** A key for the field: a reset mounts a fresh one. */
    fieldKey: generation,
    /** The field is loaded once a file is picked, or for an edit with files. */
    showField: picked !== null || (initial?.length ?? 0) > 0,
    /** Hold the submit while a file uploads. */
    uploading: state?.uploading ?? false,
    /**
     * For a create: the files, or nothing. For an edit: the whole set once
     * the field is showing, so a removed file is dropped; nothing otherwise,
     * which leaves the files alone.
     */
    attachments: state?.attachments,
  }
}

export type AttachFiles = ReturnType<typeof useAttachFiles>

type FieldComponent = ComponentType<OwnerAttachmentsFieldProps>

/** The tray, once there is something to show: picked files, or an edit's files. */
export function AttachFilesField({
  control,
  Field,
  initial,
  className,
}: {
  control: AttachFiles
  /** One of the lazy fields above (or the widget's). */
  Field: FieldComponent
  initial?: ConversationAttachment[] | null
  className?: string
}) {
  if (!control.showField) return null
  return (
    <Suspense fallback={null}>
      <Field
        key={control.fieldKey}
        initial={initial}
        picked={control.picked}
        onChange={control.setState}
        refusal={control.refusal}
        className={className}
      />
    </Suspense>
  )
}

/** The paperclip and the hidden input it opens. */
export function AttachFilesButton({
  control,
  disabled,
  className,
}: {
  control: AttachFiles
  disabled?: boolean
  className?: string
}) {
  const intl = useIntl()
  return (
    <>
      <input
        ref={control.inputRef}
        type="file"
        multiple
        hidden
        data-testid="attach-files-input"
        onChange={control.onInputChange}
      />
      <button
        type="button"
        onClick={control.open}
        disabled={disabled}
        aria-label={intl.formatMessage({
          id: 'files.composer.attach',
          defaultMessage: 'Attach files',
        })}
        className={cn(
          'inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40',
          className
        )}
      >
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className="size-4">
          <path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M18.97 3.659a2.25 2.25 0 0 0-3.182 0l-10.94 10.94a3.75 3.75 0 1 0 5.304 5.303l7.693-7.693a.75.75 0 0 1 1.06 1.06l-7.693 7.693a5.25 5.25 0 1 1-7.424-7.424l10.939-10.94a3.75 3.75 0 1 1 5.303 5.304L9.097 18.835l-.008.008-.007.007-.002.002-.003.002A2.25 2.25 0 0 1 5.91 15.66l7.81-7.81a.75.75 0 0 1 1.061 1.06l-7.81 7.81a.75.75 0 0 0 1.054 1.068L18.97 6.84a2.25 2.25 0 0 0 0-3.182Z"
          />
        </svg>
      </button>
    </>
  )
}
