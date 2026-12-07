export type InboundMessage =
  | { type: 'quackback:init'; data?: unknown }
  | { type: 'quackback:identify'; data: unknown }
  | { type: 'quackback:device'; data: string | null }
  | { type: 'quackback:metadata'; data: Record<string, string> }
  | { type: 'quackback:open'; data?: unknown }
  | { type: 'quackback:locale'; data: string }
  | { type: 'quackback:mobile'; data: boolean }
  | { type: 'quackback:shown'; data: boolean }
  | {
      type: 'quackback:safe-area'
      data: { top: number; bottom: number; left: number; right: number }
    }

export type OutboundMessage =
  | { type: 'quackback:ready' }
  | { type: 'quackback:close' }
  | { type: 'quackback:navigate'; url: string }
  | { type: 'quackback:expand'; expanded: boolean }
  | { type: 'quackback:identify-result'; success: boolean; user?: unknown; error?: string }
  | { type: 'quackback:auth-change'; user: unknown }
  | { type: 'quackback:event'; name: string; payload: unknown }
  | {
      type: 'quackback:unread'
      count: number
      messages?: number
      changelog?: number
      tickets?: number
    }
  | { type: 'quackback:reply-preview'; replyPreview: unknown }
  | { type: 'quackback:whats-new'; whatsNew: unknown }

export interface BridgeOptions {
  getIframe: () => HTMLIFrameElement | null
  origin: string
}

export interface Bridge {
  send(type: InboundMessage['type'], data?: unknown): void
  onMessage(handler: (msg: OutboundMessage) => void): () => void
  dispose(): void
}

export function createBridge(opts: BridgeOptions): Bridge {
  const handlers = new Set<(msg: OutboundMessage) => void>()

  const listener = (event: MessageEvent) => {
    if (event.origin !== opts.origin) return
    // Only the panel iframe that is on the page now may speak for the widget.
    // Another window on the same origin (a second embed, a removed iframe's
    // last message, a popup) must not change the user, unread count or route.
    const active = opts.getIframe()?.contentWindow
    if (!active || event.source !== active) return
    const msg = event.data
    if (!msg || typeof msg !== 'object' || typeof (msg as { type?: unknown }).type !== 'string')
      return
    for (const h of handlers) {
      try {
        h(msg as OutboundMessage)
      } catch {
        /* swallow */
      }
    }
  }
  window.addEventListener('message', listener)

  return {
    send(type, data) {
      const iframe = opts.getIframe()
      if (!iframe?.contentWindow) return
      iframe.contentWindow.postMessage({ type, data }, opts.origin)
    },
    onMessage(handler) {
      handlers.add(handler)
      return () => {
        handlers.delete(handler)
      }
    },
    dispose() {
      window.removeEventListener('message', listener)
      handlers.clear()
    },
  }
}
