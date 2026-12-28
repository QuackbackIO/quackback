'use client'

import { useEffect, useRef } from 'react'
import { useRouterState } from '@tanstack/react-router'
import { browserOptedOutOfTracking } from '@/lib/client/analytics'

/**
 * Fires an anonymous pageview beacon on portal route changes (visitor
 * analytics). Honors the browser's opt-out signals,
 * restricts itself to portal routes, and dedupes re-renders of the same
 * URL. It keeps nothing in the browser and sends no identifier: the server
 * derives everything.
 */
export function VisitorBeacon() {
  // The URL to track, or null off the public visitor-facing surfaces (the
  // portal tree plus the standalone changelog and help-center trees, the
  // latter also serving the subdomain), so a navigation elsewhere renders
  // nothing. The admin's framed portal preview (`?preview=true`) is not a
  // visit either.
  const href = useRouterState({
    select: (s) =>
      (s.location.search as { preview?: unknown }).preview !== true &&
      s.matches.some((m) =>
        ['/_portal', '/changelog', '/hc', '/help'].some((prefix) => m.routeId.startsWith(prefix))
      )
        ? s.location.href
        : null,
  })
  const lastTracked = useRef<string | null>(null)

  // Older versions kept a visitor id in this cookie for a year. Portal visits
  // never linked it to a person, so a browser that still has one drops it,
  // opted out or not.
  useEffect(() => {
    try {
      document.cookie = 'qb_device=; Max-Age=0; Path=/; SameSite=Lax'
    } catch {
      // Cookies are blocked, so there is none to drop.
    }
  }, [])

  useEffect(() => {
    if (!href || lastTracked.current === href) return
    if (browserOptedOutOfTracking()) return
    lastTracked.current = href

    const body = JSON.stringify({
      url: window.location.href,
      referrer: document.referrer,
      surface: 'portal',
    })
    if (!navigator.sendBeacon?.('/api/track', body)) {
      fetch('/api/track', { method: 'POST', body, keepalive: true }).catch(() => {})
    }
  }, [href])

  return null
}
