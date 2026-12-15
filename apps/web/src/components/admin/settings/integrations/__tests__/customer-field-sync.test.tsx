// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { renderInEnglish } from '@/test/english-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fieldDefaults } from '@/lib/shared/customer-fields'
import { CustomerFieldSync } from '../shared/customer-field-sync'

const api = vi.hoisted(() => ({
  change: vi.fn(),
  permission: vi.fn(),
  attributes: vi.fn(async () => []),
}))
vi.mock('@/lib/server/functions/customer-fields', () => ({ changeCustomerFieldsFn: api.change }))
vi.mock('@/lib/client/hooks/use-permission', () => ({ usePermission: api.permission }))
vi.mock('@/lib/client/queries/admin', () => ({
  adminQueries: {
    userAttributes: () => ({ queryKey: ['users'], queryFn: api.attributes }),
    companyAttributes: () => ({ queryKey: ['companies'], queryFn: api.attributes }),
    integrationByType: (provider: string) => ({ queryKey: ['integration', provider] }),
  },
}))
vi.mock('../integration-ui', () => ({ getIntegrationDisplayName: () => 'Stripe' }))
vi.mock('sonner', () => ({ toast: { success: vi.fn() } }))
const client = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
})
function mount(settings?: unknown, enabled = true) {
  return renderInEnglish(
    <QueryClientProvider client={client}>
      <CustomerFieldSync
        integrationId="int_123"
        provider="stripe"
        enabled={enabled}
        settings={settings}
      />
    </QueryClientProvider>
  )
}
beforeEach(() => {
  api.permission.mockReturnValue(true)
  api.change.mockResolvedValue({ ok: true })
})
afterEach(() => {
  cleanup()
  client.clear()
  vi.clearAllMocks()
})
describe('customer fields', () => {
  it('saves an opt-in mapping and matching choice together', async () => {
    mount()
    expect(screen.getByText('Inbound only. Stripe stays the source.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Sync now' })).toHaveProperty('disabled', true)
    fireEvent.click(screen.getByRole('button', { name: 'Company ID' }))
    fireEvent.click(screen.getByRole('switch', { name: 'User · id' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    const input = fieldDefaults('stripe')
    input.matchBy = 'company_id'
    input.fields[0].enabled = true
    await waitFor(() =>
      expect(api.change).toHaveBeenCalledWith({ data: { integrationId: 'int_123', input } })
    )
  })
  it('reads saved settings and reports a rate-limited manual run', async () => {
    const input = fieldDefaults('stripe')
    input.fields[0].enabled = true
    api.change.mockResolvedValueOnce({ ok: false, reason: 'limited' })
    mount({ ...input, lastSyncedAt: '2026-09-01T10:00:00.000Z' })
    expect(screen.getByRole('switch', { name: 'User · id' }).getAttribute('aria-checked')).toBe(
      'true'
    )
    fireEvent.click(screen.getByRole('button', { name: 'Sync now' }))
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'Wait five minutes between syncs.'
    )
    expect(api.change).toHaveBeenCalledWith({
      data: { integrationId: 'int_123', input: undefined },
    })
  })
  it('does not load attribute lists or show sync actions without access', () => {
    api.permission.mockReturnValueOnce(false)
    mount()
    expect(screen.queryByText('Customer fields')).toBeNull()
    expect(api.attributes).not.toHaveBeenCalled()
  })
  it('disables edits while muted', () => {
    mount(undefined, false)
    expect(screen.getByRole('switch', { name: 'User · id' })).toHaveProperty('disabled', true)
  })
})
