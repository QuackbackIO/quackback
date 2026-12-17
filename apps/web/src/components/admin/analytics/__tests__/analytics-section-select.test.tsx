import { translateLabel } from '@/test/translate-label'
import { renderInEnglish } from '@/test/english-intl'
// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest'
import { screen } from '@testing-library/react'
import { AnalyticsSectionSelect } from '../analytics-section-select'
import { SECTION_NAV_ITEMS } from '../analytics-sections'

describe('<AnalyticsSectionSelect>', () => {
  it('renders the active section label in the trigger', () => {
    renderInEnglish(
      <AnalyticsSectionSelect items={SECTION_NAV_ITEMS} value="feedback" onChange={vi.fn()} />
    )
    // Base UI Select renders the selected value text inside the trigger.
    expect(screen.getByText('Feedback')).toBeInTheDocument()
  })

  it('keeps the active label in sync after browser translation replaces its text node', () => {
    const select = (value: (typeof SECTION_NAV_ITEMS)[number]['key']) => (
      <AnalyticsSectionSelect items={SECTION_NAV_ITEMS} value={value} onChange={vi.fn()} />
    )
    const { rerender } = renderInEnglish(select('overview'))
    const trigger = screen.getByRole('combobox', { name: 'Section' })
    trigger.focus()
    translateLabel(trigger, 'Aperçu')

    for (const { key, label } of SECTION_NAV_ITEMS.slice(1)) {
      rerender(select(key))
      expect(trigger).toHaveTextContent(String(label.defaultMessage))
      expect(trigger).toHaveFocus()
    }
  })

  it('exposes an accessible combobox labelled "Section"', () => {
    renderInEnglish(
      <AnalyticsSectionSelect items={SECTION_NAV_ITEMS} value="overview" onChange={vi.fn()} />
    )
    expect(screen.getByRole('combobox', { name: 'Section' })).toBeInTheDocument()
  })
})
