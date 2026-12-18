import { useIntl } from 'react-intl'
import type { UseFormReturn } from 'react-hook-form'
import { RichTextEditor, type EditorDocument } from '@/components/ui/rich-text-editor'
import { FormControl, FormField, FormItem, FormMessage } from '@/components/ui/form'
import { TitleInput } from '@/components/shared/title-input'
import { FormError } from '@/components/shared/form-error'
import { useImageUpload } from '@/lib/client/hooks/use-image-upload'
import type { JSONContent } from '@tiptap/react'
import { isRtlLocale } from '@/lib/shared/i18n'

interface HelpCenterFormFieldsProps {
  // oxlint-disable-next-line @typescript-eslint/no-explicit-any
  form: UseFormReturn<any>
  contentJson: JSONContent | null
  onContentChange: (document: EditorDocument) => void
  error?: string
  showDescription?: boolean
  /** The language the text is written in; sets the fields' language and direction. */
  locale?: string
}

export function HelpCenterFormFields({
  form,
  contentJson,
  onContentChange,
  error,
  showDescription,
  locale,
}: HelpCenterFormFieldsProps) {
  const intl = useIntl()
  const { upload: uploadImage } = useImageUpload({ prefix: 'help-center' })
  // On the text fields only: the error and the toolbar are the admin's own words.
  const dir = locale ? (isRtlLocale(locale) ? 'rtl' : 'ltr') : undefined

  return (
    <div className="flex h-full min-h-0 flex-col gap-4 px-4 py-4 sm:px-6">
      {error && <FormError message={error} className="px-3 py-2" />}

      <TitleInput
        control={form.control}
        placeholder={intl.formatMessage({
          id: 'admin.helpCenter.formFields.articleTitle',
          defaultMessage: 'Article title',
        })}
        autoFocus
        lang={locale}
        dir={dir}
      />

      {showDescription ? (
        <FormField
          control={form.control}
          name="description"
          render={({ field }) => (
            <FormItem>
              <FormControl>
                <input
                  type="text"
                  aria-label={intl.formatMessage({
                    id: 'admin.helpCenter.formFields.pageDescription',
                    defaultMessage: 'Page description',
                  })}
                  placeholder={intl.formatMessage({
                    id: 'admin.helpCenter.formFields.pageDescriptionOptional',
                    defaultMessage: 'Page description (optional)',
                  })}
                  lang={locale}
                  dir={dir}
                  className="w-full bg-transparent border-0 outline-none text-sm text-muted-foreground placeholder:text-muted-foreground/50"
                  {...field}
                  value={field.value ?? ''}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      ) : null}

      <FormField
        control={form.control}
        name="content"
        render={() => (
          <FormItem className="!flex min-h-0 flex-1 flex-col">
            <FormControl>
              <RichTextEditor
                parentHandlesModEnter
                value={contentJson || ''}
                onDocumentChange={onContentChange}
                placeholder={intl.formatMessage({
                  id: 'admin.helpCenter.formFields.writeYourHelpArticle',
                  defaultMessage: 'Write your help article…',
                })}
                minHeight="100%"
                fill
                className="min-h-0 flex-1"
                borderless
                toolbarPosition="bottom"
                features={{
                  headings: true,
                  images: true,
                  codeBlocks: true,
                  taskLists: true,
                  blockquotes: true,
                  tables: true,
                  dividers: true,
                  bubbleMenu: true,
                  slashMenu: true,
                  embeds: true,
                  quackbackEmbeds: true,
                }}
                onImageUpload={uploadImage}
                lang={locale}
                dir={dir}
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
    </div>
  )
}
