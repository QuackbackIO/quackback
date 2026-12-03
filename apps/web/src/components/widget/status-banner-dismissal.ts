/**
 * Which status banner items a visitor has dismissed, kept in localStorage per
 * identity (see seen-scope.ts), so dismissing writes nothing to the server.
 *
 * A dismissal names the item and the time of its newest update. A new update
 * moves that time, so the item shows again; an item that resolves drops out
 * of the active list and its dismissal is pruned on the next write.
 */
import { readScopedMarker, writeScopedMarker } from './seen-scope'

const DISMISSED_KEY = 'quackback:status-banner-dismissed'

/** Dispatched on window after a dismissal, so open views re-read it. */
export const STATUS_BANNER_DISMISSED_EVENT = 'quackback:status-banner-dismissed'

interface DismissableItem {
  id: string
  updatedAt: string
}

export function isStatusBannerDismissedKey(key: string): boolean {
  return key === DISMISSED_KEY || key.startsWith(`${DISMISSED_KEY}:`)
}

function dismissalKey(item: DismissableItem): string {
  return `${item.id}@${item.updatedAt}`
}

/** The visitor's dismissals. Never throws; unreadable storage reads as none. */
export function readStatusBannerDismissals(scope: string, storage?: Storage): Set<string> {
  try {
    const raw = readScopedMarker(storage ?? window.localStorage, DISMISSED_KEY, scope)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    return new Set(Array.isArray(parsed) ? parsed.filter((k) => typeof k === 'string') : [])
  } catch {
    return new Set()
  }
}

/** The items still to show, in the server's order (most severe first). */
export function undismissedStatusItems<T extends DismissableItem>(
  items: readonly T[],
  dismissed: ReadonlySet<string>
): T[] {
  return items.filter((item) => !dismissed.has(dismissalKey(item)))
}

/**
 * Dismiss one item as it stands now. Only dismissals of items still active
 * as they stand are kept, so the stored list never grows past the active
 * list. Never throws.
 */
export function dismissStatusBannerItem(
  scope: string,
  item: DismissableItem,
  active: readonly DismissableItem[],
  storage?: Storage
): void {
  try {
    const store = storage ?? window.localStorage
    const current = new Set(active.map(dismissalKey))
    const kept = [...readStatusBannerDismissals(scope, store)].filter((key) => current.has(key))
    const next = [...new Set([...kept, dismissalKey(item)])]
    writeScopedMarker(store, DISMISSED_KEY, scope, JSON.stringify(next))
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event(STATUS_BANNER_DISMISSED_EVENT))
    }
  } catch {
    // Storage unavailable or full: the banner shows again on the next visit.
  }
}
