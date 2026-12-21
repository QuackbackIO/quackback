/** The words every translation keeps as written, or translates one fixed way. */
import { useState } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { PencilIcon, XMarkIcon } from '@heroicons/react/24/solid'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { SettingRow, SettingRows } from '@/components/admin/settings/setting-row'
import { Button } from '@/components/ui/button'
import { SUPPORTED_LOCALES, type SupportedLocale } from '@/lib/shared/i18n'
import {
  removeGlossaryTermFn,
  saveGlossaryTermFn,
} from '@/lib/server/functions/language-settings-changes'
import {
  MAX_GLOSSARY_TERMS,
  type GlossaryTerm,
  type LanguageSettingsView,
} from '@/lib/shared/language-settings-view'
import { GlossaryTermDialog } from './glossary-term-dialog'
import { useLanguageNames } from './use-language-name'
import { useSaveLanguages } from './use-language-settings'

export function GlossaryCard({ view }: { view: LanguageSettingsView }) {
  const intl = useIntl()
  // The term being edited, or 'new'.
  const [editing, setEditing] = useState<GlossaryTerm | 'new' | null>(null)
  const save = useSaveLanguages(
    (data: { term: GlossaryTerm; replaces?: string; changedLanguages?: SupportedLocale[] }) =>
      saveGlossaryTermFn({ data })
  )
  const remove = useSaveLanguages((term: string) => removeGlossaryTermFn({ data: { term } }))
  const { glossary } = view
  const languages = view.languages.map((l) => l.language)

  return (
    <SettingsCard
      title={intl.formatMessage({
        id: 'admin.settings.language.glossary.title',
        defaultMessage: 'Glossary',
      })}
      description={intl.formatMessage({
        id: 'admin.settings.language.glossary.description',
        defaultMessage: 'Used in every translation.',
      })}
      action={
        <Button
          variant="outline"
          size="sm"
          disabled={glossary.length >= MAX_GLOSSARY_TERMS}
          onClick={() => setEditing('new')}
        >
          <FormattedMessage id="admin.settings.language.glossary.add" defaultMessage="Add term" />
        </Button>
      }
    >
      {glossary.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">
          <FormattedMessage
            id="admin.settings.language.glossary.empty"
            defaultMessage="No terms yet."
          />
        </p>
      ) : (
        <SettingRows>
          {glossary.map((term) => (
            <TermRow
              key={term.term}
              term={term}
              languages={languages}
              disabled={remove.isPending}
              onEdit={() => setEditing(term)}
              onRemove={() => remove.mutate(term.term)}
            />
          ))}
        </SettingRows>
      )}
      {editing && (
        <GlossaryTermDialog
          term={editing === 'new' ? null : editing}
          others={glossary
            .map((t) => t.term)
            .filter((name) => editing === 'new' || name !== editing.term)}
          languages={languages}
          onClose={() => setEditing(null)}
          onSave={async (next) => {
            // A refused one stays open: the list it is checked against is fresh now.
            const { result } = await save.mutateAsync({
              term: next,
              replaces: editing === 'new' ? undefined : editing.term,
              changedLanguages:
                editing === 'new'
                  ? undefined
                  : SUPPORTED_LOCALES.filter(
                      (language) => next.translations[language] !== editing.translations[language]
                    ),
            })
            if (result === 'saved') setEditing(null)
            return result
          }}
        />
      )}
    </SettingsCard>
  )
}

function TermRow({
  term,
  languages,
  disabled,
  onEdit,
  onRemove,
}: {
  term: GlossaryTerm
  languages: readonly string[]
  disabled: boolean
  onEdit: () => void
  onRemove: () => void
}) {
  const intl = useIntl()
  const { name } = useLanguageNames()
  const fixed = languages.flatMap((language) => {
    const text = term.translations[language as keyof GlossaryTerm['translations']]
    return text ? [`${name(language)}: ${text}`] : []
  })
  // A word translated only into languages no longer listed is not kept as written.
  const neverTranslated = Object.keys(term.translations).length === 0
  return (
    <SettingRow
      label={<span className="[overflow-wrap:anywhere]">{term.term}</span>}
      description={
        neverTranslated ? (
          <FormattedMessage
            id="admin.settings.language.glossary.never"
            defaultMessage="Never translated"
          />
        ) : (
          fixed.length > 0 && <span className="[overflow-wrap:anywhere]">{fixed.join(' · ')}</span>
        )
      }
      control={
        <div className="flex items-center">
          <Button
            variant="ghost"
            size="icon-sm"
            className="text-muted-foreground"
            disabled={disabled}
            aria-label={intl.formatMessage(
              { id: 'admin.settings.language.glossary.editTerm', defaultMessage: 'Edit {term}' },
              { term: term.term }
            )}
            onClick={onEdit}
          >
            <PencilIcon className="size-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            className="text-muted-foreground"
            disabled={disabled}
            aria-label={intl.formatMessage(
              {
                id: 'admin.settings.language.glossary.removeTerm',
                defaultMessage: 'Remove {term}',
              },
              { term: term.term }
            )}
            onClick={onRemove}
          >
            <XMarkIcon className="size-4" />
          </Button>
        </div>
      }
    />
  )
}
