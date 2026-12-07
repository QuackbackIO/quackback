/**
 * The Language card on Settings > General: the main language, which the team
 * writes in and which a person gets when they have not chosen a language and
 * their browser's is not available. Changing it asks first, naming what
 * happens to the help center (articles relabelled, or swapped with their
 * versions in that language), with counts from the workspace. Also the
 * switch that translates feedback posts for visitors.
 */
import { lazy, Suspense, useState } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { SettingRow, SettingRows } from '@/components/admin/settings/setting-row'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { AUTOSAVE } from '@/lib/client/autosave'
import { useWorkspaceSettings } from '@/lib/client/hooks/use-root-context'
import { updateLanguageSettingsFn } from '@/lib/server/functions/language-settings'
import { SUPPORTED_LOCALES, type SupportedLocale } from '@/lib/shared/i18n'
import type { LanguageConfig } from '@/lib/shared/types/settings'
import { useLanguageNames } from './use-language-name'
import { PostTranslationRow } from './post-translation-row'
import { ChangelogLanguagesRow } from './changelog-languages-row'

// The confirmation loads when a new main language is picked, not with the page.
const MainLanguageConfirm = lazy(() => import('./main-language-confirm'))

const DEFAULT_CONFIG: LanguageConfig = {
  mainLanguage: 'en',
  translatePosts: false,
  changelogLanguages: [],
}

export function LanguageCard() {
  const intl = useIntl()
  const router = useRouter()
  const queryClient = useQueryClient()
  const { option } = useLanguageNames()
  const stored = useWorkspaceSettings()?.languageConfig ?? DEFAULT_CONFIG
  const [config, setConfig] = useState<LanguageConfig>(stored)
  const [pending, setPending] = useState<SupportedLocale | null>(null)

  const save = useMutation({
    meta: AUTOSAVE,
    mutationFn: (data: { mainLanguage: SupportedLocale }) => updateLanguageSettingsFn({ data }),
    onSuccess: (next) => {
      setConfig(next)
      // The root context carries the settings every page reads, and the help
      // center's settings follow the main language.
      void router.invalidate()
      void queryClient.invalidateQueries({ queryKey: ['settings'] })
    },
  })

  const main = config.mainLanguage

  return (
    <SettingsCard
      title={intl.formatMessage({
        id: 'admin.settings.language.title',
        defaultMessage: 'Language',
      })}
    >
      <SettingRows>
        <SettingRow
          label={
            <FormattedMessage
              id="admin.settings.language.main.label"
              defaultMessage="Main language"
            />
          }
          description={
            <FormattedMessage
              id="admin.settings.language.main.description"
              defaultMessage="The language you write your articles, boards and messages in."
            />
          }
          htmlFor="main-language"
          control={
            <Select
              value={main}
              onValueChange={(next) => {
                if (next !== main) setPending(next as SupportedLocale)
              }}
              disabled={save.isPending}
            >
              <SelectTrigger id="main-language" className="w-56">
                <SelectValue>{option(main)}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {SUPPORTED_LOCALES.map((locale) => (
                  <SelectItem key={locale} value={locale}>
                    {option(locale)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
        <PostTranslationRow on={config.translatePosts} onSaved={setConfig} />
        <ChangelogLanguagesRow config={config} onSaved={setConfig} disabled={save.isPending} />
      </SettingRows>

      {pending && (
        <Suspense fallback={null}>
          <MainLanguageConfirm
            to={pending}
            onClose={() => setPending(null)}
            onConfirm={async (mainLanguage) => {
              await save.mutateAsync({ mainLanguage })
              setPending(null)
            }}
          />
        </Suspense>
      )}
    </SettingsCard>
  )
}
