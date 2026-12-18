// @vitest-environment happy-dom
import { renderToStaticMarkup } from 'react-dom/server'
import { IntlProvider } from 'react-intl'
import { expect, it } from 'vitest'
import { ChangelogMetaRow } from '../widget-changelog-meta'

it('shows calendar overrides on the chosen day, and release times on the reader’s day', () => {
  const date = (dateOnly: boolean) =>
    renderToStaticMarkup(
      <IntlProvider locale="en-US" timeZone="Pacific/Kiritimati">
        <ChangelogMetaRow
          publishedAt="2026-11-15T12:00:00.000Z"
          dateOnly={dateOnly}
          categories={[]}
          long
        />
      </IntlProvider>
    )
  expect(date(false)).toContain('November 16, 2026')
  expect(date(true)).toContain('November 15, 2026')
})
