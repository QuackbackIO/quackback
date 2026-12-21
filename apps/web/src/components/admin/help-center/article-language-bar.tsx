import { FormattedMessage, useIntl, type MessageDescriptor, type IntlShape } from 'react-intl'
import { Link } from '@tanstack/react-router'
import type { TranslationCheckProblem } from '@/lib/server/db'
import { useCanOpenSettingsPage } from '@/lib/client/hooks/use-permission'
import { LanguageTabs, LanguageTag } from '@/components/admin/language-tabs'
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
  id,
  active,
  onSelect,
  ownLocale,
  isMain,
  entries,
}: {
  /** The tabs' `id`. */
  id: string
  active: string
  onSelect: (locale: string) => void
  ownLocale: string
  isMain: boolean
  entries: LanguageBarEntry[]
}) {
  const intl = useIntl()
  const canOpenLanguages = useCanOpenSettingsPage('/admin/settings/languages')
  return (
    <LanguageTabs
      id={id}
      active={active}
      onSelect={onSelect}
      label={intl.formatMessage({
        id: 'admin.helpCenter.articleLanguageBar.articleLanguages',
        defaultMessage: 'Article languages',
      })}
      className="border-b border-border/50 px-4 py-2 sm:px-6"
      tabs={[
        {
          locale: ownLocale,
          mark: (
            <LanguageTag>
              {isMain
                ? intl.formatMessage({
                    id: 'admin.helpCenter.articleLanguageBar.main',
                    defaultMessage: 'Default',
                  })
                : intl.formatMessage({
                    id: 'admin.helpCenter.articleLanguageBar.original',
                    defaultMessage: 'Original',
                  })}
            </LanguageTag>
          ),
        },
        ...entries.map(({ locale, state }) => ({
          locale,
          title: intl.formatMessage(DOT_LABEL[state]),
          mark: (
            <>
              <LanguageDot state={state} />
              <span className="sr-only">{intl.formatMessage(DOT_LABEL[state])}</span>
            </>
          ),
        })),
      ]}
    >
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
    </LanguageTabs>
  )
}
