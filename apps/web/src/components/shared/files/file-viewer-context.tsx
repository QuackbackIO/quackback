import { createContext, Fragment, useCallback, useState, type ReactNode } from 'react'

export interface ViewerControls {
  compact: boolean
  onJumpToMessage?: (id: string) => void
  onClosed: () => void
}

type RenderViewer = (controls: ViewerControls) => ReactNode

/** A single gallery above the thread, even if its opener scrolls off the list. */
export const ViewerHost = createContext<((render: RenderViewer) => void) | null>(null)

/**
 * Scrolls a conversation message into view by its `data-message-id`, for
 * surfaces whose threads mark their messages that way.
 */
export function scrollToMessage(messageId: string): void {
  requestAnimationFrame(() => {
    document
      .querySelector(`[data-message-id="${CSS.escape(messageId)}"]`)
      ?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  })
}

// Every page mounts this provider. Only a surface that can actually open a
// file needs the viewer's loading, localisation and recovery code.
export function FileViewerProvider({
  children,
  compact = false,
  onJumpToMessage,
}: {
  children: ReactNode
  /** The widget's full-height sheet instead of a dialog. */
  compact?: boolean
  /** Lets the viewer's header jump back to the message a file came from. */
  onJumpToMessage?: (messageId: string) => void
}) {
  const [session, setSession] = useState<{ id: number; render: RenderViewer } | null>(null)
  const show = useCallback((render: RenderViewer) => {
    setSession((current) => ({ id: (current?.id ?? 0) + 1, render }))
  }, [])
  // A previous dialog may finish its close animation after a new open.
  const closed = useCallback(() => {
    setSession((current) => (current === session ? null : current))
  }, [session])
  return (
    <ViewerHost.Provider value={show}>
      {children}
      {session && (
        <Fragment key={session.id}>
          {session.render({ compact, onJumpToMessage, onClosed: closed })}
        </Fragment>
      )}
    </ViewerHost.Provider>
  )
}
