/**
 * Open file previews from a message's cards, a conversation's
 * file list, a composer tray. Surfaces call `useFileViewer().open(files, i)`
 * with every file of the gallery and the one to show first; the provider,
 * mounted once per app root (inbox, widget, portal), owns the single viewer.
 *
 * The viewer itself is a lazy chunk, and so are its strings: a surface pays
 * for either only once someone opens a file.
 */
import {
  createContext,
  Suspense,
  use,
  useContext,
  useLayoutEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { IntlProvider, useIntl } from 'react-intl'
import {
  DEFAULT_LOCALE,
  isViewerMessage,
  loadViewerMessages,
  normalizeLocale,
  type SupportedLocale,
} from '@/lib/shared/i18n'
import { ViewerHost, type ViewerControls } from './file-viewer-context'
import { Button } from '@/components/ui/button'
import type { FileViewerProps } from './file-viewer'
import type { ViewerFile } from './types'

export interface FileViewerApi {
  /** Show `files[index]`, with the rest of `files` one arrow key away. */
  open: (files: ViewerFile[], index: number) => void
}

// Some galleries refresh their links before passing the files to the host.
export const FileViewerContext = createContext<FileViewerApi | null>(null)

export function useFileViewer(): FileViewerApi {
  const override = useContext(FileViewerContext)
  const show = useContext(ViewerHost)
  return useMemo<FileViewerApi>(
    () =>
      override ?? {
        open(files, index) {
          if (!show || !files.length) return
          const focused = document.activeElement
          const opener =
            focused instanceof HTMLElement && focused !== document.body ? focused : null
          const viewer = loadFileViewer()
          show((controls) => (
            <ViewerSession
              {...controls}
              files={files}
              index={Math.min(Math.max(0, index), files.length - 1)}
              opener={opener}
              popup={opener?.closest('[role="dialog"]') ?? null}
              initial={viewer}
            />
          ))
        },
      },
    [override, show]
  )
}

// Start one request per open. Settle a failed
// request here, even if another file is opened before React reads this one.
// The browser still shares successful imports between opens.
async function loadFileViewer() {
  try {
    return (await import('./file-viewer')).default
  } catch (error) {
    // Avoid logging download URLs or any file metadata.
    console.warn(
      '[file-viewer] Preview module failed to load',
      error instanceof Error ? error.name : 'Error'
    )
    return null
  }
}

// A failed viewer must be dismissible even when the translation download
// is still pending. Keep the result of a missing catalog local to this open.
async function loadPreview(
  viewer: ReturnType<typeof loadFileViewer>,
  locale: SupportedLocale | undefined
) {
  const catalog = locale ? loadViewerMessages(locale).catch(() => undefined) : undefined
  const FileViewer = await viewer
  return { FileViewer, messages: FileViewer ? await catalog : undefined }
}

function ViewerMessages({
  children,
  extra,
}: {
  children: ReactNode
  extra: Record<string, string>
}) {
  const intl = useIntl()
  const pageMessages = intl.messages as Record<string, string>
  const messages = useMemo(() => ({ ...pageMessages, ...extra }), [pageMessages, extra])
  return (
    <IntlProvider
      locale={intl.locale}
      defaultLocale={intl.defaultLocale}
      messages={messages}
      onError={intl.onError}
    >
      {children}
    </IntlProvider>
  )
}

function ViewerSession({
  initial,
  popup,
  ...props
}: ViewerControls &
  Pick<FileViewerProps, 'files' | 'index' | 'opener'> & {
    popup: Element | null
    initial: ReturnType<typeof loadFileViewer>
  }) {
  const [open, setOpen] = useState(true)
  const [viewer, setViewer] = useState(initial)
  const intl = useIntl()
  const locale = normalizeLocale(intl.locale) ?? DEFAULT_LOCALE
  // A page that already holds the viewer strings has nothing more to load.
  const needed =
    locale !== DEFAULT_LOCALE && !Object.keys(intl.messages).some(isViewerMessage)
      ? locale
      : undefined
  const preview = useMemo(() => loadPreview(viewer, needed), [viewer, needed])
  // Keep the native dialog visible and dismissible while a retry suspends.
  const [retrying, startRetry] = useTransition()

  // An editor can disappear on Back without unmounting the shared host.
  // End its preview even when the download or a retry is still in flight.
  const { onClosed } = props
  useLayoutEffect(() => {
    if (!popup) return
    if (!popup.isConnected) {
      onClosed()
      return
    }
    const observer = new MutationObserver(() => {
      if (!popup.isConnected) onClosed()
    })
    observer.observe(popup.ownerDocument, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [popup, onClosed])

  return (
    <Suspense fallback={popup ? <PendingPreview onCancel={onClosed} /> : null}>
      <SessionViewer
        {...props}
        popup={popup}
        preview={preview}
        open={open}
        onClose={() => setOpen(false)}
        retrying={retrying}
        onRetry={() => startRetry(() => setViewer(loadFileViewer()))}
      />
    </Suspense>
  )
}

// Before the first download settles there is no viewer dialog to receive
// Escape. Cancel this open instead of letting the parent discard its draft.
function PendingPreview({ onCancel }: { onCancel: () => void }) {
  useLayoutEffect(() => {
    function cancel(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onCancel()
    }
    window.addEventListener('keydown', cancel, true)
    return () => window.removeEventListener('keydown', cancel, true)
  }, [onCancel])
  return null
}

function SessionViewer({
  popup,
  preview,
  retrying,
  onRetry,
  ...props
}: FileViewerProps & {
  popup: Element | null
  preview: ReturnType<typeof loadPreview>
  retrying: boolean
  onRetry: () => void
}) {
  const { FileViewer, messages } = use(preview)
  if (popup && !popup.isConnected) return null
  if (FileViewer) {
    const file = <FileViewer {...props} />
    return messages ? <ViewerMessages extra={messages}>{file}</ViewerMessages> : file
  }
  const unavailable = (
    <ViewerUnavailable
      file={props.files[props.index]!}
      retrying={retrying}
      onRetry={onRetry}
      onDismiss={() => {
        props.onClose()
        props.onClosed?.()
        props.opener?.focus()
      }}
    />
  )
  // A parent modal hides everything outside its popup from assistive
  // technology. Keep recovery in the same accessible subtree as the tile.
  return popup ? createPortal(unavailable, popup) : unavailable
}

// A missing chunk must not take the thread or its unsent reply with it.
// Use a native modal here so recovery works without fetching more code or
// pulling the viewer's dialog library into every embedded widget.
function ViewerUnavailable({
  file,
  retrying,
  onRetry,
  onDismiss,
}: {
  file: ViewerFile
  retrying: boolean
  onRetry: () => void
  onDismiss: () => void
}) {
  const intl = useIntl()
  const title = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const modal = dialog.current!
    modal.showModal()
    // Let the browser cancel this dialog. The underlying editor listens
    // for Escape too, and must not close or discard its pending upload.
    function keepEscapeInPreview(event: KeyboardEvent) {
      // Tabbing past the last control can leave focus on the document.
      // Escape still belongs to the connected native modal in that case.
      if (event.key === 'Escape' && modal.open && modal.isConnected) event.stopPropagation()
    }
    window.addEventListener('keydown', keepEscapeInPreview, true)
    return () => {
      window.removeEventListener('keydown', keepEscapeInPreview, true)
      modal.close()
    }
  }, [])
  function dismiss() {
    // Release the native modal before moving focus back into the thread.
    dialog.current?.close()
    onDismiss()
  }
  return (
    <dialog
      ref={dialog}
      aria-labelledby={title}
      className="fixed inset-0 m-auto w-full max-w-[min(24rem,calc(100%-2rem))] rounded-panel border bg-background p-6 text-foreground shadow-md backdrop:bg-black/50"
      onCancel={(event) => {
        event.preventDefault()
        dismiss()
      }}
    >
      <h2 id={title} className="truncate font-semibold">
        {file.name}
      </h2>
      <p
        key={retrying ? 'pending' : 'failed'}
        role={retrying ? undefined : 'alert'}
        className="mt-2 text-sm text-muted-foreground"
      >
        {intl.formatMessage({
          id: 'files.previewFailed',
          defaultMessage: "This file can't be previewed",
        })}
      </p>
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <Button type="button" variant="ghost" onClick={dismiss}>
          {intl.formatMessage({ id: 'ui.close', defaultMessage: 'Close' })}
        </Button>
        <Button
          type="button"
          onClick={onRetry}
          disabled={retrying}
          focusableWhenDisabled
          aria-busy={retrying}
        >
          {retrying && (
            <span
              aria-hidden="true"
              className="size-3 animate-spin rounded-full border-2 border-current border-t-transparent motion-reduce:animate-none"
            />
          )}
          {intl.formatMessage({ id: 'files.tray.retry', defaultMessage: 'Retry' })}
        </Button>
      </div>
    </dialog>
  )
}
