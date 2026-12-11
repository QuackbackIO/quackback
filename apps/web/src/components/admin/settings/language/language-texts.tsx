/**
 * Short customer-facing texts with a version in each supported language: one
 * tab per language over the same fields. Edits save as the person types; an
 * AI draft waits in the fields until it is saved.
 */
import { useId, useState, type ReactNode } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { Link } from '@tanstack/react-router'
import { toast } from 'sonner'
import { ArrowPathIcon } from '@heroicons/react/24/solid'
import { languagePanel, LanguageTabs, LanguageTag } from '@/components/admin/language-tabs'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useDebouncedSave } from '@/lib/client/hooks/use-debounced-save'
import { isRtlLocale } from '@/lib/shared/i18n'
import { settingsLanguageName } from '@/lib/shared/languages'
import {
  hasText,
  type SettingsTexts,
  type TextDraft,
  type TextLanguages,
} from '@/lib/shared/settings-texts'

const SAVE_DELAY_MS = 800

export interface LanguageTextField {
  key: string
  /** The input's element id. */
  id: string
  label: string
  maxLength: number
  placeholder?: string
  hint?: ReactNode
  multiline?: boolean
  /** Shown for the languages added to the default one only. */
  extraOnly?: boolean
}

export function LanguageTexts({
  languages,
  fields,
  saved,
  onSave,
  onDraft,
  canAddLanguage,
}: {
  languages: TextLanguages
  fields: readonly LanguageTextField[]
  /** A language's saved texts. */
  saved: (language: string) => Readonly<Record<string, string | undefined>>
  onSave: (language: string, texts: SettingsTexts) => void
  /** Asks AI for `language`'s version of the default language's texts. */
  onDraft: (language: string, texts: SettingsTexts) => Promise<TextDraft>
  /** The viewer can open the Languages page. */
  canAddLanguage: boolean
}) {
  const intl = useIntl()
  const name = (language: string) => settingsLanguageName(intl, language)
  const { defaultLanguage, extra, held, canTranslate } = languages
  const tabsId = useId()
  const [selected, setSelected] = useState(defaultLanguage)
  // What was typed or drafted here, by language, over the saved texts.
  const [edits, setEdits] = useState<Record<string, SettingsTexts>>({})
  // Languages whose fields hold an AI draft that is not saved yet.
  const [drafts, setDrafts] = useState<ReadonlySet<string>>(new Set())
  // Languages with no version whose fields were opened to write one.
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set())
  const [drafting, setDrafting] = useState<string | null>(null)

  const { queue, flush } = useDebouncedSave<{ language: string; texts: SettingsTexts }>(
    (pending) => onSave(pending.language, pending.texts),
    SAVE_DELAY_MS
  )

  // A language removed on the Languages page takes its tab with it.
  const active = extra.includes(selected) ? selected : defaultLanguage
  const isDefault = active === defaultLanguage
  const readOnly = held.includes(active)
  const isDraft = drafts.has(active)

  const fieldsOf = (language: string) =>
    fields.filter((field) => language !== defaultLanguage || !field.extraOnly)
  const valuesOf = (language: string): SettingsTexts => {
    if (edits[language]) return edits[language]
    const texts = saved(language)
    return Object.fromEntries(fieldsOf(language).map(({ key }) => [key, texts[key] ?? '']))
  }
  const values = valuesOf(active)
  const defaults = valuesOf(defaultLanguage)
  const isEmpty = !isDefault && !opened.has(active) && !hasText(values)

  const without = (set: ReadonlySet<string>, language: string) =>
    new Set([...set].filter((other) => other !== language))

  function select(language: string) {
    flush()
    setSelected(language)
  }

  function change(key: string, value: string) {
    const next = { ...values, [key]: value }
    setEdits((prev) => ({ ...prev, [active]: next }))
    // Clearing every field leaves them there to write in.
    setOpened((prev) => new Set(prev).add(active))
    if (!isDraft) queue({ language: active, texts: next })
  }

  function saveDraft() {
    setDrafts((prev) => without(prev, active))
    onSave(active, values)
  }

  function discardDraft() {
    setDrafts((prev) => without(prev, active))
    setOpened((prev) => without(prev, active))
    setEdits(({ [active]: _discarded, ...rest }) => rest)
  }

  async function translate() {
    const language = active
    setDrafting(language)
    const result = await onDraft(language, defaults).catch((): TextDraft => ({ kind: 'failed' }))
    setDrafting(null)
    if (result.kind === 'draft') {
      const empty = valuesOf(language)
      setEdits((prev) => ({ ...prev, [language]: { ...empty, ...result.texts } }))
      setDrafts((prev) => new Set(prev).add(language))
      return
    }
    toast.error(
      result.kind === 'paused'
        ? intl.formatMessage({
            id: 'admin.settings.language.texts.paused',
            defaultMessage: 'AI usage for this period is used up.',
          })
        : intl.formatMessage({
            id: 'admin.settings.language.texts.failed',
            defaultMessage: 'The translation failed. Try again.',
          })
    )
  }

  return (
    <div className="space-y-4">
      <LanguageTabs
        id={tabsId}
        active={active}
        onSelect={select}
        label={intl.formatMessage({
          id: 'admin.settings.language.texts.tabs',
          defaultMessage: 'Languages',
        })}
        className="flex-wrap"
        wrap
        tabs={[defaultLanguage, ...extra].map((locale) => ({
          locale,
          mark:
            locale === defaultLanguage ? (
              <LanguageTag>
                <FormattedMessage
                  id="admin.settings.language.texts.default"
                  defaultMessage="Default"
                />
              </LanguageTag>
            ) : undefined,
        }))}
      >
        {extra.length === 0 && canAddLanguage ? (
          <Link
            to="/admin/settings/languages"
            className="ps-2 text-[13px] text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
          >
            <FormattedMessage
              id="admin.settings.language.texts.add"
              defaultMessage="Add a language"
            />
          </Link>
        ) : null}
      </LanguageTabs>

      <div {...languagePanel(tabsId, active)} className="space-y-4">
        {isEmpty ? (
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 rounded-field border border-border/50 px-4 py-3">
            <p className="text-[13px] text-muted-foreground">
              <FormattedMessage
                id="admin.settings.language.texts.missing"
                defaultMessage="No {language} version yet. Readers see {main}."
                values={{ language: name(active), main: name(defaultLanguage) }}
              />
            </p>
            {readOnly ? null : (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={drafting !== null}
                  onClick={() => setOpened((prev) => new Set(prev).add(active))}
                >
                  <FormattedMessage
                    id="admin.settings.language.texts.write"
                    defaultMessage="Write it"
                  />
                </Button>
                {canTranslate && hasText(defaults) ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={drafting !== null}
                    onClick={() => void translate()}
                  >
                    {drafting === active ? (
                      <ArrowPathIcon className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
                    ) : null}
                    <FormattedMessage
                      id="admin.settings.language.texts.translate"
                      defaultMessage="Translate with AI"
                    />
                  </Button>
                ) : null}
              </div>
            )}
          </div>
        ) : (
          fieldsOf(active).map((field) => {
            const { id } = field
            const control = {
              id,
              lang: active,
              dir: isRtlLocale(active) ? 'rtl' : 'ltr',
              value: values[field.key] ?? '',
              maxLength: field.maxLength,
              placeholder: (isDefault ? '' : defaults[field.key]) || field.placeholder,
              disabled: readOnly,
              onChange: (event: { target: { value: string } }) =>
                change(field.key, event.target.value),
              onBlur: flush,
            }
            return (
              <div key={`${active}-${field.key}`} className="space-y-1.5">
                <Label htmlFor={id}>{field.label}</Label>
                {field.multiline ? <Textarea rows={2} {...control} /> : <Input {...control} />}
                {field.hint ? <p className="text-xs text-muted-foreground">{field.hint}</p> : null}
              </div>
            )
          })
        )}

        {isDraft ? (
          <div className="flex items-center justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={discardDraft}>
              <FormattedMessage
                id="admin.settings.language.texts.discard"
                defaultMessage="Discard"
              />
            </Button>
            <Button size="sm" onClick={saveDraft}>
              <FormattedMessage id="admin.settings.language.texts.save" defaultMessage="Save" />
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  )
}
