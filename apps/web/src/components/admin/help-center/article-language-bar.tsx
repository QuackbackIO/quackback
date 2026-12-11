import { FormattedMessage, useIntl, type MessageDescriptor, type IntlShape } from 'react-intl'
import { Link } from '@tanstack/react-router'
import type { TranslationCheckProblem } from '@/lib/server/db'
import { useCanOpenSettingsPage } from '@/lib/client/hooks/use-permission'
import { cn } from '@/lib/shared/utils'
import { LOCALE_NATIVE_NAMES } from '@/lib/shared/languages'

/** Each product language named in itself (the language table's names). */
export const EDITOR_LANGUAGE_NAMES: Readonly<Record<string, string>> = LOCALE_NATIVE_NAMES

/** A language's name in itself, or its code when the product does not name it. */
export function languageName(locale: string): string {
  return Object.prototype.hasOwnProperty.call(EDITOR_LANGUAGE_NAMES, locale)
    ? EDITOR_LANGUAGE_NAMES[locale]
    : locale
}

/** What the language bar shows for one language. */
export type LanguageDotState = 'published' | 'needs_update' | 'draft' | 'missing'

export interface LanguageBarEntry {
  locale: string
  state: LanguageDotState
}

const DOT_LABEL: Record<LanguageDotState, MessageDescriptor> = {
  published: { id: 'admin.helpCenter.languageBar.published', defaultMessage: 'Published' },
  needs_update: { id: 'admin.helpCenter.languageBar.needsUpdate', defaultMessage: 'Needs update' },
  draft: { id: 'admin.helpCenter.languageBar.draft', defaultMessage: 'Draft' },
  missing: { id: 'admin.helpCenter.languageBar.missing', defaultMessage: 'Not translated' },
}

/** The status dot: green published, amber needs update, grey draft, hollow missing. */
export function LanguageDot({ state, className }: { state: LanguageDotState; className?: string }) {
  return (
    <span
      data-state={state}
      aria-hidden="true"
      className={cn(
        'inline-block size-1.5 shrink-0 rounded-full',
        state === 'published' && 'bg-success',
        state === 'needs_update' && 'bg-warning',
        state === 'draft' && 'bg-muted-foreground/60',
        state === 'missing' && 'border border-muted-foreground/60 bg-transparent',
        className
      )}
    />
  )
}

/** The plain-language reason a check failed. */
export function checkProblemText(intl: IntlShape, problem: TranslationCheckProblem): string {
  const detail = problem.detail ?? ''
  switch (problem.code) {
    case 'empty':
      return intl.formatMessage({
        id: 'admin.helpCenter.checkProblem.empty',
        defaultMessage: 'the translation is empty',
      })
    case 'code_block_changed':
      return intl.formatMessage(
        {
          id: 'admin.helpCenter.checkProblem.codeChanged',
          defaultMessage: 'code changed: {detail}',
        },
        { detail }
      )
    case 'link_missing':
      return intl.formatMessage(
        {
          id: 'admin.helpCenter.checkProblem.linkMissing',
          defaultMessage: 'a link is missing: {detail}',
        },
        { detail }
      )
    case 'image_missing':
      return intl.formatMessage({
        id: 'admin.helpCenter.checkProblem.imageMissing',
        defaultMessage: 'an image is missing',
      })
    case 'embed_missing':
      return intl.formatMessage({
        id: 'admin.helpCenter.checkProblem.embedMissing',
        defaultMessage: 'an embed is missing',
      })
    case 'headings_changed':
      return intl.formatMessage(
        {
          id: 'admin.helpCenter.checkProblem.headingsChanged',
          defaultMessage: 'the headings changed ({detail})',
        },
        { detail }
      )
    case 'term_changed':
      return intl.formatMessage(
        {
          id: 'admin.helpCenter.checkProblem.termChanged',
          defaultMessage: '"{detail}" was translated',
        },
        { detail }
      )
  }
}

/**
 * The languages above the article title: the article's own language first,
 * then the help center's other languages with their status dots.
 */
export function ArticleLanguageBar({
  ownLocale,
  isMain,
  entries,
  active,
  onSelect,
}: {
  ownLocale: string
  isMain: boolean
  entries: LanguageBarEntry[]
  active: string
  onSelect: (locale: string) => void
}) {
  const intl = useIntl()
  const canOpenLanguages = useCanOpenSettingsPage('/admin/settings/languages')
  const tab = (locale: string, selected: boolean) =>
    cn(
      'flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1 text-sm transition-colors',
      selected
        ? 'bg-muted text-foreground'
        : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
    )
  return (
    <div
      role="tablist"
      aria-label={intl.formatMessage({
        id: 'admin.helpCenter.articleLanguageBar.articleLanguages',
        defaultMessage: 'Article languages',
      })}
      className="flex items-center gap-1 overflow-x-auto border-b border-border/50 px-4 py-2 sm:px-6"
    >
      <button
        type="button"
        role="tab"
        aria-selected={active === ownLocale}
        onClick={() => onSelect(ownLocale)}
        className={tab(ownLocale, active === ownLocale)}
      >
        {languageName(ownLocale)}
        <span className="text-xs text-muted-foreground">
          {isMain
            ? intl.formatMessage({
                id: 'admin.helpCenter.articleLanguageBar.main',
                defaultMessage: 'Default',
              })
            : intl.formatMessage({
                id: 'admin.helpCenter.articleLanguageBar.original',
                defaultMessage: 'Original',
              })}
        </span>
      </button>
      {entries.map((entry) => (
        <button
          key={entry.locale}
          type="button"
          role="tab"
          aria-selected={active === entry.locale}
          onClick={() => onSelect(entry.locale)}
          className={tab(entry.locale, active === entry.locale)}
          title={intl.formatMessage(DOT_LABEL[entry.state])}
        >
          {languageName(entry.locale)}
          <LanguageDot state={entry.state} />
          <span className="sr-only">{intl.formatMessage(DOT_LABEL[entry.state])}</span>
        </button>
      ))}
      {canOpenLanguages && (
        <Link
          to="/admin/settings/languages"
          className="ms-1 shrink-0 text-xs text-muted-foreground hover:text-foreground"
        >
          <FormattedMessage
            id="admin.helpCenter.articleLanguageBar.addLanguageInSettings"
            defaultMessage="+ Add language in Settings"
          />
        </Link>
      )}
    </div>
  )
}
