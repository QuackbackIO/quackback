// @vitest-environment happy-dom
/** Posts are offered translated only to a reader of a language they are translated into. */
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { IntlProvider } from 'react-intl'

const context = vi.hoisted(() => ({ value: {} as { postTranslationLanguages?: string[] } }))
vi.mock('@tanstack/react-router', () => ({
  useRouteContext: ({ select }: { select: (c: unknown) => unknown }) => select(context.value),
}))

import { usePostTranslationOn } from '../use-root-context'

afterEach(() => {
  context.value = {}
})

const readIn = (locale: string) =>
  renderHook(() => usePostTranslationOn(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <IntlProvider locale={locale} onError={() => {}}>
        {children}
      </IntlProvider>
    ),
  }).result.current

describe('usePostTranslationOn', () => {
  it.each([
    ['en', true],
    ['fr', true],
    ['pt-PT', true],
    ['sv', false],
  ])('for a page in %s: %s', (locale, on) => {
    context.value = { postTranslationLanguages: ['en', 'fr', 'pt-br'] }
    expect(readIn(locale)).toBe(on)
  })

  it('is off while posts are not translated', () => {
    expect(readIn('en')).toBe(false)
  })
})
