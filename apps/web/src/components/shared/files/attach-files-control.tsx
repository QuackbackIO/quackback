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
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ComponentType,
} from 'react'
import { useIntl } from 'react-intl'
import { cn } from '@/lib/shared/utils'
import type { AttachmentRefusalCode } from '@/lib/shared/files/attachment-refusal'
import type { ConversationAttachment } from '@/lib/shared/conversation/types'
import type {
  OwnerAttachmentsFieldProps,
  OwnerAttachmentsState,
  PickedFiles,
} from './owner-attachments-field'

type FieldComponent = ComponentType<OwnerAttachmentsFieldProps>

const loadField = () => import('./owner-attachments-field')

/** Start fetching the tray: the paperclip does this when pointed at. */
export function preloadAttachTray() {
  loadField().catch(() => {})
}

/**
 * Picked files the tray could not take, because its chunk would not load
 * (after one retry). It says so and holds the submit until they are removed,
 * rather than dropping them without a word. With nothing picked (an edit
 * opened on files it already has) there is nothing to lose: it stays quiet,
 * and the save leaves the files alone.
 */
function TrayUnavailable({ picked, onChange, onDiscard, className }: OwnerAttachmentsFieldProps) {
  const intl = useIntl()
  const held = picked !== null
  useEffect(() => {
    onChange({ attachments: [], uploading: false, hasErrors: held, changed: false })
  }, [onChange, held])
  if (!held) return null
  return (
    <div role="alert" className={cn('flex items-center gap-2 text-xs text-destructive', className)}>
      <span>
        {intl.formatMessage({
          id: 'files.composer.unavailable',
          defaultMessage: "Files can't be added right now. Remove them and try again.",
        })}
      </span>
      <button type="button" className="underline" onClick={onDiscard}>
        {intl.formatMessage({ id: 'files.composer.removeAll', defaultMessage: 'Remove files' })}
      </button>
    </div>
  )
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** A tray from a lazily loaded module, or `TrayUnavailable` when it will not load. */
export function lazyTray<K extends string>(
  loader: () => Promise<Record<K, FieldComponent>>,
  exportName: K
) {
  // A failed download belongs to this attempt. Resolving a module-wide
  // React.lazy to TrayUnavailable would keep it for every future pick.
  let loaded: FieldComponent | undefined
  async function load() {
    try {
      return (await loader())[exportName]
    } catch {
      await wait(1000)
      return (await loader())[exportName]
    }
  }

  return function LazyTray(props: OwnerAttachmentsFieldProps) {
    const [Field, setField] = useState(() => loaded)
    const picked = props.picked !== null
    useEffect(() => {
      if (Field) return
      let current = true
      void load().then(
        (field) => {
          loaded = field
          if (current) setField(() => field)
        },
        () => {
          // A quiet failure on opening an edit must allow its first pick to retry.
          if (current && picked) setField(() => TrayUnavailable)
        }
      )
      return () => {
        current = false
      }
    }, [Field, picked])

    return Field ? <Field {...props} /> : null
  }
}

export const LazyAgentOwnerAttachmentsField = lazyTray(loadField, 'AgentOwnerAttachmentsField')
export const LazyPortalOwnerAttachmentsField = lazyTray(loadField, 'PortalOwnerAttachmentsField')

const idsKey = (attachments: ReadonlyArray<{ fileId?: string }> | null | undefined) =>
  (attachments ?? []).map((a) => a.fileId ?? '').join(',')

/**
 * A composer's files: what was picked, what the field reports, and the
 * server's refusal of the last submit. `reset` empties it after a submit.
 */
export function useAttachFiles(initial?: ConversationAttachment[] | null) {
  const inputRef = useRef<HTMLInputElement>(null)
  // null until the first pick. Keep the tray mounted when the queue drains.
  const [pending, setPending] = useState<PickedFiles[] | null>(null)
  const nextSeq = useRef(0)
  const [state, setState] = useState<OwnerAttachmentsState | null>(null)
  const [refusal, setRefusal] = useState<AttachmentRefusalCode | null>(null)
  const [generation, setGeneration] = useState(0)

  // The owner's files changed on the server (a refetch): open the tray on
  // them, unless this composer has already changed the set. Adjusted during
  // render, as the forms around it adjust to a new post.
  const initialKey = idsKey(initial)
  const [openedOn, setOpenedOn] = useState(initialKey)
  if (openedOn !== initialKey) {
    setOpenedOn(initialKey)
    if (!state?.changed && pending === null) {
      setState(null)
      setGeneration((g) => g + 1)
    }
  }

  const open = useCallback(() => {
    preloadAttachTray()
    inputRef.current?.click()
  }, [])
  const onInputChange = useCallback((e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : []
    e.target.value = ''
    if (files.length === 0) return
    setRefusal(null)
    const pick = { files, seq: ++nextSeq.current }
    setPending((prev) => [...(prev ?? []), pick])
  }, [])
  const onTrayChange = useCallback((next: OwnerAttachmentsState, stagedSeq?: number) => {
    setState(next)
    if (stagedSeq) {
      setPending((prev) => (prev?.[0]?.seq === stagedSeq ? prev.slice(1) : prev))
    }
  }, [])
  const reset = useCallback(() => {
    setPending(null)
    setState(null)
    setRefusal(null)
    setGeneration((g) => g + 1)
  }, [])

  return {
    inputRef,
    open,
    onInputChange,
    picked: pending?.[0] ?? null,
    state,
    onTrayChange,
    refusal,
    setRefusal,
    reset,
    /** A key for the field: a reset mounts a fresh one. */
    fieldKey: generation,
    /** The field is loaded once a file is picked, or for an edit with files. */
    showField: pending !== null || (initial?.length ?? 0) > 0,
    /**
     * Hold the submit: a picked file waits on the tray to load, or is
     * uploading, or failed and must be retried or removed.
     */
    holdSubmit: !!pending?.length || (state?.uploading ?? false) || (state?.hasErrors ?? false),
    /**
     * The files to send, once the set differs from the one the composer
     * opened with: a create's files, or an edit's whole set (so a removed file
     * is dropped). Nothing otherwise, which leaves the owner's files alone,
     * including any added or removed elsewhere meanwhile.
     */
    attachments: state?.changed ? state.attachments : undefined,
  }
}

export type AttachFiles = ReturnType<typeof useAttachFiles>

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
        onChange={control.onTrayChange}
        refusal={control.refusal}
        onDiscard={control.reset}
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
        onPointerEnter={preloadAttachTray}
        onFocus={preloadAttachTray}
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
