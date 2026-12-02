import { useEffect, useRef, type ComponentType, type ReactNode } from 'react'
import { useIntl } from 'react-intl'
import { EllipsisHorizontalIcon } from '@heroicons/react/24/solid'
import {
  ArrowPathIcon,
  ExclamationCircleIcon,
  MagnifyingGlassIcon,
} from '@heroicons/react/24/outline'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import type { AssistantAvailability } from '@/lib/shared/assistant/availability'
import { cn } from '@/lib/shared/utils'
import { availabilityChip } from './knowledge-library'

/**
 * Act once per press of the page header's button (Upload, New snippet, Add
 * website), which lives on the route and counts its presses. A count already
 * there when the view mounts is an old press, not a new one.
 */
export function useHeaderPress(count: number, act: () => void, onReady?: () => void) {
  const seen = useRef(count)
  const latest = useRef(act)
  latest.current = act
  useEffect(() => {
    if (count === seen.current) return
    seen.current = count
    latest.current()
  }, [count])
  // Tell the route the view can take presses now: until then (the lazy
  // chunk still loading) its header button is disabled, so none is lost.
  const ready = useRef(onReady)
  useEffect(() => {
    ready.current?.()
  }, [])
}

const CHIP =
  'inline-flex h-[22px] shrink-0 items-center gap-1 rounded-md border px-1.5 text-[11.5px] font-medium'

/** "Copilot only", "Agent only" or "Not used"; nothing when both assistants use it. */
export function AvailabilityBadge({ availability }: { availability: AssistantAvailability }) {
  const intl = useIntl()
  const chip = availabilityChip(availability)
  if (!chip) return null
  const label =
    chip === 'agentOnly'
      ? intl.formatMessage({
          id: 'automation.agent.guidance.agentOnly',
          defaultMessage: 'Agent only',
        })
      : chip === 'copilotOnly'
        ? intl.formatMessage({
            id: 'automation.agent.guidance.copilotOnly',
            defaultMessage: 'Copilot only',
          })
        : intl.formatMessage({
            id: 'automation.knowledge.library.unused',
            defaultMessage: 'Not used',
          })
  return (
    <span data-chip={chip} className={cn(CHIP, 'border-border text-muted-foreground')}>
      {label}
    </span>
  )
}

/** A problem with an item, in plain words. */
export function ProblemBadge({ children }: { children: ReactNode }) {
  return (
    <span
      data-chip="problem"
      className={cn(CHIP, 'border-destructive/35 bg-destructive/[0.07] text-destructive')}
    >
      <ExclamationCircleIcon className="size-3.5" aria-hidden="true" />
      {children}
    </span>
  )
}

/** Work in progress (Reading). */
export function BusyBadge({ children }: { children: ReactNode }) {
  return (
    <span
      data-chip="busy"
      role="status"
      className={cn(CHIP, 'border-border bg-muted text-foreground')}
    >
      <ArrowPathIcon className="size-3 animate-spin" aria-hidden="true" />
      {children}
    </span>
  )
}

export interface RowMenuItem {
  label: string
  onSelect: () => void
  destructive?: boolean
}

/** The row's "…" menu; `header` goes above its actions (a list of what failed). */
export function RowMenu({
  label,
  items,
  header,
}: {
  label: string
  items: RowMenuItem[]
  header?: ReactNode
}) {
  const intl = useIntl()
  if (items.length === 0 && !header) return <span className="size-7 shrink-0" aria-hidden="true" />
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={intl.formatMessage(
              {
                id: 'automation.knowledge.library.actionsFor',
                defaultMessage: 'Actions for {name}',
              },
              { name: label }
            )}
            className="size-7 shrink-0 text-muted-foreground"
          />
        }
      >
        <EllipsisHorizontalIcon className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {header}
        {items.map((item) => (
          <DropdownMenuItem
            key={item.label}
            variant={item.destructive ? 'destructive' : 'default'}
            onClick={item.onSelect}
          >
            {item.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * One library row: icon, title with a muted word beside it, chips only when
 * something is not normal, then the menu. A row that opens something is a
 * button; its chips and menu act on their own.
 */
export function KnowledgeRow({
  icon: Icon,
  title,
  meta,
  muted = false,
  trailing,
  menu,
  onOpen,
  selected = false,
}: {
  icon: ComponentType<{ className?: string }>
  title: string
  meta?: ReactNode
  muted?: boolean
  trailing?: ReactNode
  menu?: ReactNode
  onOpen?: () => void
  selected?: boolean
}) {
  return (
    <div
      data-slot="knowledge-row"
      className={cn(
        'group flex min-h-12 items-center gap-3 px-4 py-2 sm:px-6',
        onOpen && 'cursor-pointer hover:bg-muted/40',
        selected && 'bg-muted'
      )}
      onClick={onOpen}
      onKeyDown={
        onOpen
          ? (e) => {
              if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault()
                onOpen()
              }
            }
          : undefined
      }
      role={onOpen ? 'button' : undefined}
      tabIndex={onOpen ? 0 : undefined}
    >
      <Icon className="size-4 shrink-0 text-muted-foreground" />
      <div className="flex min-w-0 flex-1 items-baseline gap-2">
        <span
          className={cn(
            'truncate text-sm font-medium',
            muted ? 'text-muted-foreground' : 'text-foreground'
          )}
        >
          {title}
        </span>
        {meta && <span className="truncate text-[12.5px] text-muted-foreground">{meta}</span>}
      </div>
      {(trailing || menu) && (
        <div className="flex shrink-0 items-center gap-2" onClick={(e) => e.stopPropagation()}>
          {trailing}
          {menu}
        </div>
      )}
    </div>
  )
}

/** The search box at the top of a library card. */
export function LibrarySearch({
  value,
  onChange,
  placeholder,
}: {
  value: string
  onChange: (value: string) => void
  placeholder: string
}) {
  return (
    <label className="flex items-center gap-2 border-b border-border/50 px-4 py-3 text-muted-foreground sm:px-6">
      <MagnifyingGlassIcon className="size-4 shrink-0" aria-hidden="true" />
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        className="w-full bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground"
      />
    </label>
  )
}
