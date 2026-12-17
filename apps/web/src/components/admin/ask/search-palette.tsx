import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useRouterState } from '@tanstack/react-router'
import { FormattedMessage, useIntl } from 'react-intl'
import { MagnifyingGlassIcon } from '@heroicons/react/24/outline'
import { lazyWithPreload } from '@/lib/client/lazy-with-preload'
import { useHydrated } from '@/components/ui/use-hydrated'
import { createDialogLoader, LazyAdminDialog } from '../lazy-admin-dialog'

const loadPalette = createDialogLoader(() =>
  lazyWithPreload(() => import('./search-palette-dialog'), 'SearchPaletteDialog')
)

export const SearchPaletteContext = createContext<{ open: () => void } | null>(null)

// Inbox binds Ctrl+K to its own command bar.
const INBOX_PATH = /^\/admin\/inbox(?:\/|$)/

function takeShortcut(event: KeyboardEvent) {
  if (event.defaultPrevented || event.altKey || !(event.metaKey || event.ctrlKey)) return false
  if (event.key.toLowerCase() !== 'k') return false
  event.preventDefault()
  return !event.repeat
}

// The admin bundle can be ready several frames before React commits the
// server-rendered sidebar. Save a shortcut pressed in that gap for the provider.
let pendingOpen = false
function beforeHydration(event: KeyboardEvent) {
  if (takeShortcut(event)) pendingOpen = !pendingOpen
  else if (event.key === 'Escape') pendingOpen = false
}
if (
  typeof window !== 'undefined' &&
  !INBOX_PATH.test(window.location.pathname) &&
  document.querySelector('[data-tour="search"]:disabled')
) {
  window.addEventListener('keydown', beforeHydration)
}

/**
 * Search lives on every admin page: the sidebar Search row and Ctrl+K (Cmd+K
 * on Mac). It needs no AI; its results and dialog load on first open.
 */
export function SearchPaletteProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const [session, setSession] = useState(0)
  const openRef = useRef(false)
  const returnFocus = useRef<HTMLElement | null>(null)
  const onInbox = useRouterState({ select: (state) => INBOX_PATH.test(state.location.pathname) })
  const change = useCallback((next: boolean) => {
    if (next && !openRef.current) {
      returnFocus.current = document.activeElement as HTMLElement
      setSession((current) => current + 1)
    }
    openRef.current = next
    setOpen(next)
  }, [])
  // The first key can arrive in the frame the Search button hydrates.
  useLayoutEffect(() => {
    window.removeEventListener('keydown', beforeHydration)
    if (pendingOpen && !onInbox) change(true)
    pendingOpen = false
    const onKey = (event: KeyboardEvent) => {
      if (!onInbox && takeShortcut(event)) change(!openRef.current)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onInbox, change])
  const value = useMemo(() => ({ open: () => change(true) }), [change])
  return (
    <SearchPaletteContext.Provider value={value}>
      {children}
      {session > 0 && (
        <LazyAdminDialog
          key={session}
          load={loadPalette}
          open={open}
          openRef={openRef}
          onOpenChange={change}
          returnFocus={returnFocus}
          title={<FormattedMessage id="ask.search.row" defaultMessage="Search" />}
        >
          {(SearchPaletteDialog) => (
            <SearchPaletteDialog open={open} onOpenChange={change} returnFocus={returnFocus} />
          )}
        </LazyAdminDialog>
      )}
    </SearchPaletteContext.Provider>
  )
}

export function useSearchPalette() {
  const value = useContext(SearchPaletteContext)
  if (!value) throw new Error('Search requires its provider')
  return value
}

/** Ctrl K or ⌘K, decided after hydration so the server and browser agree. */
export function useSearchShortcutLabel() {
  const [mac, setMac] = useState(false)
  useEffect(() => {
    const platform =
      (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData
        ?.platform ?? navigator.platform
    setMac(/mac|iphone|ipad|ipod/i.test(platform))
  }, [])
  return mac ? '⌘K' : 'Ctrl K'
}

/** The sidebar Search row. Only the sidebar row is the tour's search stop. */
export function SearchTrigger({ className, tour = false }: { className?: string; tour?: boolean }) {
  const hydrated = useHydrated()
  const intl = useIntl()
  const { open } = useSearchPalette()
  const shortcut = useSearchShortcutLabel()
  const label = intl.formatMessage({ id: 'ask.search.row', defaultMessage: 'Search' })
  return (
    <button
      type="button"
      disabled={!hydrated}
      aria-haspopup="dialog"
      onClick={open}
      aria-label={label}
      aria-keyshortcuts="Control+K Meta+K"
      data-admin-rail-item=""
      data-tour={tour ? 'search' : undefined}
      className={className}
    >
      <MagnifyingGlassIcon className="size-5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate text-start">{label}</span>
      <kbd className="text-xs text-muted-foreground">{shortcut}</kbd>
    </button>
  )
}
