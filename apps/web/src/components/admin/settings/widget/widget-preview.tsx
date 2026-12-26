import { useEffect, useRef, useState } from 'react'
import { useIntl } from 'react-intl'
import {
  createLauncher,
  type LauncherHandle,
} from '../../../../../../../packages/widget/src/core/launcher'
import { createReplyPreviewCard } from '../../../../../../../packages/widget/src/core/reply-preview-card'
import { cn } from '@/lib/shared/utils'
import type { LauncherScene } from './preview-scene'

type PreviewServerTheme = {
  theme?: {
    lightPrimary?: string
    lightPrimaryForeground?: string
    darkPrimary?: string
    darkPrimaryForeground?: string
  }
}

export type PreviewPalette = { primary: string; background: string }

interface WidgetPreviewProps {
  /** The colours the embedded document actually uses, including custom CSS. */
  onPalette?: (palette: PreviewPalette) => void
  position: 'bottom-right' | 'bottom-left'
  /** Launcher button label — the trigger renders as a pill when set. */
  label?: string
  /** Proactive greeting bubble beside the launcher. Hidden when empty.
   *  Unused while a `scene` is set, which carries its own greeting. */
  greeting?: string
  /** What shows above the closed launcher, with sample data in place of
   *  the frame's: while set, the admin's own unread state never reaches the
   *  launcher. */
  scene?: LauncherScene
  /** Changes to show the same scene again, such as after a card in the
   *  preview was dismissed. */
  sceneKey?: number
  /** Whether the panel is open. Left out, the preview keeps its own state,
   *  starting open. */
  open?: boolean
  /** The launcher, a card or the widget's close button asked to open or
   *  close the panel. */
  onOpenChange?: (open: boolean) => void
  /** Preview theme — forwarded to the widget iframe as a forced theme. */
  theme?: 'light' | 'dark'
  /**
   * Remount signal for the iframe: pass a value derived from the persisted
   * widget config so the embedded widget reloads whenever a setting saves.
   */
  refreshKey?: string
}

function applyLauncherTheme(
  handle: LauncherHandle,
  theme: 'light' | 'dark',
  config: PreviewServerTheme
) {
  const t = config.theme
  if (!t) return
  const dark = theme === 'dark'
  handle.setColors({
    backgroundColor: dark ? (t.darkPrimary ?? t.lightPrimary) : t.lightPrimary,
    foregroundColor: dark
      ? (t.darkPrimaryForeground ?? t.lightPrimaryForeground)
      : t.lightPrimaryForeground,
  })
}

function applyScene(handle: LauncherHandle, scene: LauncherScene) {
  handle.setReplyPreview(scene.reply)
  handle.setWhatsNew(scene.whatsNew)
  // Cleared first so a greeting dismissed in the preview shows again.
  handle.setGreeting('')
  handle.setGreeting(scene.greeting)
  handle.setUnread(scene.unread, scene.unreadUpdates)
}

/**
 * Live preview of the embedded widget: the real `/widget` app in an iframe
 * (the same document the customer-facing SDK frames) and the real SDK
 * launcher button, on a fake page. Only the page behind it is simulated.
 */
