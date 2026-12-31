import { useQuery } from '@tanstack/react-query'
import { useOptionalIntl } from '@/components/ui/use-optional-intl'
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from '@/components/ui/dropdown-menu'
import { getCopilotLanguagesFn } from '@/lib/server/functions/copilot-languages'
import {
  translateLanguagesBySupport,
  type TranslateLanguage,
} from '@/lib/shared/assistant/copilot-contract'

/**
 * Copilot's "Translate to" submenu: the workspace's supported languages, then
 * every other. The list is read as the menu around it opens.
 */
export function TranslateToMenu({ onPick }: { onPick: (language: string) => void }) {
  const intl = useOptionalIntl()
  const { data } = useQuery({
    queryKey: ['settings', 'textLanguages', 'copilot'],
    queryFn: () => getCopilotLanguagesFn(),
    staleTime: 5 * 60 * 1000,
  })
  const { supported, rest } = translateLanguagesBySupport(data ?? [])
  const item = (language: TranslateLanguage) => (
    <DropdownMenuItem key={language.value} onClick={() => onPick(language.value)}>
      {language.label}
    </DropdownMenuItem>
  )
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        {intl.formatMessage({
          id: 'admin.inbox.copilotPanel.translateTo',
          defaultMessage: 'Translate to',
        })}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        {supported.map(item)}
        {supported.length > 0 && <DropdownMenuSeparator />}
        {rest.map(item)}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}
