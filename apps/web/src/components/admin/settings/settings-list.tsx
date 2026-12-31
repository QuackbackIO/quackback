import { useHydrated } from '@/components/ui/use-hydrated'
import { useOptionalIntl } from '@/components/ui/use-optional-intl'
import type { ComponentType, ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { ChevronRightIcon, EllipsisHorizontalIcon } from '@heroicons/react/24/solid'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/shared/utils'

/** Divided rows. Rows carry their own horizontal padding, so put the list in `SettingsCard flush`. */
export function SettingsList({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div data-slot="settings-list" className={cn('divide-y divide-border/50', className)}>
      {children}
    </div>
  )
}

/** A 32px muted tile holding a row's icon. */
export function RowIcon({ icon: Icon }: { icon: ComponentType<{ className?: string }> }) {
  return (
    <div
      data-slot="row-icon"
      className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"
    >
      <Icon className="size-4" />
    </div>
  )
}

/** A 10px colour dot for rows identified by a colour (statuses, tags). */
export function RowDot({ color }: { color: string }) {
  return (
    <span
      data-slot="row-dot"
      aria-hidden="true"
      className="size-2.5 shrink-0 rounded-full"
      style={{ backgroundColor: color }}
    />
  )
}

interface RowActionItem {
  label: string
  onSelect: () => void
  destructive?: boolean
  disabled?: boolean
  /** Why the item is unavailable, shown under a disabled item's label. */
  hint?: string
}

/**
 * The row's overflow menu. On hover-capable devices the trigger shows on row
 * hover or focus within (the row is a `group`); on touch it is always visible.
 */
export function RowActions({ label, items }: { label?: string; items: RowActionItem[] }) {
  // Settings lists render outside an IntlProvider in some tests and tools.
  const intl = useOptionalIntl()
  const hydrated = useHydrated()
  const trigger = {
    variant: 'ghost',
    size: 'icon-sm',
    'aria-label': label
      ? intl.formatMessage(
          {
            id: 'admin.shell.settingsList.actionsFor',
            defaultMessage: 'Actions for {name}',
          },
          { name: label }
        )
      : intl.formatMessage({
          id: 'admin.shell.settingsList.actions',
          defaultMessage: 'Actions',
        }),
    className:
      'size-7 text-muted-foreground [@media(hover:hover)]:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 aria-expanded:opacity-100 focus-visible:opacity-100',
  } as const
  const icon = <EllipsisHorizontalIcon className="size-4" />

  // Give the menu its space and accessible label on the server. Mount its
  // handlers once, when the first click can actually open it.
  if (!hydrated) {
    return (
      <Button {...trigger} disabled aria-haspopup="menu">
        {icon}
      </Button>
    )
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button {...trigger} />}>{icon}</DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {items.map((item) => (
          <DropdownMenuItem
            key={item.label}
            variant={item.destructive ? 'destructive' : 'default'}
            disabled={item.disabled}
            onClick={item.onSelect}
          >
            {item.hint ? (
              <span className="flex flex-col">
                {item.label}
                <span className="text-xs font-normal text-muted-foreground">{item.hint}</span>
              </span>
            ) : (
              item.label
            )}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

interface SettingsListRowProps {
  leading?: ReactNode
  grip?: ReactNode
  title: ReactNode
  /** The muted second line. A row with meta is 52px, without it 44px. */
  meta?: ReactNode
  /** Let the meta wrap instead of cutting it to one line, for a status sentence. */
  wrapMeta?: boolean
  /** Only for non-default state (StateBadge). */
  badges?: ReactNode
  trailing?: ReactNode
  /** On a phone, put the trailing controls on their own line under the text, for a row with more than one. */
  stackTrailing?: boolean
  actions?: RowActionItem[]
  /** Accessible name for the actions menu when `title` is not a string. */
  actionsLabel?: string
  /** Makes the whole row a link with a trailing chevron (and no menu). */
  to?: string
  params?: Record<string, string>
  /** Search params for `to`, such as a tab. */
  search?: Record<string, string>
  onClick?: () => void
}

const ROW_BASE = 'group flex items-center gap-3 px-4 sm:px-6 py-2'

export function SettingsListRow({
  leading,
  grip,
  title,
  meta,
  wrapMeta = false,
  badges,
  trailing,
  stackTrailing = false,
  actions,
  actionsLabel,
  to,
  params,
  search,
  onClick,
}: SettingsListRowProps) {
  const height = meta ? 'min-h-[52px]' : 'min-h-[44px]'
  // Controls inside a clickable row (a switch, a drag handle) act on their own.
  const own = (node: ReactNode) =>
    onClick && node ? (
      <div className="contents" onClick={(e) => e.stopPropagation()}>
        {node}
      </div>
    ) : (
      node
    )
  const body = (
    <>
      {own(grip)}
      {own(leading)}
      <div className="min-w-0 flex-1">
        {/* On a phone the title is what tells rows apart, so it wraps and the
            badges drop under it; from sm up there is room to keep one line. */}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 sm:flex-nowrap">
          <span className="min-w-0 text-sm font-medium wrap-anywhere sm:truncate">{title}</span>
          {badges}
        </div>
        {meta && (
          <div
            className={cn(
              'mt-px text-[13px] text-muted-foreground',
              wrapMeta ? 'wrap-anywhere' : 'truncate'
            )}
          >
            {meta}
          </div>
        )}
      </div>
      {trailing && (
        <div
          onClick={onClick ? (e) => e.stopPropagation() : undefined}
          className={cn(
            'flex shrink-0 items-center gap-2.5 text-[13px] text-muted-foreground tabular-nums',
            stackTrailing && 'max-sm:basis-full'
          )}
        >
          {trailing}
        </div>
      )}
    </>
  )

  if (to) {
    return (
      <Link
        to={to}
        params={params}
        search={search}
        data-slot="settings-list-row"
        className={cn(
          ROW_BASE,
          height,
          stackTrailing && 'max-sm:flex-wrap',
          'transition-colors hover:bg-muted/40'
        )}
      >
        {body}
        <ChevronRightIcon
          data-slot="settings-list-chevron"
          className="rtl:-scale-x-100 size-4 shrink-0 text-muted-foreground/70"
        />
      </Link>
    )
  }

  const menuLabel = actionsLabel ?? (typeof title === 'string' ? title : undefined)
  return (
    <div
      data-slot="settings-list-row"
      className={cn(
        ROW_BASE,
        height,
        stackTrailing && 'max-sm:flex-wrap',
        onClick && 'cursor-pointer hover:bg-muted/40'
      )}
      onClick={onClick}
      onKeyDown={
        onClick
          ? (e) => {
              if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault()
                onClick()
              }
            }
          : undefined
      }
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
    >
      {body}
      {actions && actions.length > 0 && (
        <div onClick={(e) => e.stopPropagation()} className="shrink-0">
          <RowActions label={menuLabel} items={actions} />
        </div>
      )}
    </div>
  )
}
