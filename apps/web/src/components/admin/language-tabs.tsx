/**
 * One tab per language, each named in itself, for switching which language's
 * version of something is being edited.
 */
import type { ReactNode } from 'react'
import { Tabs as TabsPrimitive } from '@base-ui/react/tabs'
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

/** Goes in a `Tabs` whose value is the language, which names the panel it shows. */
export function LanguageTabs({
  label,
  tabs,
  className,
  wrap = false,
  children,
}: {
  /** What the tabs switch between, for a screen reader. */
  label: string
  tabs: readonly LanguageTab[]
  className?: string
  /** Wrap onto more lines rather than scroll. */
  wrap?: boolean
  /** Follows the tabs: the way to add a language. */
  children?: ReactNode
}) {
  return (
    <div className={cn('flex items-center gap-1', className)}>
      <TabsPrimitive.List
        aria-label={label}
        className={cn('flex min-w-0 items-center gap-1', wrap ? 'flex-wrap' : 'overflow-x-auto')}
      >
        {tabs.map(({ locale, mark, title }) => (
          <TabsPrimitive.Tab
            key={locale}
            value={locale}
            title={title}
            className="flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1 text-sm text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:-outline-offset-2 data-active:bg-muted data-active:text-foreground"
          >
            <span lang={locale} dir="auto">
              {ownName(locale)}
            </span>
            {mark}
          </TabsPrimitive.Tab>
        ))}
      </TabsPrimitive.List>
      {children}
    </div>
  )
}

/** The word after a language's name, such as "Default". */
export function LanguageTag({ children }: { children: ReactNode }) {
  return <span className="text-xs text-muted-foreground">{children}</span>
}
