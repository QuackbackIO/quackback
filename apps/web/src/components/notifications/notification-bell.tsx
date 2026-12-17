'use client'

import { railControlClass } from '@/components/admin/rail-item'
import {
  lazy,
  Suspense,
  useState,
  useEffect,
  useRef,
  type ComponentType,
  type PropsWithChildren,
} from 'react'
import { ExclamationTriangleIcon } from '@heroicons/react/24/outline'
import { BellIcon } from '@heroicons/react/24/solid'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useUnreadCount } from '@/lib/client/hooks/use-notifications-queries'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Spinner } from '@/components/shared/spinner'
import { cn } from '@/lib/shared/utils'
import { useOptionalIntl } from '@/components/ui/use-optional-intl'

// Keep the shared scrollbar with the shell. Moving it across the lazy
// boundary splits an extra scrollbar bundle out of the widget's select.
function ListViewport({ children }: PropsWithChildren) {
  return (
    <div className="max-h-72 overflow-hidden">
      <ScrollArea className="max-h-72">{children}</ScrollArea>
    </div>
  )
}

// The badge is part of the shell, but the list and its actions are only
// needed once someone opens the popover.
function loadList() {
  return lazy<
    ComponentType<{ onClose: () => void; onRetry: () => void; Viewport: typeof ListViewport }>
  >(async () => {
    try {
      return { default: (await import('./notification-dropdown')).NotificationDropdown }
    } catch (error) {
      console.warn('Could not load the notification list', error)
      return { default: ListUnavailable }
    }
  })
}

function ListUnavailable({ onRetry }: { onRetry: () => void }) {
  const intl = useOptionalIntl()
  return (
    <div className="flex h-48 flex-col items-center justify-center gap-3">
      <ExclamationTriangleIcon className="size-8 text-muted-foreground/50" aria-hidden="true" />
      <p role="alert" className="text-sm text-muted-foreground">
        {intl.formatMessage({
          id: 'portal.notifications.error.title',
          defaultMessage: 'Failed to load',
        })}
      </p>
      <button type="button" className="text-sm underline" onClick={onRetry}>
        {intl.formatMessage({ id: 'portal.notifications.error.retry', defaultMessage: 'Retry' })}
      </button>
      <a
        className="text-sm underline"
        href={
          window.location.pathname.startsWith('/admin') ? '/admin/notifications' : '/notifications'
        }
      >
        {intl.formatMessage({
          id: 'portal.notifications.dropdown.viewAll',
          defaultMessage: 'View all',
        })}
      </a>
    </div>
  )
}

interface NotificationBellProps {
  className?: string
  /** Popover position: 'right' for sidebar, 'bottom' for header */
  popoverSide?: 'right' | 'bottom'
  /** Icon + visible label. Default stays icon-only with a tooltip. */
  labeled?: boolean
  /** The notifications page is open: draws the rail item in its active state. */
  active?: boolean
}

export function NotificationBell({
  className,
  popoverSide = 'right',
  labeled = false,
  active = false,
}: NotificationBellProps) {
  const intl = useOptionalIntl()
  const title = intl.formatMessage({
    id: 'portal.notifications.title',
    defaultMessage: 'Notifications',
  })
  const [open, setOpen] = useState(false)
  // The popover unmounts after dismissal. Retain the resolved list on the
  // bell so reopening it does not flash a second loading state.
  const [List, setList] = useState(loadList)
  const { data: unreadCount = 0 } = useUnreadCount()
  const [shouldPulse, setShouldPulse] = useState(false)
  const prevCountRef = useRef(unreadCount)

  // Pulse animation when unread count increases
  useEffect(() => {
    if (unreadCount > prevCountRef.current && unreadCount > 0) {
      setShouldPulse(true)
      const timer = setTimeout(() => setShouldPulse(false), 1000)
      return () => clearTimeout(timer)
    }
    prevCountRef.current = unreadCount
  }, [unreadCount])

  const isBottomAligned = popoverSide === 'bottom'

  const trigger = (
    <PopoverTrigger asChild>
      <button
        data-admin-rail-item={labeled ? '' : undefined}
        data-active={active ? 'true' : undefined}
        className={cn(
          labeled
            ? railControlClass(active)
            : cn(
                'relative flex h-10 w-10 items-center justify-center rounded-lg transition-all duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                'text-muted-foreground/70 hover:bg-muted/50 hover:text-foreground',
                active && 'bg-muted/80 text-foreground'
              ),
          className
        )}
        aria-label={intl.formatMessage(
          {
            id: 'portal.notifications.bell.ariaLabel',
            defaultMessage: 'Notifications{count, plural, =0 {} other { (# unread)}}',
          },
          { count: unreadCount }
        )}
      >
        <BellIcon className="h-5 w-5 shrink-0" />
        {labeled ? <span className="min-w-0 flex-1 truncate text-start">{title}</span> : null}
        {unreadCount > 0 && (
          <span
            className={cn(
              labeled
                ? 'ms-auto flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1'
                : 'absolute -top-0.5 -end-0.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1',
              'border-2 border-card bg-primary text-[11px] font-semibold text-primary-foreground',
              shouldPulse && 'animate-pulse'
            )}
          >
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>
    </PopoverTrigger>
  )

  return (
    <Popover open={open} onOpenChange={setOpen}>
      {labeled ? (
        trigger
      ) : (
        <Tooltip>
          <TooltipTrigger asChild>{trigger}</TooltipTrigger>
          <TooltipContent side={isBottomAligned ? 'bottom' : 'right'} sideOffset={8}>
            {title}
          </TooltipContent>
        </Tooltip>
      )}
      <PopoverContent
        align={isBottomAligned ? 'end' : 'start'}
        side={popoverSide}
        sideOffset={8}
        className="w-76 p-0"
      >
        <Suspense
          fallback={
            <div
              className="flex h-48 items-center justify-center"
              role="status"
              data-slot="notification-list-loading"
            >
              <Spinner />
              <span className="sr-only">
                {intl.formatMessage({
                  id: 'ui.searchableInput.loading',
                  defaultMessage: 'Loading…',
                })}
              </span>
            </div>
          }
        >
          <List
            Viewport={ListViewport}
            onClose={() => setOpen(false)}
            onRetry={() => setList(loadList())}
          />
        </Suspense>
      </PopoverContent>
    </Popover>
  )
}
