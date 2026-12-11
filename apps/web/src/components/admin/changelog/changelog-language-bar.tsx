/**
 * The languages above a changelog entry's title: the entry's own language
 * first, then each language the changelog offers with a dot for where its
 * version stands (published, needs update, draft, missing).
 */
import { FormattedMessage, useIntl, type MessageDescriptor } from 'react-intl'
import { Link } from '@tanstack/react-router'
import { useCanOpenSettingsPage } from '@/lib/client/hooks/use-permission'
import { cn } from '@/lib/shared/utils'
import { changelogLanguageName as languageName } from '@/components/shared/changelog-language'

/** Where one language's version stands. */
export type LanguageDotState = 'published' | 'needs_update' | 'draft' | 'missing'

/** The status dot: green published, amber needs update, grey draft, hollow missing. */
export function LanguageDot({ state }: { state: LanguageDotState }) {
  return (
    <span
      data-state={state}
      aria-hidden="true"
      className={cn(
        'inline-block size-1.5 shrink-0 rounded-full',
        state === 'published' && 'bg-success',
        state === 'needs_update' && 'bg-warning',
        state === 'draft' && 'bg-muted-foreground/60',
        state === 'missing' && 'border border-muted-foreground/60 bg-transparent'
      )}
    />
  )
}

export interface ChangelogLanguageEntry {
  locale: string
  state: LanguageDotState
}

export const CHANGELOG_LANGUAGE_STATE: Record<LanguageDotState, MessageDescriptor> = {
  published: { id: 'admin.changelog.languages.state.published', defaultMessage: 'Published' },
  needs_update: {
    id: 'admin.changelog.languages.state.needsUpdate',
    defaultMessage: 'Needs update',
  },
  draft: { id: 'admin.changelog.languages.state.draft', defaultMessage: 'Draft' },
  missing: { id: 'admin.changelog.languages.state.missing', defaultMessage: 'Not translated' },
}

export function ChangelogLanguageBar({
  ownLocale,
  entries,
  active,
  onSelect,
}: {
  ownLocale: string
  entries: ChangelogLanguageEntry[]
  active: string
  onSelect: (locale: string) => void
}) {
  const intl = useIntl()
  const canOpenLanguages = useCanOpenSettingsPage('/admin/settings/languages')
  const tab = (selected: boolean) =>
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
        id: 'admin.changelog.languages.barLabel',
        defaultMessage: 'Entry languages',
      })}
      className="flex items-center gap-1 overflow-x-auto border-b border-border/50 px-4 py-2 sm:px-6"
    >
      <button
        type="button"
        role="tab"
        aria-selected={active === ownLocale}
        onClick={() => onSelect(ownLocale)}
        className={tab(active === ownLocale)}
      >
        {languageName(ownLocale)}
        <span className="text-xs text-muted-foreground">
          <FormattedMessage id="admin.changelog.languages.original" defaultMessage="Original" />
        </span>
      </button>
      {entries.map((entry) => (
        <button
          key={entry.locale}
          type="button"
          role="tab"
          aria-selected={active === entry.locale}
          onClick={() => onSelect(entry.locale)}
          className={tab(active === entry.locale)}
          title={intl.formatMessage(CHANGELOG_LANGUAGE_STATE[entry.state])}
        >
          {languageName(entry.locale)}
          <LanguageDot state={entry.state} />
          <span className="sr-only">
            {intl.formatMessage(CHANGELOG_LANGUAGE_STATE[entry.state])}
          </span>
        </button>
      ))}
      {canOpenLanguages && (
        <Link
          to="/admin/settings/languages"
          className="ms-1 shrink-0 text-xs text-muted-foreground hover:text-foreground"
        >
          <FormattedMessage
            id="admin.changelog.languages.addInSettings"
            defaultMessage="+ Add language in Settings"
          />
        </Link>
      )}
    </div>
  )
}
