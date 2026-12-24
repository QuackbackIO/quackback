import { useEffect, useState } from 'react'
import { useRouterState } from '@tanstack/react-router'
import { useSessionContext } from '@/lib/client/hooks/use-root-context'

/**
 * Whether this person has opened an admin page other than Home. The owner's
 * tour offer waits for it, so their first session on Home is the launch
 * plan's alone. Kept in this browser: a new browser offers the tour after
 * one more page, never over the plan.
 */
const STORAGE_PREFIX = 'quackback:left-home:'
const HOME_PATHS = new Set(['/admin', '/admin/'])

function storageKey(userId: string | undefined) {
  return userId ? `${STORAGE_PREFIX}${userId}` : null
}

function read(key: string | null): boolean {
  if (!key) return false
  try {
    return localStorage.getItem(key) === '1'
  } catch {
    return false
  }
}

/** Remembers the first admin page that is not Home. Mounted with the sidebar, on every admin page. */
export function useMarkLeftHome() {
  const key = storageKey(useSessionContext()?.user?.id)
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  useEffect(() => {
    if (!key || HOME_PATHS.has(pathname) || !pathname.startsWith('/admin')) return
    try {
      localStorage.setItem(key, '1')
    } catch {
      // Storage can be unavailable; the tour offer then waits, which is the safe side.
    }
  }, [key, pathname])
}

/** Whether this person has left Home before, read once the page is in the browser. */
export function useLeftHome(): boolean {
  const key = storageKey(useSessionContext()?.user?.id)
  const [left, setLeft] = useState(false)
  useEffect(() => setLeft(read(key)), [key])
  return left
}
