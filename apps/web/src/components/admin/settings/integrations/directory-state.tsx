import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  type ReactNode,
  type RefObject,
} from 'react'
import { INTEGRATION_CATEGORIES, type IntegrationCategory } from '@/lib/shared/integration-types'

export interface DirectoryFilters {
  appSearch?: string
  appCategory?: IntegrationCategory
}

export function directoryFilters(raw: Record<string, unknown>): DirectoryFilters {
  const { appSearch, appCategory } = raw
  return {
    appSearch: typeof appSearch === 'string' ? appSearch : undefined,
    appCategory:
      typeof appCategory === 'string' && Object.hasOwn(INTEGRATION_CATEGORIES, appCategory)
        ? (appCategory as IntegrationCategory)
        : undefined,
  }
}

type ReturnPosition = { id: string; scrollTop: number }
type DirectoryProps = {
  filters: DirectoryFilters
  onChange: (filters: DirectoryFilters) => void
}
const DirectoryContext = createContext<
  (DirectoryProps & { position: RefObject<ReturnPosition | null> }) | null
>(null)

export function IntegrationDirectoryProvider({
  children,
  filters,
  onChange,
}: DirectoryProps & { children: ReactNode }) {
  const position = useRef<ReturnPosition | null>(null)
  return (
    <DirectoryContext.Provider value={{ filters, onChange, position }}>
      {children}
    </DirectoryContext.Provider>
  )
}

export function useDirectory() {
  const directory = useContext(DirectoryContext)
  if (!directory) throw new Error('Missing IntegrationDirectoryProvider')
  return directory
}

// Settings scrolls inside a persistent viewport. A breadcrumb creates a new
// history entry, so the router's back-button restoration alone is insufficient.
export function useDirectoryReturn() {
  const { position } = useDirectory()
  const list = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const scroller = list.current?.closest<HTMLElement>('[data-slot="scroll-area-viewport"]')
    const saved = position.current
    let frame: number | undefined
    if (saved) {
      // Run after the router restores the shared settings viewport.
      frame = requestAnimationFrame(() => {
        position.current = null
        const tile = Array.from(
          list.current?.querySelectorAll<HTMLElement>('[data-integration]') ?? []
        ).find((el) => el.dataset.integration === saved.id)
        if (scroller) scroller.scrollTop = saved.scrollTop
        tile?.focus({ preventScroll: true })
        // An install or disconnect may have moved the tile to another group.
        tile?.scrollIntoView({ block: 'nearest' })
      })
    }
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame)
      // An app opened from the bottom of the grid starts at its header.
      if (position.current && scroller) scroller.scrollTop = 0
    }
  }, [position])

  function remember(id: string) {
    const scroller = list.current?.closest<HTMLElement>('[data-slot="scroll-area-viewport"]')
    position.current = { id, scrollTop: scroller?.scrollTop ?? 0 }
  }
  return { list, remember }
}
