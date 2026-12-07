/**
 * The line under a translated post's title: "Translated from German · Show
 * original", or "Show translation" once the reader chose originals, or
 * "Translate" when no translation could be made yet. Nothing when the post
 * is already in the reader's language. A reader who chose originals is not
 * sent a translation they did not ask for, so their line offers "Show
 * translation" before anyone knows whether the post needs one.
 *
 * Shown only after the browser asked for a translation, or read the reader's
 * choice of originals from storage, so it never renders on the server and the
 * language name can come from the browser's own `Intl.DisplayNames`.
 */
import { FormattedMessage, useIntl } from 'react-intl'
import type { PostTranslationResult } from '@/lib/client/hooks/use-post-translations'

interface PostTranslationLineProps {
  result: PostTranslationResult | null | undefined
  showingOriginal: boolean
  /** Nothing was asked because the reader chose originals; offer to ask. */
  offerTranslation?: boolean
  /** True after a Translate click failed, until the next one. */
  retryFailed: boolean
  pending: boolean
  onShowOriginal: () => void
  onShowTranslation: () => void
  onTranslate: () => void
  className?: string
}

function useLanguageName(tag: string | null): string | null {
  const { locale } = useIntl()
  if (!tag || tag === 'und') return null
  try {
    return new Intl.DisplayNames([locale], { type: 'language' }).of(tag) ?? null
  } catch {
    return null
  }
}

const linkClass =
  'font-medium text-foreground underline-offset-2 hover:underline disabled:opacity-60 disabled:no-underline'

export function PostTranslationLine({
  result,
  showingOriginal,
  offerTranslation = false,
  retryFailed,
  pending,
  onShowOriginal,
  onShowTranslation,
  onTranslate,
  className,
}: PostTranslationLineProps): React.ReactElement | null {
  const language = useLanguageName(result?.status === 'translated' ? result.sourceLanguage : null)
  if (!offerTranslation) {
    if (!result || result.status === 'same_language') return null
    if (result.status === 'unavailable' && result.reason === 'too_long') return null
  }

  return (
    <p
      data-testid="post-translation-line"
      className={`flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground ${className ?? ''}`}
    >
      {result?.status === 'translated' && !showingOriginal && (
        <>
          <span>
            {language ? (
              <FormattedMessage
                id="widget.postTranslation.translatedFrom"
                defaultMessage="Translated from {language}"
                values={{ language }}
              />
            ) : (
              <FormattedMessage
                id="widget.postTranslation.translated"
                defaultMessage="Translated"
              />
            )}
          </span>
          <span aria-hidden="true">·</span>
          <button type="button" className={linkClass} onClick={onShowOriginal}>
            <FormattedMessage
              id="widget.postTranslation.showOriginal"
              defaultMessage="Show original"
            />
          </button>
        </>
      )}
      {(offerTranslation || (result?.status === 'translated' && showingOriginal)) && (
        <button type="button" className={linkClass} onClick={onShowTranslation}>
          <FormattedMessage
            id="widget.postTranslation.showTranslation"
            defaultMessage="Show translation"
          />
        </button>
      )}
      {result?.status === 'unavailable' && (
        <>
          <button type="button" className={linkClass} onClick={onTranslate} disabled={pending}>
            <FormattedMessage id="widget.postTranslation.translate" defaultMessage="Translate" />
          </button>
          {retryFailed && !pending && (
            <span role="status">
              <FormattedMessage
                id="widget.postTranslation.unavailable"
                defaultMessage="Translation is not available right now."
              />
            </span>
          )}
        </>
      )}
    </p>
  )
}
