// @vitest-environment happy-dom
import { screen } from '@testing-library/react'
import { renderInEnglish } from '@/test/english-intl'
import { describe, expect, it } from 'vitest'
import { WidgetLastDetected } from '../widget-last-detected'

describe('WidgetLastDetected', () => {
  it('renders nothing without a date', () => {
    const { container } = renderInEnglish(<WidgetLastDetected at={null} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('renders a relative last-detected time', () => {
    renderInEnglish(<WidgetLastDetected at={new Date(Date.now() - 5 * 60_000).toISOString()} />)
    expect(screen.getByText(/Last detected/)).toBeInTheDocument()
    expect(screen.getByText('5 minutes ago')).toBeInTheDocument()
  })
})
