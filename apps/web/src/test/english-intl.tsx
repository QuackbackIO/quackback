/**
 * Renders in English with an IntlProvider around the tree, the way an English
 * admin page does: messages come from each descriptor's defaultMessage.
 *
 *   renderInEnglish(<AnalyticsStatRow stats={stats} />)
 */
import type { ReactElement, ReactNode } from 'react'
import { IntlProvider } from 'react-intl'
import { render, type RenderOptions } from '@testing-library/react'

export function EnglishIntl({ children }: { children: ReactNode }) {
  return (
    <IntlProvider locale="en" messages={{}}>
      {children}
    </IntlProvider>
  )
}

/** `render` inside EnglishIntl; a `wrapper` of the test's own sits inside it. */
export function renderInEnglish(ui: ReactElement, options: RenderOptions = {}) {
  const { wrapper: Inner, ...rest } = options
  const Wrapper = Inner
    ? ({ children }: { children: ReactNode }) => (
        <EnglishIntl>
          <Inner>{children}</Inner>
        </EnglishIntl>
      )
    : EnglishIntl
  return render(ui, { wrapper: Wrapper, ...rest })
}
