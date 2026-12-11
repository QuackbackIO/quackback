/**
 * One tab per language, each named in itself, for switching which language's
 * version of something is being edited.
 */
import type { ReactNode } from 'react'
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

export function LanguageTabs({
  label,
  tabs,
  active,
  onSelect,
  className,
  children,
}: {
  /** What the tabs switch between, for a screen reader. */
  label: string
  tabs: readonly LanguageTab[]
  active: string
  onSelect: (locale: string) => void
  className?: string
  /** Follows the tabs: the way to add a language. */
  children?: ReactNode
}) {
  return (
    <div className={cn('flex items-center gap-1', className)}>
      <div role="tablist" aria-label={label} className="contents">
        {tabs.map(({ locale, mark, title }) => (
          <button
            key={locale}
            type="button"
            role="tab"
            aria-selected={active === locale}
            title={title}
            onClick={() => onSelect(locale)}
            className={cn(
              'flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1 text-sm transition-colors',
              active === locale
                ? 'bg-muted text-foreground'
                : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
            )}
          >
            <span lang={locale} dir="auto">
              {ownName(locale)}
            </span>
            {mark}
          </button>
        ))}
      </div>
      {children}
    </div>
  )
}

/** The word after a language's name, such as "Default". */
export function LanguageTag({ children }: { children: ReactNode }) {
  return <span className="text-xs text-muted-foreground">{children}</span>
}
