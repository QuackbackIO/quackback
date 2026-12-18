// @vitest-environment happy-dom
/**
 * The line under a translated post's title, in each state: translated, the
 * original by choice, nothing to translate, and a translation that could not
 * be made yet.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import { PostTranslationLine } from '../post-translation-line'
import type { PostTranslationResult } from '@/lib/client/hooks/use-post-translations'

afterEach(cleanup)

function renderLine(
  result: PostTranslationResult | null | undefined,
  options: {
    showingOriginal?: boolean
    offerTranslation?: boolean
    retryFailed?: boolean
    locale?: string
  } = {}
) {
  const handlers = { onShowOriginal: vi.fn(), onShowTranslation: vi.fn(), onTranslate: vi.fn() }
  render(
    <IntlProvider locale={options.locale ?? 'en'}>
      <PostTranslationLine
        result={result}
        showingOriginal={options.showingOriginal ?? false}
        offerTranslation={options.offerTranslation}
        retryFailed={options.retryFailed ?? false}
        pending={false}
        {...handlers}
      />
    </IntlProvider>
  )
  return handlers
}

const translated = (sourceLanguage: string | null): PostTranslationResult => ({
  postId: 'post_1' as never,
  status: 'translated',
  title: 'Mode sombre',
  contentJson: null,
  sourceLanguage,
})

describe('PostTranslationLine', () => {
  it('names the language the post was written in, and offers the original', () => {
    const { onShowOriginal } = renderLine(translated('de'))
    expect(screen.getByText('Translated from German')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Show original' }))
    expect(onShowOriginal).toHaveBeenCalled()
  })

  it('says only "Translated" when the language is unknown', () => {
    renderLine(translated('und'))
    expect(screen.getByText('Translated')).toBeTruthy()
  })

  it('offers the translation back once the reader chose originals', () => {
    const { onShowTranslation } = renderLine(translated('de'), { showingOriginal: true })
    expect(screen.queryByText(/Translated/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show translation' }))
    expect(onShowTranslation).toHaveBeenCalled()
  })

  it('offers the translation to a reader who chose originals before anything was asked', () => {
    const { onShowTranslation } = renderLine(undefined, {
      showingOriginal: true,
      offerTranslation: true,
    })
    expect(screen.queryByText(/Translated/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show translation' }))
    expect(onShowTranslation).toHaveBeenCalled()
  })

  it('shows nothing for a post in the reader language, a too long post, or before an answer', () => {
    for (const result of [
      { postId: 'post_1' as never, status: 'same_language' as const },
      { postId: 'post_1' as never, status: 'unavailable' as const, reason: 'too_long' as const },
      undefined,
    ]) {
      renderLine(result)
      expect(screen.queryByTestId('post-translation-line')).toBeNull()
      cleanup()
    }
  })

  it('offers Translate when no translation could be made yet, and says so after a failed try', () => {
    const result: PostTranslationResult = {
      postId: 'post_1' as never,
      status: 'unavailable',
      reason: 'limit',
    }
    const { onTranslate } = renderLine(result)
    fireEvent.click(screen.getByRole('button', { name: 'Translate' }))
    expect(onTranslate).toHaveBeenCalled()
    expect(screen.queryByRole('status')).toBeNull()
    cleanup()
    renderLine(result, { retryFailed: true })
    expect(screen.getByRole('status').textContent).toBe('Translation is not available right now.')
  })
})
