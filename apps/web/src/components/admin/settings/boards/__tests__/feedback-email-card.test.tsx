// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, screen } from '@testing-library/react'
import { renderInEnglish } from '@/test/english-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    to,
    search,
    hash,
    children,
  }: {
    to: string
    search?: Record<string, string>
    hash?: string
    children: React.ReactNode
  }) => (
    <a href={`${to}${search ? `?${new URLSearchParams(search)}` : ''}${hash ? `#${hash}` : ''}`}>
      {children}
    </a>
  ),
}))
let permissions: string[] = ['settings.manage']
vi.mock('@/lib/client/hooks/use-root-context', () => ({
  usePermissions: () => new Set(permissions),
  useHasPermission: () => false,
}))
vi.mock('@/lib/server/functions/channel-accounts', () => ({ getSurfaceSenderFn: vi.fn() }))

const { FeedbackEmailCard } = await import('../feedback-email-card')
const { surfaceSenderQuery } = await import('@/lib/client/queries/channel-accounts')

afterEach(() => {
  cleanup()
  permissions = ['settings.manage']
})

function renderCard(from: string | null) {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  client.setQueryData(surfaceSenderQuery('feedback').queryKey, { from })
  return renderInEnglish(
    <QueryClientProvider client={client}>
      <FeedbackEmailCard />
    </QueryClientProvider>
  )
}

describe('FeedbackEmailCard', () => {
  it('says which address feedback email comes from', () => {
    renderCard('Acme <hello@acme.com>')
    expect(screen.getByText('Email')).toBeTruthy()
    expect(screen.getByText('Sent from')).toBeTruthy()
    expect(screen.getByText('Acme <hello@acme.com>')).toBeTruthy()
  })

  it('shows nothing when no address is known', () => {
    const { container } = renderCard(null)
    expect(container.textContent).toBe('')
  })
})

describe('FeedbackEmailCard link to all emails', () => {
  it('links to the Feedback group of Settings > Email', () => {
    renderCard('Acme <hello@acme.com>')
    expect(screen.getByRole('link', { name: /All emails/ }).getAttribute('href')).toBe(
      '/admin/settings/email?tab=emails#group-feedback'
    )
  })

  it('hides the link from a viewer who cannot open the Email page', () => {
    permissions = ['feedback.view']
    renderCard('Acme <hello@acme.com>')
    expect(screen.queryByRole('link', { name: /All emails/ })).toBeNull()
  })
})
