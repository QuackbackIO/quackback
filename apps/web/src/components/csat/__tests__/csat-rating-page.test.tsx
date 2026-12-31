// @vitest-environment happy-dom
/**
 * The page's forms fall back to a native GET back to the same link when they
 * are submitted before the script loads. That fallback must keep the token
 * (so the link still works) and must never put the customer's comment in the
 * URL, where browser history, logs and the Referer header would keep it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { IntlProvider } from 'react-intl'

vi.mock('@/lib/server/functions/csat-email', () => ({
  recordCsatViaTokenFn: vi.fn(),
}))

import { CsatRatingPage } from '../csat-rating-page'

afterEach(cleanup)

function page(view: Parameters<typeof CsatRatingPage>[0]['view'], linkedRating?: number) {
  render(
    <IntlProvider locale="en" messages={{}}>
      <CsatRatingPage
        view={view}
        token="tok-123"
        linkedRating={linkedRating}
        workspaceName="Acme"
        logoUrl={null}
      />
    </IntlProvider>
  )
}

/** What a native submit of this form would put in the URL. */
function nativeQuery(form: HTMLFormElement): URLSearchParams {
  const params = new URLSearchParams()
  for (const el of Array.from(form.elements) as HTMLInputElement[]) {
    if (!el.name || el.disabled) continue
    if ((el.type === 'radio' || el.type === 'checkbox') && !el.checked) continue
    params.append(el.name, el.value)
  }
  return params
}

describe('the rating page without its script', () => {
  it('the rating form reloads the same link with the chosen rating', () => {
    page({ kind: 'ready', rating: null, comment: null }, 4)
    const form = screen.getByRole('button', { name: 'Send rating' }).closest('form')!
    expect(form.getAttribute('method')).toBe('get')
    expect(form.getAttribute('action')).toBe('/csat')
    expect(Object.fromEntries(nativeQuery(form))).toEqual({ token: 'tok-123', rating: '4' })
  })

  it('the comment form keeps the token but never puts the comment in the URL', () => {
    page({ kind: 'ready', rating: 2, comment: null })
    const textarea = screen.getByLabelText('Anything to add? (optional)')
    const form = textarea.closest('form')!
    expect(form.getAttribute('method')).toBe('get')
    expect(textarea.getAttribute('name')).toBeNull()
    const query = nativeQuery(form)
    expect(query.get('token')).toBe('tok-123')
    expect(query.has('comment')).toBe(false)
  })
})