export function WidgetPreview({
  position,
  label,
  greeting,
  scene,
  sceneKey,
  onPalette,
  open,
  onOpenChange,
  theme = 'light',
  refreshKey,
}: WidgetPreviewProps) {
  const intl = useIntl()
  const hostRef = useRef<HTMLDivElement>(null)
  const frameRef = useRef<HTMLIFrameElement>(null)
  const launcherRef = useRef<LauncherHandle | null>(null)
  const themeConfigRef = useRef<PreviewServerTheme | null>(null)
  const [ownOpen, setOwnOpen] = useState(true)
  const isOpen = open ?? ownOpen
  const onRight = position !== 'bottom-left'
  // Read by the launcher's callbacks and the message listener, which are
  // set up once.
  const isOpenRef = useRef(isOpen)
  isOpenRef.current = isOpen
  const sceneRef = useRef(scene)
  sceneRef.current = scene
  const setOpenRef = useRef<(next: boolean) => void>(() => {})
  setOpenRef.current = (next: boolean) => {
    if (open === undefined) setOwnOpen(next)
    onOpenChange?.(next)
  }
  // A dismissed card holds the greeting back for the launcher's life, so the
  // next scene gets a fresh launcher.
  const dismissedRef = useRef(false)
  const [generation, setGeneration] = useState(0)

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const openPanel = () => setOpenRef.current(true)
    const markDismissed = () => {
      dismissedRef.current = true
    }
    const handle = createLauncher({
      placement: onRight ? 'right' : 'left',
      root: host,
      onClick: () => setOpenRef.current(!isOpenRef.current),
      greetingDelayMs: 0,
      replyCard: createReplyPreviewCard,
      onReplyOpen: openPanel,
      onReplyDismiss: markDismissed,
      onWhatsNewOpen: openPanel,
      onWhatsNewDismiss: markDismissed,
    })
    launcherRef.current = handle
    dismissedRef.current = false
    handle.setOpen(isOpenRef.current)
    handle.setLabel(label ?? '')
    if (sceneRef.current) applyScene(handle, sceneRef.current)
    else handle.setGreeting(greeting ?? '')
    // The cards above the launcher follow the preview's theme, as on a site.
    handle.setScheme(theme)
    if (themeConfigRef.current) applyLauncherTheme(handle, theme, themeConfigRef.current)
    handle.reveal()
    return () => {
      handle.remove()
      if (launcherRef.current === handle) launcherRef.current = null
    }
    // Remount only when the corner changes or a dismissal needs a fresh
    // launcher. Label / greeting / scene / open sync below.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- see above
  }, [onRight, generation])

  useEffect(() => {
    launcherRef.current?.setOpen(isOpen)
  }, [isOpen])

  useEffect(() => {
    launcherRef.current?.setLabel(label ?? '')
  }, [label])

  useEffect(() => {
    if (sceneRef.current) return
    launcherRef.current?.setGreeting(greeting ?? '')
  }, [greeting])

  useEffect(() => {
    if (!scene) return
    if (dismissedRef.current) {
      setGeneration((n) => n + 1)
      return
    }
    if (launcherRef.current) applyScene(launcherRef.current, scene)
  }, [scene, sceneKey])

  useEffect(() => {
    launcherRef.current?.setScheme(theme)
    if (themeConfigRef.current && launcherRef.current) {
      applyLauncherTheme(launcherRef.current, theme, themeConfigRef.current)
    }
    let cancelled = false
    void fetch('/api/widget/config.json')
      .then((res) => (res.ok ? res.json() : null))
      .then((config: PreviewServerTheme | null) => {
        if (cancelled || !config) return
        themeConfigRef.current = config
        if (!launcherRef.current) return
        applyLauncherTheme(launcherRef.current, theme, config)
      })
      .catch(() => {
        /* keep the SDK defaults */
      })
    return () => {
      cancelled = true
    }
  }, [theme, refreshKey])

  // Only the widget's close button is honoured. Its unread counts, What's
  // new and reply previews carry the admin's own read state, so the
  // launcher shows the scene's sample data instead.
  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (event.origin !== window.location.origin) return
      const msg = event.data as { type?: string } | null
      if (msg?.type === 'quackback:close') setOpenRef.current(false)
      // The widget installs its workspace styles before announcing readiness.
      // Its launcher colours can differ (e.g. contrast adjustments).
      const frame = frameRef.current
      if (
        !onPalette ||
        msg?.type !== 'quackback:ready' ||
        !frame ||
        event.source !== frame.contentWindow
      )
        return
      const root = frame.contentDocument?.documentElement
      if (!root) return
      const tokens = getComputedStyle(root)
      onPalette({
        primary: tokens.getPropertyValue('--primary').trim(),
        background: tokens.getPropertyValue('--background').trim(),
      })
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [onPalette])

  return (
    <div className={cn('h-full', theme === 'dark' && 'dark')}>
      <div className="relative h-full min-h-[560px] rounded-xl border border-border bg-muted/30 overflow-hidden text-foreground">
        <PageBackdrop />

        <div className="absolute inset-0 flex items-center justify-center p-6">
          <div ref={hostRef} className="relative h-[688px] w-[400px] max-h-full max-w-full">
            {isOpen && (
              <div
                className={cn(
                  'ph-no-capture absolute inset-x-0 top-0 bottom-[88px] z-10',
                  'rounded-2xl border border-border bg-background shadow-2xl overflow-hidden'
                )}
              >
                <iframe
                  ref={frameRef}
                  key={refreshKey}
                  src={`/widget?theme=${theme}`}
                  title={intl.formatMessage({
                    id: 'admin.settings.widget.preview.title',
                    defaultMessage: 'Widget preview',
                  })}
                  allow="clipboard-write"
                  className="h-full w-full border-0"
                />
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

function PageBackdrop() {
  return (
    <div className="absolute inset-0 p-4 pointer-events-none select-none opacity-40">
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          <div className="w-5 h-5 rounded bg-muted-foreground/20" />
          <div className="w-16 h-2.5 rounded-full bg-muted-foreground/15" />
        </div>
        <div className="flex items-center gap-3">
          <div className="w-12 h-2 rounded-full bg-muted-foreground/10" />
          <div className="w-12 h-2 rounded-full bg-muted-foreground/10" />
          <div className="w-12 h-2 rounded-full bg-muted-foreground/10" />
        </div>
      </div>
      <div className="mt-8 mb-6 space-y-2 max-w-[60%]">
        <div className="w-48 h-3 rounded-full bg-muted-foreground/15" />
        <div className="w-36 h-3 rounded-full bg-muted-foreground/10" />
        <div className="w-full h-2 rounded-full bg-muted-foreground/8 mt-3" />
        <div className="w-4/5 h-2 rounded-full bg-muted-foreground/8" />
      </div>
      <div className="grid grid-cols-3 gap-3 mt-6">
        {[1, 2, 3].map((i) => (
          <div key={i} className="rounded-lg border border-muted-foreground/10 p-3 space-y-2">
            <div className="w-8 h-8 rounded bg-muted-foreground/10" />
            <div className="w-full h-2 rounded-full bg-muted-foreground/10" />
            <div className="w-3/4 h-2 rounded-full bg-muted-foreground/8" />
          </div>
        ))}
      </div>
    </div>
  )
}
