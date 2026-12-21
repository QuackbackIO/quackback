/**
 * The pieces the Status admin tables share: a card, its column headings, a
 * section header row and a one-line row, plus the drag handle and overflow
 * menu that sit in a row.
 *
 * Every row starts with the same leading gutter, so names line up with the
 * section labels above them. The gutter has two slots: the drag handle, then
 * (on a section header) the fold chevron. The handle shows on hover and on
 * keyboard focus. The overflow menu shows on hover and focus from `md` up on
 * devices that can hover, and always on touch screens and below `md`.
 *
 * Each table keeps one grid template constant and passes it to every row,
 * so the columns line up. A template is a full Tailwind class string (the
 * scanner cannot see built ones) whose first column is the 2.25rem gutter:
 * a 1rem handle slot, a 0.25rem gap and a 1rem chevron slot. A table with
 * nothing to drag or fold can pass `gutter={false}` to its head and rows and
 * drop that column from its template, or keep a narrower one for a marker.
 */
import type { CSSProperties, ReactNode, Ref } from 'react'
import {
  Bars3Icon,
  ChevronDownIcon,
  ChevronRightIcon,
  EllipsisHorizontalIcon,
} from '@heroicons/react/20/solid'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/shared/utils'

/** The bordered card around a table. */
export function StatusTable({
  children,
  className,
  ...data
}: {
  children: ReactNode
  className?: string
} & Record<`data-${string}`, string>) {
  return (
    <div
      {...data}
      className={cn('overflow-hidden rounded-lg border border-border/60 bg-card', className)}
    >
      {children}
    </div>
  )
}

const ROW_BASE = 'grid items-center gap-x-3 pe-4'
/** Rows start 0.5rem in, where the gutter's slots sit; with no gutter, 1rem in. */
const rowStart = (gutter: boolean) => (gutter ? 'ps-2' : 'ps-4')

/**
 * The column headings. Shown at every width, so the card always starts with
 * it and the section header or row after it draws the line below; a heading
 * whose column is hidden on small screens is hidden the same way. `children` are the headings after the
 * gutter, one per column, with an empty one for the menu column.
 */
export function StatusTableHead({
  grid,
  gutter = true,
  children,
}: {
  grid: string
  /** Whether the row starts with the leading gutter column; keep it the same as the rows. */
  gutter?: boolean
  children: ReactNode
}) {
  return (
    <div className={cn(ROW_BASE, rowStart(gutter), grid, 'h-9 text-xs text-muted-foreground')}>
      {gutter && <span />}
      {children}
    </div>
  )
}

/** The gutter's first slot: a handle that shows on row hover and on keyboard focus. */
export function StatusTableDragHandle({
  label,
  activatorRef,
  ...props
}: {
  label: string
  activatorRef?: Ref<HTMLButtonElement>
} & Record<string, unknown>) {
  return (
    <button
      type="button"
      ref={activatorRef}
      {...props}
      aria-label={label}
      className="flex size-4 touch-none cursor-grab items-center justify-center rounded opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 active:cursor-grabbing"
    >
      <Bars3Icon className="size-3.5 text-muted-foreground" />
    </button>
  )
}

/** The leading gutter: the handle slot, then the chevron slot a section header's fold button reaches into. */
function Gutter({ handle }: { handle?: ReactNode }) {
  return <span className="flex size-4 items-center justify-center">{handle}</span>
}

/**
 * A section header row: fold chevron, label and a muted count in one fold
 * button, then `summary` (cells for the columns between the label and the
 * menu, if any), then `actions`, always in the last column. Without
 * `summary` the label spans every column up to `actions`.
 */
