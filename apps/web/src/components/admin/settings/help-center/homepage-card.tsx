/**
 * The help center homepage's texts, in each supported language. The default
 * language's are the help center's own; every other language has an entry in
 * the stored `locales.chrome`.
 */
import { useTransition } from 'react'
import { useIntl } from 'react-intl'
import { useRouter } from '@tanstack/react-router'
import { useSuspenseQuery } from '@tanstack/react-query'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import {
  LanguageTexts,
  type LanguageTextField,
} from '@/components/admin/settings/language/language-texts'
import { usePermission } from '@/lib/client/hooks/use-permission'
import {
  useUpdateHelpCenterConfig,
  useUpdateHelpCenterLocaleChrome,
} from '@/lib/client/mutations/settings'
import { settingsTextsQueries } from '@/lib/client/queries/settings-texts'
import { draftHelpCenterTextsFn } from '@/lib/server/functions/settings-texts-drafts'
import type { SupportedLocale } from '@/lib/shared/i18n'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { HELP_CENTER_TEXT_LIMITS, type SettingsTexts } from '@/lib/shared/settings-texts'
import type { HelpCenterConfig } from '@/lib/shared/types/settings'

export function HomepageCard({ config }: { config: HelpCenterConfig }) {
  const intl = useIntl()
  const router = useRouter()
  const [, startTransition] = useTransition()
  const languages = useSuspenseQuery(settingsTextsQueries.helpCenter()).data
  const canAddLanguage = usePermission(PERMISSIONS.SETTINGS_MANAGE)
  const updateConfig = useUpdateHelpCenterConfig()
  const updateChrome = useUpdateHelpCenterLocaleChrome()

  // A failed save shows the shared autosave toast, so nothing is caught here.
  const refresh = { onSuccess: () => startTransition(() => void router.invalidate()) }

  function save(language: string, texts: SettingsTexts) {
    const homepageTitle = texts.homepageTitle?.trim() ?? ''
    const homepageDescription = texts.homepageDescription ?? ''
    if (language === languages.defaultLanguage) {
      // The help center always has a title, so a blank one is not saved.
      updateConfig.mutate(
        { ...(homepageTitle ? { homepageTitle } : {}), homepageDescription },
        refresh
      )
      return
    }
    updateChrome.mutate(
      {
        locale: language as SupportedLocale,
        chrome: {
          homepageTitle,
          homepageDescription,
          searchPlaceholder: texts.searchPlaceholder ?? '',
        },
      },
      refresh
    )
  }

  const fields: LanguageTextField[] = [
    {
      key: 'homepageTitle',
      id: 'homepage-title',
      maxLength: HELP_CENTER_TEXT_LIMITS.homepageTitle,
      label: intl.formatMessage({
        id: 'admin.settings.channels.helpCenterPage.title',
        defaultMessage: 'Title',
      }),
      placeholder: intl.formatMessage({
        id: 'admin.settings.channels.helpCenterPage.titlePlaceholder',
        defaultMessage: 'How can we help?',
      }),
    },
    {
      key: 'homepageDescription',
      id: 'homepage-description',
      maxLength: HELP_CENTER_TEXT_LIMITS.homepageDescription,
      label: intl.formatMessage({
        id: 'admin.settings.channels.helpCenterPage.description',
        defaultMessage: 'Description',
      }),
      placeholder: intl.formatMessage({
        id: 'admin.settings.channels.helpCenterPage.descriptionPlaceholder',
        defaultMessage: 'Search our knowledge base or browse by category',
      }),
    },
    {
      key: 'searchPlaceholder',
      id: 'homepage-search-placeholder',
      extraOnly: true,
      maxLength: HELP_CENTER_TEXT_LIMITS.searchPlaceholder,
      label: intl.formatMessage({
        id: 'admin.settings.channels.helpCenterDomains.searchPlaceholder',
        defaultMessage: 'Search placeholder',
      }),
    },
  ]

  return (
    <SettingsCard
      title={intl.formatMessage({
        id: 'admin.settings.channels.helpCenterPage.homepage',
        defaultMessage: 'Homepage',
      })}
      description={intl.formatMessage({
        id: 'admin.settings.channels.helpCenterPage.homepageDescription',
        defaultMessage: 'Customize the help center landing page.',
      })}
    >
      <LanguageTexts
        languages={languages}
        fields={fields}
        saved={(language) =>
          language === languages.defaultLanguage
            ? {
                homepageTitle: config.homepageTitle,
                homepageDescription: config.homepageDescription,
              }
            : { ...config.locales.chrome[language] }
        }
        onSave={save}
        onDraft={(language, texts) =>
          draftHelpCenterTextsFn({ data: { language: language as SupportedLocale, texts } })
        }
        canAddLanguage={canAddLanguage}
      />
    </SettingsCard>
  )
}
