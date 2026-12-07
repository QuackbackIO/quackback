import { errorText } from '@/lib/client/error-text'
import { ENGLISH_INTL } from '@/components/ui/use-optional-intl'
import { useState } from 'react'
import { FormattedMessage, useIntl, type IntlShape } from 'react-intl'
import { Link } from '@tanstack/react-router'
import { TrashIcon } from '@heroicons/react/24/solid'
import { SettingRow, SettingRows } from '@/components/admin/settings/setting-row'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { InlineSpinner } from '@/components/admin/settings/inline-spinner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  useUpdateHelpCenterSeo,
  useEnableHelpCenterLocale,
  useDisableHelpCenterLocale,
  useUpdateHelpCenterLocaleChrome,
} from '@/lib/client/mutations/settings'
import { SUPPORTED_LOCALES, type SupportedLocale } from '@/lib/shared/i18n'
import type { HelpCenterConfig } from '@/lib/shared/types/settings'
import { SectionDomainSettingsCard } from '@/components/admin/settings/section-domain-card'
import { LOCALE_NATIVE_NAMES } from '@/lib/shared/locale-names'
import { useLanguageNames } from '@/components/admin/settings/language/use-language-name'
import { AreaMessages } from '@/components/shared/area-messages'
import { AutoTranslateCard } from './auto-translate-card'

const LOCALE_LABELS: Record<string, string> = LOCALE_NATIVE_NAMES

interface LocaleChromeValues {
  homepageTitle: string
  homepageDescription: string
  searchPlaceholder: string
}

/** The reason the texts cannot be saved, or null when they can. */
export function localeChromeError(
  values: LocaleChromeValues,
  intl: IntlShape = ENGLISH_INTL
): string | null {
  if (!values.homepageTitle.trim()) {
    return intl.formatMessage({
      id: 'admin.settings.channels.helpCenterDomains.titleRequired',
      defaultMessage: 'Add a homepage title.',
    })
  }
  if (values.homepageTitle.length > 200) {
    return intl.formatMessage(
      {
        id: 'admin.settings.channels.helpCenterDomains.titleTooLong',
        defaultMessage: 'The homepage title can be up to {max, number} characters.',
      },
      { max: 200 }
    )
  }
  if (values.homepageDescription.length > 500) {
    return intl.formatMessage(
      {
        id: 'admin.settings.channels.helpCenterDomains.descriptionTooLong',
        defaultMessage: 'The homepage description can be up to {max, number} characters.',
      },
      { max: 500 }
    )
  }
  if (values.searchPlaceholder.length > 200) {
    return intl.formatMessage(
      {
        id: 'admin.settings.channels.helpCenterDomains.placeholderTooLong',
        defaultMessage: 'The search placeholder can be up to {max, number} characters.',
      },
      { max: 200 }
    )
  }
  return null
}

interface DomainsLanguagesTabProps {
  config: HelpCenterConfig
}

export function DomainsLanguagesTab({ config }: DomainsLanguagesTabProps) {
  return (
    <div className="space-y-6">
      <SectionDomainSettingsCard section="help" />
      <IndexingCard indexable={config.seo.indexable} />
      <LocalesCard locales={config.locales} />
      <AutoTranslateCard autoTranslate={config.autoTranslate} locales={config.locales} />
    </div>
  )
}

// ============================================================================
// Indexing
// ============================================================================

function IndexingCard({ indexable }: { indexable: boolean }) {
  const intl = useIntl()
  const updateSeo = useUpdateHelpCenterSeo()
  const [checked, setChecked] = useState(indexable)

  function handleChange(next: boolean) {
    setChecked(next)
    updateSeo.mutate({ indexable: next }, { onError: () => setChecked(!next) })
  }

  return (
    <SettingsCard
      title={intl.formatMessage({
        id: 'admin.settings.channels.helpCenterDomains.indexingTitle',
        defaultMessage: 'Indexing',
      })}
      description={intl.formatMessage({
        id: 'admin.settings.channels.helpCenterDomains.indexingDescription',
        defaultMessage: 'Control whether search engines can crawl /hc.',
      })}
    >
      <SettingRows>
        <SettingRow
          label={intl.formatMessage({
            id: 'admin.settings.channels.helpCenterDomains.indexable',
            defaultMessage: 'Allow search engines to index the help center',
          })}
          htmlFor="hc-indexable"
          description={intl.formatMessage({
            id: 'admin.settings.channels.helpCenterDomains.indexableDescription',
            defaultMessage:
              'Off adds a noindex tag to every /hc page and removes it from the sitemap and robots.txt',
          })}
          control={<Switch id="hc-indexable" checked={checked} onCheckedChange={handleChange} />}
        />
      </SettingRows>
    </SettingsCard>
  )
}