export function StatusTableSection({
  grid,
  label,
  count,
  folded,
  onToggle,
  handle,
  summary,
  actions,
  rowRef,
  style,
  className,
  ...data
}: {
  grid: string
  label: ReactNode
  count?: ReactNode
  /** Folded or open; without `onToggle` the section always shows open and cannot fold. */
  folded?: boolean
  onToggle?: () => void
  handle?: ReactNode
  summary?: ReactNode
  actions?: ReactNode
  rowRef?: Ref<HTMLDivElement>
  style?: CSSProperties
  className?: string
} & Record<`data-${string}`, string>) {
  const SectionLabel = onToggle ? 'button' : 'div'
  return (
    <div
      ref={rowRef}
      style={style}
      {...data}
      className={cn(
        ROW_BASE,
        'ps-2',
        grid,
        'group/row h-10 border-t border-border/50 bg-muted/30',
        className
      )}
    >
      <Gutter handle={handle} />
      <SectionLabel
        type={onToggle ? 'button' : undefined}
        onClick={onToggle}
        aria-expanded={onToggle ? !folded : undefined}
        className={cn(
          // Starts in the gutter's chevron slot (1.75rem back: the slot and the column gap),
          // so the chevron is part of the button and the label lines up with row names.
          '-ms-7 flex min-w-0 items-center self-stretch text-start text-sm',
          // With no summary cells, the label takes every column up to the actions.
          summary == null && 'col-start-2 col-end-[-2]',
          !onToggle && 'ps-4'
        )}
      >
        {onToggle &&
          (folded ? (
            <ChevronRightIcon
              aria-hidden="true"
              className="rtl:-scale-x-100 size-4 shrink-0 text-muted-foreground"
            />
          ) : (
            <ChevronDownIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          ))}
        <span className="ms-3 truncate font-medium">{label}</span>
        {count != null && (
          <span className="ms-1.5 shrink-0 text-xs tabular-nums text-muted-foreground">
            {count}
          </span>
        )}
      </SectionLabel>
      {summary}
      <span className="col-end-[-1] flex justify-end">{actions}</span>
    </div>
  )
}

/**
 * A one-line row. `handle` goes in the gutter; `children` are the cells, one
 * per column between the gutter and the menu; `menu` is the last column.
 * `onClick` makes the whole row open its item; clicks in the menu column
 * stay there.
 */
export function StatusTableRow({
  grid,
  gutter = true,
  handle,
  menu,
  children,
  onClick,
  rowRef,
  style,
  className,
  ...data
}: {
  grid: string
  /** Whether the row starts with the leading gutter column. Off for a table with nothing to drag or fold. */
  gutter?: boolean
  handle?: ReactNode
  menu?: ReactNode
  children: ReactNode
  onClick?: () => void
  rowRef?: Ref<HTMLDivElement>
  style?: CSSProperties
  className?: string
} & Record<`data-${string}`, string>) {
  return (
    <div
      ref={rowRef}
      style={style}
      {...data}
      onClick={onClick}
      className={cn(
        ROW_BASE,
        rowStart(gutter),
        grid,
        'group/row min-h-11 border-t border-border/40 bg-card py-1 first:border-t-0 hover:bg-muted/20',
        className
      )}
    >
      {gutter && <Gutter handle={handle} />}
      {children}
      <span
        className="col-end-[-1] flex justify-end"
        onClick={onClick ? (e) => e.stopPropagation() : undefined}
      >
        {menu}
      </span>
    </div>
  )
}

/**
 * A row's overflow menu: on a device that can hover, from `md` up, shown on
 * row hover, keyboard focus and while open; everywhere else always shown.
 */
export function StatusTableMenu({
  label,
  children,
}: {
  /** The trigger's accessible name, e.g. "Monitor actions". */
  label: string
  /** The menu items. */
  children: ReactNode
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className={cn(
            'size-7',
            // Hidden until hover only where the device can hover; touch screens of any width always show it.
            '[@media(hover:hover)_and_(min-width:48rem)]:opacity-0',
            'group-hover/row:opacity-100 group-focus-within/row:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100'
          )}
          title={label}
          aria-label={label}
        >
          <EllipsisHorizontalIcon className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">{children}</DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * A quiet hyphen for a cell with no value, the admin's usual empty mark. The
 * mark is hidden from screen readers, so the cell reads as blank; pass
 * `label` when the gap needs saying (e.g. "No checks").
 */
export function EmptyCell({ label, className }: { label?: string; className?: string }) {
  return (
    <span data-empty-cell="" className={cn('text-muted-foreground/60', className)}>
      <span aria-hidden="true">-</span>
      {label && <span className="sr-only">{label}</span>}
    </span>
  )
}
