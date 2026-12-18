/**
 * The portal post page's section, with the post in the reader's language when
 * the workspace translates feedback posts. A module of its own so the admin's
 * roadmap modal, which shows the plain section with the author's words, loads
 * none of the translation code.
 */
import { PostTranslationLine } from '@/components/shared/post-translation-line'
import { useTranslatedPost } from '@/lib/client/hooks/use-translated-post'
import { usePostTranslationOn } from '@/lib/client/hooks/use-root-context'
import { PostContentSection } from './post-content-section'

type SectionProps = Omit<Parameters<typeof PostContentSection>[0], 'reading'>

export function TranslatedPostContentSection(props: SectionProps): React.ReactElement {
  const translating = usePostTranslationOn() && !props.isEditing
  const translated = useTranslatedPost('portal', props.post, translating)
  return (
    <PostContentSection
      {...props}
      reading={{
        title: translated.title,
        contentJson: translated.contentJson,
        langProps: translated.langProps,
        line: <PostTranslationLine {...translated.line} className="-mt-2 mb-4" />,
      }}
    />
  )
}