// ============================================================================
// Locales
// ============================================================================

function LocalesCard({ locales }: { locales: HelpCenterConfig['locales'] }) {
  const intl = useIntl()
  const enableLocale = useEnableHelpCenterLocale()
  const disableLocale = useDisableHelpCenterLocale()
  const candidates = SUPPORTED_LOCALES.filter(
    (l) => l !== locales.default && !locales.additional.includes(l)
  )
  const [pendingLocale, setPendingLocale] = useState<SupportedLocale | ''>('')

  return (
    <SettingsCard
      title={intl.formatMessage({
        id: 'admin.settings.channels.helpCenterDomains.languagesTitle',
        defaultMessage: 'Languages',
      })}
      description={intl.formatMessage({
        id: 'admin.settings.channels.helpCenterDomains.languagesDescription',
        defaultMessage: 'Add a language to translate your articles and collections into it.',
      })}
    >
      <div className="space-y-4">
        <ul className="divide-y divide-border/50">
          <AreaMessages area="languageSettings">
            <MainLanguageRow locale={locales.default} />
          </AreaMessages>
          {locales.additional.map((locale) => (
            <LocaleRow
              key={locale}
              locale={locale}
              chrome={locales.chrome[locale]}
              onDisable={() => disableLocale.mutate(locale as SupportedLocale)}
              disabling={disableLocale.isPending}
            />
          ))}
        </ul>

        {candidates.length > 0 && (
          <div className="flex items-center gap-2">
            <Select
              value={pendingLocale}
              onValueChange={(v) => setPendingLocale(v as SupportedLocale)}
            >
              <SelectTrigger className="w-48">
                <SelectValue
                  placeholder={intl.formatMessage({
                    id: 'admin.settings.channels.helpCenterDomains.addLanguage',
                    defaultMessage: 'Add a language…',
                  })}
                />
              </SelectTrigger>
              <SelectContent>
                {candidates.map((l) => (
                  <SelectItem key={l} value={l}>
                    {LOCALE_LABELS[l] ?? l}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              variant="outline"
              size="sm"
              disabled={!pendingLocale || enableLocale.isPending}
              onClick={() => {
                if (!pendingLocale) return
                enableLocale.mutate(
                  {
                    locale: pendingLocale,
                    chrome: {
                      homepageTitle: 'How can we help?',
                      homepageDescription: '',
                      searchPlaceholder: '',
                    },
                  },
                  { onSuccess: () => setPendingLocale('') }
                )
              }}
            >
              <InlineSpinner visible={enableLocale.isPending} />
              <FormattedMessage
                id="admin.settings.channels.helpCenterDomains.add"
                defaultMessage="Add"
              />
            </Button>
          </div>
        )}
        {enableLocale.isError && (
          <p className="text-xs text-destructive">
            {errorText(
              enableLocale.error,
              intl.formatMessage({
                id: 'admin.settings.channels.helpCenterDomains.enableFailed',
                defaultMessage: 'Could not add that language',
              })
            )}
          </p>
        )}
      </div>
    </SettingsCard>
  )
}

/** The main language, which is set on Settings > General, not here. */
function MainLanguageRow({ locale }: { locale: string }) {
  const { name } = useLanguageNames()
  return (
    <li className="flex items-center justify-between gap-4 py-3" data-testid="hc-main-language">
      <span className="text-sm font-medium">{name(locale)}</span>
      <span className="text-[13px] text-muted-foreground">
        <FormattedMessage
          id="admin.settings.language.helpCenter.main"
          defaultMessage="Main language"
        />
        {' · '}
        <Link
          to="/admin/settings/general"
          className="text-foreground underline-offset-4 hover:underline"
        >
          <FormattedMessage
            id="admin.settings.language.helpCenter.change"
            defaultMessage="Change in General"
          />
        </Link>
      </span>
    </li>
  )
}

function LocaleRow({
  locale,
  chrome,
  onDisable,
  disabling,
}: {
  locale: string
  chrome: HelpCenterConfig['locales']['chrome'][string] | undefined
  onDisable: () => void
  disabling: boolean
}) {
  const [editing, setEditing] = useState(false)
  const [homepageTitle, setHomepageTitle] = useState(chrome?.homepageTitle ?? '')
  const [homepageDescription, setHomepageDescription] = useState(chrome?.homepageDescription ?? '')
  const [searchPlaceholder, setSearchPlaceholder] = useState(chrome?.searchPlaceholder ?? '')
  const intl = useIntl()
  const updateChrome = useUpdateHelpCenterLocaleChrome()
  const [invalid, setInvalid] = useState<string | null>(null)

  function save() {
    const next = { homepageTitle, homepageDescription, searchPlaceholder }
    const saved = {
      homepageTitle: chrome?.homepageTitle ?? '',
      homepageDescription: chrome?.homepageDescription ?? '',
      searchPlaceholder: chrome?.searchPlaceholder ?? '',
    }
    if (
      next.homepageTitle === saved.homepageTitle &&
      next.homepageDescription === saved.homepageDescription &&
      next.searchPlaceholder === saved.searchPlaceholder
    ) {
      setInvalid(null)
      return
    }
    const error = localeChromeError(next, intl)
    setInvalid(error)
    if (error) return
    updateChrome.mutate({ locale: locale as SupportedLocale, chrome: next })
  }

  return (
    <li className="py-3">
      <div className="flex items-center justify-between">
        <span className="text-sm font-medium">{LOCALE_LABELS[locale] ?? locale}</span>
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={() => setEditing((v) => !v)}>
            {editing
              ? intl.formatMessage({
                  id: 'admin.settings.channels.helpCenterDomains.close',
                  defaultMessage: 'Close',
                })
              : intl.formatMessage({
                  id: 'admin.settings.channels.helpCenterDomains.editTexts',
                  defaultMessage: 'Edit texts',
                })}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            aria-label={intl.formatMessage(
              {
                id: 'admin.settings.channels.helpCenterDomains.removeLanguage',
                defaultMessage: 'Remove {language}',
              },
              { language: LOCALE_LABELS[locale] ?? locale }
            )}
            disabled={disabling}
            onClick={onDisable}
          >
            <TrashIcon className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
      {editing && (
        <div className="mt-3 space-y-2">
          <Input
            value={homepageTitle}
            onChange={(e) => setHomepageTitle(e.target.value)}
            onBlur={save}
            placeholder={intl.formatMessage({
              id: 'admin.settings.channels.helpCenterDomains.homepageTitle',
              defaultMessage: 'Homepage title',
            })}
            aria-label={intl.formatMessage({
              id: 'admin.settings.channels.helpCenterDomains.homepageTitle',
              defaultMessage: 'Homepage title',
            })}
          />
          <Input
            value={homepageDescription}
            onChange={(e) => setHomepageDescription(e.target.value)}
            onBlur={save}
            placeholder={intl.formatMessage({
              id: 'admin.settings.channels.helpCenterDomains.homepageDescription',
              defaultMessage: 'Homepage description',
            })}
            aria-label={intl.formatMessage({
              id: 'admin.settings.channels.helpCenterDomains.homepageDescription',
              defaultMessage: 'Homepage description',
            })}
          />
          <Input
            value={searchPlaceholder}
            onChange={(e) => setSearchPlaceholder(e.target.value)}
            onBlur={save}
            placeholder={intl.formatMessage({
              id: 'admin.settings.channels.helpCenterDomains.searchPlaceholder',
              defaultMessage: 'Search placeholder',
            })}
            aria-label={intl.formatMessage({
              id: 'admin.settings.channels.helpCenterDomains.searchPlaceholder',
              defaultMessage: 'Search placeholder',
            })}
          />
          {invalid && (
            <p role="alert" className="text-xs text-destructive">
              {invalid}
            </p>
          )}
        </div>
      )}
    </li>
  )
}
