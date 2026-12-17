// @vitest-environment happy-dom
import { act, render, screen } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import { expect, it, vi } from 'vitest'
import { DocumentLocaleContext } from '../document-locale-context'
import { DefaultErrorPage } from '../error-page'

const attempted = vi.hoisted(() => vi.fn())
vi.mock('../area-messages', () => {
  attempted()
  throw new TypeError('Failed to fetch dynamically imported module: /assets/area-messages.js')
})

it('keeps the fallback usable when the error page translation module also fails', async () => {
  await act(async () => {
    render(
      <DocumentLocaleContext.Provider value="pl">
        <IntlProvider locale="pl" defaultLocale="en" messages={{}} onError={() => {}}>
          <DefaultErrorPage
            error={new TypeError('Importing a module script failed.')}
            reset={vi.fn()}
          />
        </IntlProvider>
      </DocumentLocaleContext.Provider>
    )
  })
  expect(attempted).toHaveBeenCalled()
  expect(screen.getByRole('button', { name: 'Reload' })).toBeEnabled()
  expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled()
})
