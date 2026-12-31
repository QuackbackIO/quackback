// @vitest-environment happy-dom
import { describe, it, expect, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import en from '@/locales/en.json'
import { CopilotSourcesList, visibleSourceOptions } from '../copilot-sources'
import type { CopilotCitation } from '@/lib/shared/assistant/copilot-contract'

afterEach(cleanup)

describe('CopilotSourcesList', () => {
  it('renders an uploaded document and a website page as sources', () => {
    const citations: CopilotCitation[] = [
      { type: 'document', id: 'doc_1', title: 'Warranty policy', url: '', internal: true },
      { type: 'webpage', id: 'web_1', title: 'Pricing page', url: 'https://acme.test/pricing' },
    ]
    render(
      <IntlProvider locale="en" messages={en}>
        <CopilotSourcesList citations={citations} />
      </IntlProvider>
    )

    expect(screen.getAllByText('Warranty policy')[0]).toBeTruthy()
    expect(screen.getByText(/^Document/)).toBeTruthy()
    expect(screen.getAllByText('Pricing page')[0]).toBeTruthy()
    expect(screen.getByText('Web page')).toBeTruthy()
  })
})

describe('visibleSourceOptions', () => {
  it('offers documents and websites as answer sources', () => {
    const types = visibleSourceOptions().map((option) => option.type)
    expect(types).toContain('document')
    expect(types).toContain('webpage')
  })
})
