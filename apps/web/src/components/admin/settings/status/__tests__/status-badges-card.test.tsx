// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { renderInEnglish } from '@/test/english-intl'
import { StatusBadgesCard } from '../status-badges-card'

vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQuery: () => ({ data: { ungrouped: [], groups: [] } }),
}))
vi.mock('@/lib/client/hooks/use-root-context', () => ({
  useSectionLinks: () => ({ origins: { primary: 'https://acme.test' } }),
}))
vi.mock('@/lib/shared/section-links', () => ({
  sectionUrl: () => 'https://acme.test/status',
}))

afterEach(cleanup)

describe('StatusBadgesCard', () => {
  it('shows one snippet at a time, switched between Markdown and HTML', () => {
    const { container } = renderInEnglish(<StatusBadgesCard />)
    const snippet = () => container.querySelector('[data-badge-snippet]')!.textContent
    expect(snippet()).toContain('[![Status](https://acme.test/api/v1/status/badge.svg)]')
    fireEvent.click(screen.getByRole('button', { name: 'HTML' }))
    expect(snippet()).toContain('<a href="https://acme.test/status">')
    expect(screen.getByRole('button', { name: 'HTML' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByRole('tab')).toBeNull()
    expect(container.querySelectorAll('[data-badge-snippet]')).toHaveLength(1)
  })

  it('keeps the uptime hint under the fields', () => {
    renderInEnglish(<StatusBadgesCard />)
    expect(screen.getByText(/Add \?uptime=30d/)).toBeTruthy()
  })
})
