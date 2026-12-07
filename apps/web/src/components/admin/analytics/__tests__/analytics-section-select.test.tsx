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
    // Radix Select renders the selected value text inside the trigger.
    expect(screen.getByText('Feedback')).toBeInTheDocument()
  })

  it('exposes an accessible combobox labelled "Section"', () => {
    renderInEnglish(
      <AnalyticsSectionSelect items={SECTION_NAV_ITEMS} value="overview" onChange={vi.fn()} />
    )
    expect(screen.getByRole('combobox', { name: 'Section' })).toBeInTheDocument()
  })
})
