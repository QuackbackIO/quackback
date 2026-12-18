'use client'

import { useEffect, useRef, useSyncExternalStore } from 'react'
import { useIntl } from 'react-intl'
import { isSyntheticAnonEmail } from '@/lib/shared/anonymous-email'
import { useCloudEnabled, useSessionContext } from '@/lib/client/hooks/use-root-context'

/** The hosted instance the widget loads from; the document policy names it too. */
export const INSTANCE_URL = 'https://feedback.quackback.io'
const SDK_URL = `${INSTANCE_URL}/api/widget/sdk.js`

function installStub() {
  if (window.Quackback) return
  const stub = function Quackback(this: unknown, ...args: unknown[]) {
    ;(stub.q = stub.q || []).push(args)
  } as NonNullable<Window['Quackback']>
  stub.q = []
  window.Quackback = stub
}

function loadSdk() {
  if (document.querySelector(`script[src="${SDK_URL}"]`)) return
  const script = document.createElement('script')
  script.async = true
  script.src = SDK_URL
  document.head.appendChild(script)
}

// Unread replies from our support, as the widget last reported them. Kept
// outside React so Help can show a dot while the launcher itself is hidden.
let helpUnread = 0
const helpUnreadListeners = new Set<() => void>()

function setHelpUnread(count: number) {
  if (count === helpUnread) return
  helpUnread = count
  for (const listener of helpUnreadListeners) listener()
}

function subscribeHelpUnread(listener: () => void) {
  helpUnreadListeners.add(listener)
  return () => {
    helpUnreadListeners.delete(listener)
  }
}

/** Unread replies from our support in the help launcher (changelog entries left out). */
export function useHelpUnread(): number {
  return useSyncExternalStore(
    subscribeHelpUnread,
    () => helpUnread,
    () => 0
  )
}

/** Open the help launcher's panel, for a Contact us entry when the launcher itself is hidden. */
export function openHelpLauncher() {
  window.Quackback?.('open')
}

/**
 * Cloud-only dogfood: load the feedback.quackback.io widget on Cloud
 * workspace admin pages. Self-host never loads it. Portal / public /
 * widget surfaces stay clean so customer end-users never see it.
 */
export function CloudQuackbackWidget({ launcherHidden = false }: { launcherHidden?: boolean }) {
  const cloudEnabled = useCloudEnabled()
  const { locale } = useIntl()
  const session = useSessionContext()
  const booted = useRef(false)
  const hidden = useRef(false)

  const userId = session?.user?.id
  const email = session?.user?.email
  const canIdentify = Boolean(
    session?.session.scope === 'dashboard' &&
    userId &&
    email &&
    session.user.principalType !== 'anonymous' &&
    !isSyntheticAnonEmail(email)
  )

  useEffect(() => {
    if (!cloudEnabled) return
    installStub()
    loadSdk()
    if (!booted.current) {
      // The team member's language names the frame and fills the panel.
      window.Quackback?.('init', { locale })
      booted.current = true
    }
  }, [cloudEnabled, locale])

  // Mirror unread replies for Help. The pre-load stub queues these calls and
  // the SDK replays them in order once it loads.
  useEffect(() => {
    if (!cloudEnabled) return
    const onUnread = (e: { messages?: number }) => {
      setHelpUnread(typeof e?.messages === 'number' && e.messages > 0 ? e.messages : 0)
    }
    window.Quackback?.('on', 'unread', onUnread)
    return () => {
      window.Quackback?.('off', 'unread', onUnread)
      setHelpUnread(0)
    }
  }, [cloudEnabled])

  // A full-screen view hides the launcher; it comes back only if it hid it.
  useEffect(() => {
    if (!cloudEnabled || launcherHidden === hidden.current) return
    hidden.current = launcherHidden
    window.Quackback?.(launcherHidden ? 'hideLauncher' : 'showLauncher')
  }, [cloudEnabled, launcherHidden])

  useEffect(() => {
    if (!cloudEnabled || !canIdentify) return
    let cancelled = false
    void (async () => {
      const res = await fetch('/api/widget-sso')
      if (!res.ok || res.status === 204 || cancelled) return
      const body: unknown = await res.json().catch(() => null)
      const ssoToken =
        body && typeof body === 'object' && 'ssoToken' in body && typeof body.ssoToken === 'string'
          ? body.ssoToken
          : null
      if (!ssoToken || cancelled) return
      window.Quackback?.('identify', { ssoToken })
    })()
    return () => {
      cancelled = true
    }
  }, [cloudEnabled, canIdentify, userId])

  return null
}
