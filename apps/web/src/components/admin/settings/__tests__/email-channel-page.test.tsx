// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'

const updateAck = vi.fn()
const updateSpam = vi.fn()

// A viewer holding every permission, so each permission-gated read runs.
vi.mock('@/lib/client/hooks/use-permission', () => ({ usePermission: () => true }))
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
  useHasPermission: () => true,
}))
vi.mock('@/lib/server/functions/settings', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/functions/settings')>()),
  updateEmailAutoAckFn: (...a: unknown[]) => updateAck(...a),
  updateSpamFilterConfigFn: (...a: unknown[]) => updateSpam(...a),
}))
vi.mock('@/lib/server/functions/channel-accounts', () => ({
  listRecentEmailLogFn: vi.fn(),
  getEmailChannelConfigFn: vi.fn(),
}))

const { EmailChannelPage } = await import('../email-channel-page')
const { settingsQueries } = await import('@/lib/client/queries/settings')
const { channelSettingsQueries } = await import('@/lib/client/queries/channel-settings')
const { emailChannelConfigQuery } = await import('@/lib/client/queries/channel-accounts')

let client: QueryClient

function activity(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    id: `log_${i}`,
    direction: 'outbound',
    emailType: `Type${i}`,
    status: 'sent',
    createdAt: new Date(Date.UTC(2026, 8, 30, 12, 0, 60 - i)).toISOString(),
  }))
}

function renderPage(rows = 12, provider = 'smtp', aiClassifier = false) {
  client.setQueryData(settingsQueries.spamFilterConfig().queryKey, {
    trustedSenders: [],
    aiClassifier,
  } as never)
  client.setQueryData(channelSettingsQueries.emailStatus().queryKey, {
    provider,
    fromAddress: 'Acme <noreply@acme.io>',
    inboundConfigured: true,
    inboundDomain: 'mail.acme.io',
  } as never)
  client.setQueryData(emailChannelConfigQuery().queryKey, {
    inboundRoute: null,
    platformAddress: null,
    sendingAddresses: [],
    domains: [],
  } as never)
  client.setQueryData(channelSettingsQueries.emailAutoAck().queryKey, { enabled: false } as never)
  client.setQueryData(channelSettingsQueries.emailActivity().queryKey, activity(rows) as never)
  return render(
    <IntlProvider locale="en" defaultLocale="en">
      <QueryClientProvider client={client}>
        <EmailChannelPage />
      </QueryClientProvider>
    </IntlProvider>
  )
}

beforeEach(() => {
  updateAck.mockReset()
  updateAck.mockResolvedValue({})
  updateSpam.mockReset()
  updateSpam.mockResolvedValue({})
  client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } })
})
afterEach(() => {
  cleanup()
  permissions = ['settings.manage']
})

describe('EmailChannelPage link to all emails', () => {
  it('links the auto-acknowledgement card to the Support group of Settings > Email', () => {
    renderPage()
    const card = screen.getByRole('heading', { name: 'Auto-acknowledgement' }).closest('section')!
    const link = Array.from(card.querySelectorAll('a')).find((a) =>
      /All emails/.test(a.textContent ?? '')
    )
    expect(link?.getAttribute('href')).toBe('/admin/settings/email?tab=emails#group-support')
    expect(screen.getByRole('switch', { name: 'Acknowledge new inbound mail' })).toBeTruthy()
  })

  it('hides the link from a viewer who cannot open the Email page', () => {
    permissions = ['feedback.view']
    renderPage()
    expect(screen.queryByRole('link', { name: /All emails/ })).toBeNull()
  })
})

describe('EmailChannelPage', () => {
  it('shows the Support / Channels / Email breadcrumb', () => {
    renderPage()
    const crumbs = screen.getByRole('navigation', { name: 'Breadcrumb' })
    expect(crumbs.textContent).toMatch(/Support\s*\/\s*Channels\s*\/\s*Email/)
    expect(crumbs.querySelector('a[href="/admin/settings/support"]')).toBeTruthy()
    expect(crumbs.querySelector('a[href="/admin/settings/channels"]')).toBeTruthy()
  })

  it('shows the last 5 activity rows, then every loaded row in place on View all activity', () => {
    renderPage(12)
    expect(screen.getAllByText(/^Type\d+$/, { exact: false })).toHaveLength(5)
    fireEvent.click(screen.getByRole('button', { name: 'View all activity' }))
    expect(screen.getAllByText(/^Type\d+$/, { exact: false })).toHaveLength(12)
  })

  it('offers no View all link when five rows or fewer exist', () => {
    renderPage(3)
    expect(screen.queryByRole('button', { name: 'View all activity' })).toBeNull()
  })

  it('drops the Always on reopen card', () => {
    renderPage()
    expect(screen.queryByText('Always on')).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Reopen on reply' })).toBeNull()
  })

  it('leaves the transport and the sending addresses to Settings → Email', () => {
    renderPage()
    expect(screen.queryByText('Transport')).toBeNull()
    expect(screen.queryByText('SMTP')).toBeNull()
    expect(screen.queryByText('Sending addresses')).toBeNull()
    expect(screen.getByText('Support inbox')).toBeTruthy()
  })

  it('drops the default note from Auto-acknowledgement', () => {
    renderPage()
    expect(screen.queryByText(/Off by default/)).toBeNull()
  })

  it('autosaves the acknowledgement switch', async () => {
    renderPage()
    fireEvent.click(screen.getByRole('switch', { name: 'Acknowledge new inbound mail' }))
    await waitFor(() => expect(updateAck).toHaveBeenCalledWith({ data: { enabled: true } }))
    expect(client.getMutationCache().getAll()[0].meta).toEqual({ autosave: true })
  })

  it('shows the stored AI spam filter state and autosaves only that switch', async () => {
    renderPage(3, 'smtp', false)
    const toggle = screen.getByRole('switch', { name: 'AI spam filter' })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(toggle)
    await waitFor(() => expect(updateSpam).toHaveBeenCalledWith({ data: { aiClassifier: true } }))
  })

  it('shows the AI spam filter on when the workspace has it on', () => {
    renderPage(3, 'smtp', true)
    expect(
      screen.getByRole('switch', { name: 'AI spam filter' }).getAttribute('aria-checked')
    ).toBe('true')
  })
})
