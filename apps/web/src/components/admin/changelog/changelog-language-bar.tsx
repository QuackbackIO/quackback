/**
 * The languages above a changelog entry's title: the entry's own language
 * first, then each language the changelog offers with a dot for where its
 * version stands (published, needs update, draft, missing).
 */
import { FormattedMessage, useIntl, type MessageDescriptor } from 'react-intl'
import { Link } from '@tanstack/react-router'
import { useCanOpenSettingsPage } from '@/lib/client/hooks/use-permission'
import { LanguageTabs, LanguageTag } from '@/components/admin/language-tabs'
import { cn } from '@/lib/shared/utils'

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
  id,
  active,
  onSelect,
  ownLocale,
  entries,
}: {
  /** The tabs' `id`. */
  id: string
  active: string
  onSelect: (locale: string) => void
  ownLocale: string
  entries: ChangelogLanguageEntry[]
}) {
  const intl = useIntl()
  const canOpenLanguages = useCanOpenSettingsPage('/admin/settings/languages')
  const current = entries.find((e) => e.locale === active)
  return (
    <>
      <LanguageTabs
        id={id}
        active={active}
        onSelect={onSelect}
        label={intl.formatMessage({
          id: 'admin.changelog.languages.barLabel',
          defaultMessage: 'Entry languages',
        })}
        className="border-b border-border/50 px-4 py-2 sm:px-6"
        tabs={[
          {
            locale: ownLocale,
            mark: (
              <LanguageTag>
                <FormattedMessage
                  id="admin.changelog.languages.original"
                  defaultMessage="Original"
                />
              </LanguageTag>
            ),
          },
          ...entries.map(({ locale, state }) => ({
            locale,
            title: intl.formatMessage(CHANGELOG_LANGUAGE_STATE[state]),
            mark: (
              <>
                <LanguageDot state={state} />
                <span className="sr-only">
                  {intl.formatMessage(CHANGELOG_LANGUAGE_STATE[state])}
                </span>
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
              id="admin.changelog.languages.addInSettings"
              defaultMessage="+ Add language in Settings"
            />
          </Link>
        )}
      </LanguageTabs>
      {active !== ownLocale && current && (
        <p role="status" className="px-4 pt-1 text-xs text-muted-foreground sm:px-6">
          <bdi>{intl.formatDisplayName(active, { type: 'language' }) ?? active}</bdi> ·{' '}
          {intl.formatMessage(CHANGELOG_LANGUAGE_STATE[current.state])}
        </p>
      )}
    </>
  )
}
