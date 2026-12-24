import { FormattedMessage, useIntl } from 'react-intl'
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { InlineSpinner } from '@/components/admin/settings/inline-spinner'
import {
  getCategoryTranslationStatusesFn,
  listCategoryTranslationsFn,
  upsertCategoryTranslationFn,
  deleteCategoryTranslationFn,
} from '@/lib/server/functions/help-center-translations'
import { cn } from '@/lib/shared/utils'
import type { KbCategoryId } from '@quackback/ids'
import { isRtlLocale, type SupportedLocale } from '@/lib/shared/i18n'
import { LanguageDot, languageName } from './article-language-bar'

/**
 * The collection's name and description in each other language of the help
 * center, one language at a time from a language bar. A collection has no
 * publish state per language: a name in a language is its version there.
 */
export function CategoryTranslationsSection({ categoryId }: { categoryId: KbCategoryId }) {
  const intl = useIntl()
  const [selection, setSelection] = useState<string | null>(null)
  const statusesQuery = useQuery({
    queryKey: ['help-center', 'category-translation-statuses', categoryId],
    queryFn: () => getCategoryTranslationStatusesFn({ data: { categoryId } }),
  })
  // The help center's languages, less the one the collection's own name is in.
  const statuses = statusesQuery.data ?? []

  const locale = statuses.find((s) => s.locale === selection)?.locale ?? statuses[0]?.locale
  if (!locale) return null

  return (
    <div className="space-y-2 rounded-lg border border-border/50 p-3">
      <Label>
        <FormattedMessage
          id="admin.helpCenter.categoryTranslationsSection.otherLanguages"
          defaultMessage="Other languages"
        />
      </Label>
      <div
        role="tablist"
        aria-label={intl.formatMessage({
          id: 'admin.helpCenter.categoryTranslationsSection.collectionLanguages',
          defaultMessage: 'Collection languages',
        })}
        className="flex flex-wrap gap-1"
      >
        {statuses.map((s) => (
          <button
            key={s.locale}
            type="button"
            role="tab"
            aria-selected={locale === s.locale}
            onClick={() => setSelection(s.locale)}
            className={cn(
              'flex items-center gap-1.5 rounded-md px-2 py-0.5 text-sm',
              locale === s.locale
                ? 'bg-muted text-foreground'
                : 'text-muted-foreground hover:bg-muted/60'
            )}
          >
            {languageName(s.locale)}
            <LanguageDot state={s.status === 'translated' ? 'published' : 'missing'} />
          </button>
        ))}
      </div>

      <CategoryTranslationFields
        key={`${categoryId}:${locale}`}
        categoryId={categoryId}
        locale={locale}
        onChanged={() => void statusesQuery.refetch()}
      />
    </div>
  )
}

function CategoryTranslationFields({
  categoryId,
  locale,
  onChanged,
}: {
  categoryId: KbCategoryId
  locale: string
  onChanged: () => void
}) {
  const intl = useIntl()
  const client = useQueryClient()
  const queryKey = ['help-center', 'category-translation', categoryId, locale]
  const translation = useQuery({
    queryKey,
    queryFn: async () => {
      const rows = await listCategoryTranslationsFn({ data: { categoryId } })
      return rows.find((row) => row.locale === locale) ?? null
    },
    // Reopen a language with a fresh read, as before.
    gcTime: 0,
  })
  // The server supplies defaults only for fields the editor hasn't touched.
  // An empty string is an intentional edit.
  const [draft, setDraft] = useState<{ name?: string; description?: string }>({})
  const [saving, setSaving] = useState(false)
  const name = draft.name ?? translation.data?.name ?? ''
  const description = draft.description ?? translation.data?.description ?? ''
  const canSave = translation.isSuccess && !!name.trim() && !saving

  async function handleSave() {
    if (!canSave) return
    setSaving(true)
    try {
      const saved = await upsertCategoryTranslationFn({
        data: {
          categoryId,
          locale: locale as SupportedLocale,
          name,
          description: description || undefined,
        },
      })
      client.setQueryData(queryKey, saved)
      onChanged()
    } finally {
      setSaving(false)
    }
  }

  async function handleDelete() {
    setSaving(true)
    try {
      await deleteCategoryTranslationFn({ data: { categoryId, locale: locale as SupportedLocale } })
      client.setQueryData(queryKey, null)
      setDraft((current) => (current === draft ? {} : current))
      onChanged()
    } finally {
      setSaving(false)
    }
  }

  const current = languageName(locale)
  // The name and description are written in the language on screen.
  const textLang = { lang: locale, dir: isRtlLocale(locale) ? 'rtl' : 'ltr' }
  return (
    <>
      <Input
        value={name}
        onChange={(e) => setDraft({ ...draft, name: e.target.value })}
        placeholder={intl.formatMessage(
          {
            id: 'admin.helpCenter.categoryTranslationsSection.nameIn',
            defaultMessage: 'Name in {language}',
          },
          { language: current }
        )}
        aria-label={intl.formatMessage(
          {
            id: 'admin.helpCenter.categoryTranslationsSection.nameIn',
            defaultMessage: 'Name in {language}',
          },
          { language: current }
        )}
        {...textLang}
      />
      <Input
        value={description}
        onChange={(e) => setDraft({ ...draft, description: e.target.value })}
        placeholder={intl.formatMessage(
          {
            id: 'admin.helpCenter.categoryTranslationsSection.descriptionInOptional',
            defaultMessage: 'Description in {language} (optional)',
          },
          { language: current }
        )}
        aria-label={intl.formatMessage(
          {
            id: 'admin.helpCenter.categoryTranslationsSection.descriptionIn',
            defaultMessage: 'Description in {language}',
          },
          { language: current }
        )}
        {...textLang}
      />
      <div className="flex justify-between">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={saving || !translation.data?.name.trim()}
          onClick={handleDelete}
        >
          <FormattedMessage
            id="admin.helpCenter.categoryTranslationsSection.clear"
            defaultMessage="Clear"
          />
        </Button>
        <Button type="button" size="sm" disabled={!canSave} onClick={handleSave}>
          <InlineSpinner visible={saving} />
          <FormattedMessage
            id="admin.helpCenter.categoryTranslationsSection.saveName"
            defaultMessage={'Save {language} name'}
            values={{ language: current }}
          />
        </Button>
      </div>
    </>
  )
}
