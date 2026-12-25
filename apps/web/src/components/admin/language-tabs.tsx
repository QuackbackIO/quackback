/**
 * One tab per language, each named in itself, for switching which language's
 * version of something is being edited.
 */
import type { KeyboardEvent, ReactNode } from 'react'
import { cn } from '@/lib/shared/utils'
import { LOCALE_NATIVE_NAMES } from '@/lib/shared/languages'

export interface LanguageTab {
  locale: string
  /** What follows the name: a word ("Default") or a status dot. */
  mark?: ReactNode
  /** The tooltip: the status in words. */
  title?: string
}

/** A language's name in itself, or its code when the product does not name it. */
function ownName(locale: string): string {
  return (LOCALE_NATIVE_NAMES as Readonly<Record<string, string>>)[locale] ?? locale
}

/** The props of the panel a language's tab shows, for the tabs with this `id`. */
export function languagePanel(id: string, locale: string) {
  return {
    role: 'tabpanel',
    id: `${id}-panel-${locale}`,
    'aria-labelledby': `${id}-tab-${locale}`,
  }
}

/** Which tab a key moves to from the one at `at`, or null for any other key. */
function tabForKey(key: string, at: number, count: number, rtl: boolean): number | null {
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  if (key === (rtl ? 'ArrowLeft' : 'ArrowRight')) return (at + 1) % count
  if (key === (rtl ? 'ArrowRight' : 'ArrowLeft')) return (at - 1 + count) % count
  return null
}

function moveFocus(event: KeyboardEvent<HTMLElement>) {
  const list = event.currentTarget
  const tabs = [...list.querySelectorAll<HTMLElement>('[role=tab]')]
  const at = tabs.findIndex((tab) => tab === event.target)
  const to = tabForKey(event.key, at, tabs.length, getComputedStyle(list).direction === 'rtl')
  if (at < 0 || to === null) return
  event.preventDefault()
  tabs[to].focus()
}

/** The arrow keys move between the tabs; Enter or Space opens one. */
export function LanguageTabs({
  id,
  label,
  tabs,
  active,
  onSelect,
  className,
  wrap = false,
  children,
}: {
  /** Ties each tab to its panel, which takes `languagePanel(id, locale)`. */
  id: string
  /** What the tabs switch between, for a screen reader. */
  label: string
  tabs: readonly LanguageTab[]
  active: string
  onSelect: (locale: string) => void
  className?: string
  /** Wrap onto more lines rather than scroll. */
  wrap?: boolean
  /** Follows the tabs: the way to add a language. */
  children?: ReactNode
}) {
  return (
    <div className={cn('flex items-center gap-1', className)}>
      <div
        role="tablist"
        aria-label={label}
        onKeyDown={moveFocus}
        className={cn('flex min-w-0 items-center gap-1', wrap ? 'flex-wrap' : 'overflow-x-auto')}
      >
        {tabs.map(({ locale, mark, title }) => {
          const selected = active === locale
          return (
            <button
              key={locale}
              type="button"
              role="tab"
              id={`${id}-tab-${locale}`}
              aria-selected={selected}
              aria-controls={selected ? `${id}-panel-${locale}` : undefined}
              tabIndex={selected ? 0 : -1}
              title={title}
              onClick={() => onSelect(locale)}
              className={cn(
                'flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1 text-sm transition-colors focus-visible:-outline-offset-2',
                selected
                  ? 'bg-muted text-foreground'
                  : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
              )}
            >
              <span lang={locale} dir="auto">
                {ownName(locale)}
              </span>
              {mark}
            </button>
          )
        })}
      </div>
      {children}
    </div>
  )
}

/** The word after a language's name, such as "Default". */
export function LanguageTag({ children }: { children: ReactNode }) {
  return <span className="text-xs text-muted-foreground">{children}</span>
}
