/** Picks one language from a list searched by its own name or its name here. */
import { useMemo } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { SUPPORTED_LOCALES, type SupportedLocale } from '@/lib/shared/i18n'
import { LOCALE_NATIVE_NAMES } from '@/lib/shared/languages'
import { useLanguageNames } from './use-language-name'

/** A text as searched: without case or accents, so "espanol" finds Español. */
const searchable = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/** Whether a language's names contain the search, keeping the list in its order. */
function matches(_code: string, search: string, names: string[] = []): number {
  return names.some((name) => searchable(name).includes(searchable(search))) ? 1 : 0
}

export function LanguagePickerDialog({
  title,
  exclude,
  onPick,
  onClose,
}: {
  title: string
  /** Languages left out of the list. */
  exclude: readonly string[]
  onPick: (language: SupportedLocale) => void
  onClose: () => void
}) {
  const intl = useIntl()
  const { name } = useLanguageNames()
  const languages = useMemo(
    () =>
      SUPPORTED_LOCALES.filter((l) => !exclude.includes(l))
        .map((code) => ({ code, own: LOCALE_NATIVE_NAMES[code], name: name(code) }))
        .sort((a, b) => a.name.localeCompare(b.name, intl.locale)),
    [exclude, name, intl]
  )
  const search = intl.formatMessage({
    id: 'admin.settings.language.picker.search',
    defaultMessage: 'Search languages',
  })

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="gap-0 p-0 sm:max-w-md">
        <DialogHeader className="px-6 pt-6 pb-4">
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <Command
          label={search}
          filter={matches}
          className="rounded-none border-0 bg-transparent shadow-none"
        >
          <CommandInput autoFocus placeholder={search} />
          <CommandList className="max-h-72">
            <CommandEmpty>
              <FormattedMessage
                id="admin.settings.language.picker.empty"
                defaultMessage="No match"
              />
            </CommandEmpty>
            <CommandGroup className="p-2">
              {languages.map((l) => (
                <CommandItem
                  key={l.code}
                  value={l.code}
                  keywords={[l.own, l.name]}
                  onSelect={() => onPick(l.code)}
                  className="cursor-pointer justify-between gap-4 px-4"
                >
                  <span lang={l.code} dir="auto">
                    {l.own}
                  </span>
                  <span className="text-muted-foreground">{l.name}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  )
}
