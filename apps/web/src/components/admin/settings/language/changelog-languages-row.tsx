/**
 * The Language card's changelog row: the languages changelog entries can
 * have versions in, besides the main language. Its own list, apart from the
 * help center's languages. Each pick saves at once.
 */
import { FormattedMessage, useIntl } from 'react-intl'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { ChevronDownIcon } from '@heroicons/react/16/solid'
import { SettingRow } from '@/components/admin/settings/setting-row'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { AUTOSAVE } from '@/lib/client/autosave'
import { updateLanguageSettingsFn } from '@/lib/server/functions/language-settings'
import { SUPPORTED_LOCALES, type SupportedLocale } from '@/lib/shared/i18n'
import type { LanguageConfig } from '@/lib/shared/types/settings'
import { useLanguageNames } from './use-language-name'

export function ChangelogLanguagesRow({
  config,
  onSaved,
  disabled,
}: {
  config: LanguageConfig
  onSaved: (next: LanguageConfig) => void
  disabled?: boolean
}) {
  const intl = useIntl()
  const router = useRouter()
  const queryClient = useQueryClient()
  const { name, option } = useLanguageNames()
  const save = useMutation({
    meta: AUTOSAVE,
    mutationFn: (changelogLanguages: SupportedLocale[]) =>
      updateLanguageSettingsFn({ data: { changelogLanguages } }),
    onSuccess: (next) => {
      onSaved(next)
      void router.invalidate()
      void queryClient.invalidateQueries({ queryKey: ['changelog'] })
    },
  })
  const chosen = (config.changelogLanguages ?? []) as SupportedLocale[]
  const candidates = SUPPORTED_LOCALES.filter((l) => l !== config.mainLanguage)
  const toggle = (locale: SupportedLocale, on: boolean) =>
    save.mutate(on ? [...chosen, locale] : chosen.filter((l) => l !== locale))
  const summary =
    chosen.length === 0
      ? intl.formatMessage({
          id: 'admin.settings.language.changelog.none',
          defaultMessage: 'Main language only',
        })
      : intl.formatList(chosen.map(name), { type: 'conjunction', style: 'short' })

  return (
    <SettingRow
      label={
        <FormattedMessage
          id="admin.settings.language.changelog.label"
          defaultMessage="Changelog languages"
        />
      }
      description={
        <FormattedMessage
          id="admin.settings.language.changelog.description"
          defaultMessage="Write each changelog entry in these languages too. Readers get their language, or the original."
        />
      }
      htmlFor="changelog-languages"
      control={
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              id="changelog-languages"
              type="button"
              variant="outline"
              className="w-56 justify-between font-normal"
              disabled={disabled || save.isPending}
            >
              <span className="truncate">{summary}</span>
              <ChevronDownIcon className="h-4 w-4 shrink-0 opacity-60" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-h-80 w-64 overflow-y-auto">
            {candidates.map((locale) => (
              <DropdownMenuCheckboxItem
                key={locale}
                checked={chosen.includes(locale)}
                onSelect={(e) => e.preventDefault()}
                onCheckedChange={(on) => toggle(locale, on === true)}
              >
                {option(locale)}
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      }
    />
  )
}
