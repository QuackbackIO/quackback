import { useOptionalIntl } from '@/components/ui/use-optional-intl'
import { useState } from 'react'
import { ChevronDownIcon, FunnelIcon } from '@heroicons/react/24/solid'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { ScrollArea } from '@/components/ui/scroll-area'
import { cn } from '@/lib/shared/utils'
import { PageHeader } from '@/components/shared/page-header'

/**
 * Pages inside the layout bring their own 12px edge padding. This adds the rest of the page
 * inset: 16px in total on a phone and 24px once the filter pane is showing.
 */
const PAGE_INSET = 'px-1 lg:px-3'

interface AdminFilterLayoutProps {
  filters: React.ReactNode
  children: React.ReactNode
  hasActiveFilters?: boolean
  /** A navigation pane uses an inline menu on small screens, and closes on selection. */
  mobileNavigation?: (close: () => void) => React.ReactNode
  /** Whether main content area scrolls internally (default true). Set false for pages that manage their own scrolling. */
  scrollContent?: boolean
  /** Optional title heading at the top of the filter pane, matching the
   *  other admin left panes (no separator). */
  headerTitle?: string
}

export function AdminFilterLayout({
  filters,
  children,
  hasActiveFilters,
  mobileNavigation,
  scrollContent = true,
  headerTitle,
}: AdminFilterLayoutProps) {
  const intl = useOptionalIntl()
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false)

  const label =
    mobileNavigation && headerTitle
      ? headerTitle
      : intl.formatMessage({
          id: 'admin.shell.filterLayout.filters',
          defaultMessage: 'Filters',
        })
  const mobileMenu = (
    <Sheet open={mobileFiltersOpen} onOpenChange={setMobileFiltersOpen}>
      <SheetTrigger asChild>
        {mobileNavigation ? (
          <Button size="sm" variant="ghost" className="max-w-full gap-1.5">
            {label}
            <ChevronDownIcon aria-hidden="true" className="size-4" />
          </Button>
        ) : (
          <Button size="lg">
            <FunnelIcon className="h-4 w-4 me-2" />
            {label}
            {hasActiveFilters && (
              <span className="ms-2 h-2 w-2 rounded-full bg-primary-foreground" />
            )}
          </Button>
        )}
      </SheetTrigger>
      <SheetContent side="left" className="w-80 p-0">
        <SheetHeader className="px-4 py-3 border-b border-border/50">
          <SheetTitle>{label}</SheetTitle>
        </SheetHeader>
        <ScrollArea className="h-[calc(100vh-60px)]">
          <div className="p-2.5">
            {mobileNavigation ? mobileNavigation(() => setMobileFiltersOpen(false)) : filters}
          </div>
        </ScrollArea>
      </SheetContent>
    </Sheet>
  )

  return (
    <div className="group/filter-layout flex h-full">
      {/* Filters - Desktop */}
      <aside
        data-side-pane=""
        className="hidden lg:flex w-64 xl:w-72 shrink-0 flex-col border-e border-chrome-hairline bg-background overflow-hidden"
      >
        {headerTitle ? (
          <>
            <div className="shrink-0 px-5 py-3.5">
              <PageHeader as="h2" title={headerTitle} />
            </div>
            <ScrollArea
              className="min-h-0 flex-1"
              scrollBarClassName="w-1.5 opacity-0 transition-opacity data-[scrolling]:opacity-100"
            >
              <div className="px-2.5 pb-5">{filters}</div>
            </ScrollArea>
          </>
        ) : (
          <ScrollArea className="h-full">
            <div className="p-2.5">{filters}</div>
          </ScrollArea>
        )}
      </aside>

      {!mobileNavigation && (
        <div className="max-sm:group-has-[[data-hides-filter-button]]/filter-layout:hidden lg:hidden fixed bottom-4 start-4 z-50">
          {mobileMenu}
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
        {mobileNavigation && (
          <div className="shrink-0 border-b border-border/50 px-1.5 py-1 lg:hidden">
            {mobileMenu}
          </div>
        )}
        {scrollContent ? (
          <ScrollArea className="h-full">
            <div className={PAGE_INSET}>{children}</div>
          </ScrollArea>
        ) : (
          <div className={cn('flex min-h-0 flex-1 flex-col', PAGE_INSET)}>{children}</div>
        )}
      </div>
    </div>
  )
}
