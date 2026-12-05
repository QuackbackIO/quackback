/**
 * A post page's title and body as the reader sees them: the translation into
 * their language when there is one and they have not chosen originals, else
 * the post's own words. Also the props for the line under the title.
 */
import { useState } from 'react'
import { useIntl } from 'react-intl'
import type { PostId } from '@quackback/ids'
import { contentLangProps } from '@/lib/shared/i18n'
import {
  setShowOriginalPosts,
  usePostBodyTranslation,
  useShowOriginalPosts,
  type PostTranslationSurface,
} from './use-post-translations'

interface PostWords {
  id: PostId | string
  title: string
  content: string
  contentJson?: unknown
}

export function useTranslatedPost(
  surface: PostTranslationSurface,
  post: PostWords,
  enabled: boolean
) {
  const { locale } = useIntl()
  const showingOriginal = useShowOriginalPosts()
  const { result, pending, retry } = usePostBodyTranslation(surface, post, enabled)
  const [retried, setRetried] = useState(false)
  const translated = result?.status === 'translated' && !showingOriginal ? result : null

  return {
    title: translated ? translated.title : post.title,
    content: post.content,
    contentJson: translated?.contentJson ?? post.contentJson,
    /** `lang` and `dir` for the translated text; nothing on the original. */
    langProps: translated ? contentLangProps(locale) : {},
    line: {
      result: enabled ? result : undefined,
      showingOriginal,
      /** Originals chosen, so nothing was asked: offer the translation without knowing one exists. */
      offerTranslation: enabled && showingOriginal && result === undefined,
      pending,
      retryFailed: retried && result?.status === 'unavailable',
      onShowOriginal: () => setShowOriginalPosts(true),
      onShowTranslation: () => setShowOriginalPosts(false),
      onTranslate: () => {
        setShowOriginalPosts(false)
        setRetried(true)
        retry()
      },
    },
  }
}
