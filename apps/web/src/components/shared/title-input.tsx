import type { Control, FieldValues, Path } from 'react-hook-form'
import { FormControl, FormField, FormItem, FormMessage } from '@/components/ui/form'
import { useOptionalIntl } from '@/components/ui/use-optional-intl'

interface TitleInputProps<T extends FieldValues = FieldValues> {
  control: Control<T, unknown, any>
  name?: Path<T>
  placeholder?: string
  autoFocus?: boolean
  /** The language the title is written in, and its direction. */
  lang?: string
  dir?: 'ltr' | 'rtl'
}

export function TitleInput<T extends FieldValues = FieldValues>({
  control,
  name = 'title' as Path<T>,
  placeholder: placeholderProp,
  autoFocus = false,
  lang,
  dir,
}: TitleInputProps<T>) {
  const intl = useOptionalIntl()
  const placeholder =
    placeholderProp ??
    intl.formatMessage({ id: 'ui.titleInput.placeholder', defaultMessage: 'Title' })
  return (
    <FormField
      control={control}
      name={name}
      render={({ field }) => (
        <FormItem>
          <FormControl>
            <input
              type="text"
              aria-label={placeholder}
              placeholder={placeholder}
              className="w-full text-lg sm:text-xl font-semibold bg-transparent border-0 outline-none placeholder:text-muted-foreground/50"
              autoFocus={autoFocus}
              lang={lang}
              dir={dir}
              {...field}
            />
          </FormControl>
          <FormMessage />
        </FormItem>
      )}
    />
  )
}
