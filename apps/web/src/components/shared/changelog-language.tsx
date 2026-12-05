/**
 * How a changelog entry shown in its own language, for want of a version in
 * the reader's, is marked: a small label naming the language on a list item,
 * and a notice over the entry itself. The language is named in itself, as a
 * reader may not read the page's language names for others.
 */
import type { ReactNode } from 'react'
import { LOCALE_NATIVE_NAMES } from '@/lib/shared/locale-names'
import { contentLangProps, type SupportedLocale } from '@/lib/shared/i18n'
import { cn } from '@/lib/shared/utils'

export function changelogLanguageName(locale: string): string {
  return LOCALE_NATIVE_NAMES[locale as SupportedLocale] ?? locale
}

/**
 * The `lang` of an entry's title and body. Direction is left to the page and
 * the written-text rules, so an English entry on a right-to-left page keeps
 * the page's alignment.
 */
export function changelogContentLang(locale: string | undefined): { lang?: string } {
  const { lang } = contentLangProps(locale)
  return lang ? { lang } : {}
}

/** The label beside a fallen-back entry's title in a list. */
export function ChangelogLanguageLabel({
  locale,
  className,
}: {
  locale: string
  className?: string
}) {
  return (
    <span
      data-testid="changelog-language-label"
      className={cn(
        'inline-flex shrink-0 items-center rounded-md border border-border/70 px-1.5 py-0.5 align-middle text-[11px] font-medium leading-none text-muted-foreground',
        className
      )}
    >
      {changelogLanguageName(locale)}
    </span>
  )
}

/** The notice over a fallen-back entry. `children` is the sentence. */
export function ChangelogFallbackNotice({
  children,
  className,
}: {
  children: ReactNode
  className?: string
}) {
  return (
    <p
      role="note"
      data-testid="changelog-fallback-notice"
      className={cn(
        'rounded-lg border border-border/70 bg-muted/40 px-3.5 py-2.5 text-sm text-muted-foreground',
        className
      )}
    >
      {children}
    </p>
  )
}
